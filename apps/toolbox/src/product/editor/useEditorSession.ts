import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { RemoteRun } from "@flash/agent-loop/browser";
import {
  acquireEditor,
  inspectRecovery,
  pruneCheckpoints,
  runFailureText,
  initialExecutionStream,
  reduceExecutionStream,
} from "@flash/toolbox-core";
import type { EditorLease } from "@flash/toolbox-core";
import type { Artifact, Draft, InputDraft } from "@flash/toolbox-contracts";
import type { Selection } from "../infrastructure/worker-contracts";
import { database } from "../infrastructure/app-context";
import {
  connectAgent,
  createArtifactClient,
} from "../infrastructure/worker-clients";
import { errorText } from "../infrastructure/browser-utils";
import { trackPageCleanup } from "../page-resources";
import { useProductUI } from "../ui-state";
import { useExecutionHistory } from "./useExecutionHistory";

/** One owner for the editor's lease, workers, observation stream and teardown. */
export function useEditorSession({
  projectId,
  draft,
  artifact,
  fileCount,
  selections,
  onError,
}: {
  projectId: string;
  draft: Draft | undefined;
  artifact: Artifact | undefined;
  fileCount: number;
  selections: Selection[];
  onError(message: string): void;
}) {
  const databaseOutdated = useProductUI((state) => state.databaseOutdated);
  const [lease, setLease] = useState<EditorLease>();
  const [readonly, setReadonly] = useState(false),
    [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [stream, dispatchStream] = useReducer(
    reduceExecutionStream,
    undefined,
    initialExecutionStream,
  );
  const [journalRevision, setJournalRevision] = useState(0),
    [liveRunId, setLiveRunId] = useState<string>();
  const connection = useRef<
    Awaited<ReturnType<typeof connectAgent>> | undefined
  >(undefined);
  const connectionKey = useRef(""),
    run = useRef<RemoteRun | undefined>(undefined);
  const starting = useRef(false),
    closed = useRef(false),
    watchGeneration = useRef(0);
  const compiler = useRef<ReturnType<typeof createArtifactClient> | undefined>(
    undefined,
  );
  const history = useExecutionHistory(
    draft?.sessionId,
    draft?.contextEpoch,
    journalRevision,
    liveRunId,
    onError,
  );
  const { setMessages } = history;

  useEffect(() => {
    if (!databaseOutdated) return;
    watchGeneration.current++;
    compiler.current?.close();
    const conn = connection.current;
    connection.current = undefined;
    void trackPageCleanup(
      (async () => {
        try {
          await conn?.remote.cancelActive().catch(() => {});
          await conn?.close();
        } finally {
          await lease?.release();
        }
      })(),
    ).catch(() => {});
  }, [databaseOutdated, lease]);
  useEffect(() => {
    let disposed = false,
      owned: EditorLease | undefined;
    closed.current = false;
    void acquireEditor(database, projectId)
      .then(async (value) => {
        owned = value;
        if (disposed) {
          void value.release();
          return;
        }
        await inspectRecovery(database, value);
        await pruneCheckpoints(database, projectId);
        if (disposed) {
          await value.release();
          return;
        }
        compiler.current = createArtifactClient(value);
        setLease(value);
      })
      .catch((error) => {
        if (!disposed) {
          setReadonly(true);
          onError(errorText(error));
        }
      });
    return () => {
      disposed = true;
      closed.current = true;
      watchGeneration.current++;
      compiler.current?.close();
      const conn = connection.current;
      connection.current = undefined;
      void trackPageCleanup(
        Promise.resolve(conn?.close()).finally(() => owned?.release()),
      ).catch((error) => useProductUI.getState().notify(errorText(error)));
    };
  }, [projectId]);
  useEffect(() => {
    if (artifact) {
      setPreparing(false);
      return;
    }
    if (!lease || !draft || draft.generationState !== "idle" || !fileCount)
      return;
    let disposed = false;
    setPreparing(true);
    void compiler
      .current!.prepare()
      .catch((error) => {
        if (!disposed) onError(errorText(error));
      })
      .finally(() => {
        if (!disposed) setPreparing(false);
      });
    return () => {
      disposed = true;
    };
  }, [
    lease,
    draft?.contentHash,
    draft?.generationState,
    fileCount,
    artifact?.id,
  ]);

  const ensureConnection = useCallback(
    async (providerId: string, modelId: string) => {
      if (!lease) throw new Error("尚未获取编辑所有权。");
      const selected = selections.find(
        (item) => item.provider.id === providerId && item.model.id === modelId,
      );
      if (!selected) throw new Error("模型配置不存在，请重新选择。");
      const key = `${selected.provider.id}:${selected.model.id}:${selected.provider.updatedAt}`;
      if (!connection.current || connectionKey.current !== key) {
        if (
          connection.current &&
          (await connection.current.remote.getSnapshot()).activeRunId
        )
          throw new Error("当前任务的模型配置已固定，请等其完成后切换。");
        await connection.current?.close();
        const conn = await connectAgent(lease, selected);
        if (closed.current) {
          await conn.close();
          throw new Error("编辑页已关闭。");
        }
        connection.current = conn;
        connectionKey.current = key;
        const generation = ++watchGeneration.current;
        void (async () => {
          for await (const event of conn.remote.observe()) {
            if (generation !== watchGeneration.current || closed.current) break;
            if (
              event.type === "model.delta" &&
              event.event &&
              typeof event.event === "object"
            ) {
              dispatchStream({ type: "model.delta", value: event.event });
            }
            if (event.type === "committed" || event.type === "run.terminal") {
              const snapshot = await conn.remote.getSnapshot();
              if (generation === watchGeneration.current) {
                dispatchStream({ type: "committed" });
                setMessages(snapshot.messages);
                setLiveRunId(snapshot.activeRunId);
                setJournalRevision((revision) => revision + 1);
                if (!starting.current) setBusy(!!snapshot.activeRunId);
              }
            }
          }
        })().catch((error) => {
          if (!closed.current) onError(errorText(error));
        });
      }
      return connection.current!;
    },
    [lease, selections],
  );
  const submit = useCallback(
    async (input: InputDraft) => {
      if (!lease || readonly) throw new Error("应用已在另一个标签页编辑");
      if (starting.current) throw new Error("正在提交需求，请稍候。");
      starting.current = true;
      onError("");
      let ownRun: RemoteRun | undefined;
      try {
        const conn = await ensureConnection(input.providerId, input.modelId);
        const before = await conn.remote.getSnapshot();
        if (before.activeRunId || before.inbox.length) {
          await conn.remote.enqueue({
            clientRequestId: input.id,
            text: input.text,
          });
          return;
        }
        setBusy(true);
        dispatchStream({ type: "reset" });
        const active = await conn.send(input);
        ownRun = active;
        run.current = active;
        starting.current = false;
        const result = await active.result;
        if (closed.current) return;
        setMessages((await conn.remote.getSnapshot()).messages);
        if (result.status !== "completed") onError(runFailureText(result));
      } finally {
        if (ownRun && run.current?.id === ownRun.id) run.current = undefined;
        starting.current = false;
        if (!closed.current) {
          const state = await connection.current?.remote
            .getSnapshot()
            .catch(() => undefined);
          setBusy(!!state?.activeRunId);
          if (!state?.activeRunId) dispatchStream({ type: "clear-text" });
        }
      }
    },
    [lease, readonly, ensureConnection],
  );
  const disconnect = async () => {
    await connection.current?.close();
    connection.current = undefined;
    watchGeneration.current++;
  };
  return {
    ...history,
    lease,
    readonly,
    busy,
    setBusy,
    preparing,
    delta: stream.text,
    reasoningDelta: stream.reasoning,
    streamingTools: stream.tools,
    submit,
    ensureConnection,
    disconnect,
    isClosed: () => closed.current,
    cancel: async () => {
      await connection.current?.remote.cancelActive();
    },
  };
}
