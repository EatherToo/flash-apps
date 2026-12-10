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
import { invariant, ProductError } from "@flash/toolbox-contracts";
import type { Selection } from "../infrastructure/worker-contracts";
import { database, credentials } from "../infrastructure/app-context";
import {
  connectAgent,
  createArtifactClient,
} from "../infrastructure/worker-clients";
import { errorText } from "../infrastructure/browser-utils";
import { trackPageCleanup } from "../page-resources";
import { useProductUI } from "../ui-state";
import { useExecutionHistory } from "./useExecutionHistory";

type AgentConnection = Awaited<ReturnType<typeof connectAgent>>;
interface ConnectionEpoch {
  controller: AbortController;
  pending: Set<Promise<AgentConnection>>;
  closing?: Promise<void>;
}
interface EditorLifecycle {
  controller: AbortController;
  connections: ConnectionEpoch;
  lease?: EditorLease;
  acquiring?: Promise<void>;
  closing?: Promise<void>;
}
const newConnectionEpoch = (): ConnectionEpoch => ({
  controller: new AbortController(),
  pending: new Set(),
});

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
  const lifecycle = useRef<EditorLifecycle | undefined>(undefined);
  const isCurrentLifecycle = useCallback((scope: EditorLifecycle) =>
    lifecycle.current === scope && !scope.controller.signal.aborted &&
    !useProductUI.getState().databaseOutdated, []);
  const closeConnections = useCallback((scope: EditorLifecycle, epoch: ConnectionEpoch): Promise<void> => {
    if (epoch.closing) return epoch.closing;
    const creations = [...epoch.pending];
    const current = lifecycle.current === scope && scope.connections === epoch;
    const conn = current ? connection.current : undefined;
    epoch.controller.abort();
    if (current) {
      connection.current = undefined;
      connectionKey.current = "";
      watchGeneration.current++;
    }
    const established = Promise.allSettled(conn ? [conn.close()] : []);
    const creating = Promise.allSettled(creations).then((results) =>
      Promise.allSettled(results.flatMap((result) => result.status === "fulfilled" ? [result.value.close()] : [])),
    );
    epoch.closing = Promise.all([established, creating]).then((results) => {
      const errors = results.flat().filter((result) => result.status === "rejected").map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, "生成连接未能完整关闭，请检查已保存的运行状态。");
    });
    return epoch.closing;
  }, []);
  const history = useExecutionHistory(
    draft?.sessionId,
    draft?.contextEpoch,
    journalRevision,
    liveRunId,
    onError,
  );
  const { setMessages } = history;

  useEffect(() => {
    let disposed = false;
    const previous = lifecycle.current;
    const scope: EditorLifecycle = { controller: new AbortController(), connections: newConnectionEpoch() };
    lifecycle.current = scope;
    closed.current = false;
    setLease(undefined);
    setReadonly(false);
    const stop = (): Promise<void> => {
      if (scope.closing) return scope.closing;
      scope.controller.abort();
      const current = lifecycle.current === scope;
      if (current) closed.current = true;
      const compilerClient = current ? compiler.current : undefined;
      if (current) compiler.current = undefined;
      const resources = closeConnections(scope, scope.connections);
      scope.closing = Promise.allSettled([
        scope.acquiring ?? Promise.resolve(),
        resources,
        Promise.resolve().then(() => compilerClient?.close()),
      ]).then(async (results) => {
        const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
        try { await scope.lease?.release(); } catch (error) { errors.push(error); }
        if (errors.length) throw new AggregateError(errors, "编辑器资源未能完整清理，请检查已保存的输入后刷新。");
      });
      return scope.closing;
    };
    const expire = () => {
      if (disposed || lifecycle.current !== scope) return;
      setLease(undefined);
      setBusy(false);
      setPreparing(false);
      setLiveRunId(undefined);
      void trackPageCleanup(stop()).catch(() => {});
    };
    // Zustand notifies synchronously from versionchange, before the database
    // controller flushes input and waits for registered editor cleanup.
    const unsubscribe = useProductUI.subscribe((state) => {
      if (state.databaseOutdated) expire();
    });
    scope.acquiring = (async () => {
      await previous?.closing?.catch(() => {});
      if (!isCurrentLifecycle(scope)) return;
      const value = await acquireEditor(database, projectId);
      scope.lease = value;
      if (!isCurrentLifecycle(scope)) return;
      await inspectRecovery(database, value);
      if (!isCurrentLifecycle(scope)) return;
      await pruneCheckpoints(database, projectId);
      if (!isCurrentLifecycle(scope)) return;
      compiler.current = createArtifactClient(value);
      setLease(value);
    })()
      .catch((error) => {
        if (!disposed && isCurrentLifecycle(scope)) {
          setReadonly(true);
          onError(errorText(error));
        }
      });
    if (useProductUI.getState().databaseOutdated) expire();
    return () => {
      disposed = true;
      unsubscribe();
      void trackPageCleanup(stop()).catch((error) => useProductUI.getState().notify(errorText(error)));
    };
  }, [projectId, closeConnections, isCurrentLifecycle]);
  useEffect(() => {
    if (artifact) {
      setPreparing(false);
      return;
    }
    const scope = lifecycle.current;
    if (!lease || !scope || !isCurrentLifecycle(scope) || !draft || draft.generationState !== "idle" || !fileCount)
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
      const scope = lifecycle.current;
      invariant(scope && scope.lease === lease, "EDITOR_CLOSED", "编辑会话已失效，请重新进入。");
      const epoch = scope.connections;
      const assertLifecycle = () => {
        invariant(isCurrentLifecycle(scope) && scope.connections === epoch && !epoch.controller.signal.aborted,
          "EDITOR_CLOSED", "编辑器生命周期已结束，本次未发送。");
        lease.assert();
      };
      assertLifecycle();
      const selected = selections.find(
        (item) => item.provider.id === providerId && item.model.id === modelId,
      );
      if (!selected) throw new Error("模型配置不存在，请重新选择。");
      const cached = connection.current;
      if (cached?.isClosed()) {
        connection.current = undefined;
        connectionKey.current = "";
        watchGeneration.current++;
        await cached.close();
        assertLifecycle();
      }
      const key = JSON.stringify([selected.provider.id, selected.model.id, selected.provider.updatedAt, credentials.generation(providerId)]);
      if (!connection.current || connectionKey.current !== key) {
        const previous = connection.current;
        if (previous) {
          const snapshot = await previous.remote.getSnapshot();
          assertLifecycle();
          if (snapshot.activeRunId)
            throw new Error("当前任务的模型配置已固定，请等其完成后切换。");
          await previous.close();
          assertLifecycle();
        }
        const creation = connectAgent(lease, selected, AbortSignal.any([scope.controller.signal, epoch.controller.signal]));
        epoch.pending.add(creation);
        let conn: AgentConnection;
        try {
          conn = await creation;
          try {
            assertLifecycle();
            invariant(conn.isCurrent(), "CONNECTION_CANCELLED", "模型凭据已变化，本次未发送。");
          } catch (error) {
            await conn.close();
            throw error;
          }
        } finally {
          epoch.pending.delete(creation);
        }
        connection.current = conn;
        connectionKey.current = JSON.stringify([selected.provider.id, selected.model.id, selected.provider.updatedAt, conn.credentialGeneration]);
        const generation = ++watchGeneration.current;
        void (async () => {
          for await (const event of conn.remote.observe()) {
            if (generation !== watchGeneration.current || !isCurrentLifecycle(scope) || epoch.controller.signal.aborted || conn.isClosed()) break;
            if (
              event.type === "model.delta" &&
              event.event &&
              typeof event.event === "object"
            ) {
              dispatchStream({ type: "model.delta", value: event.event });
            }
            if (event.type === "committed" || event.type === "run.terminal") {
              const snapshot = await conn.remote.getSnapshot();
              if (generation === watchGeneration.current && isCurrentLifecycle(scope) && !epoch.controller.signal.aborted) {
                dispatchStream({ type: "committed" });
                setMessages(snapshot.messages);
                setLiveRunId(snapshot.activeRunId);
                setJournalRevision((revision) => revision + 1);
                if (!starting.current) setBusy(!!snapshot.activeRunId);
              }
            }
          }
        })().catch((error) => {
          if (generation === watchGeneration.current && isCurrentLifecycle(scope) && !epoch.controller.signal.aborted && !conn.isClosed()) onError(errorText(error));
        });
      }
      return connection.current!;
    },
    [lease, selections, isCurrentLifecycle],
  );
  const submit = useCallback(
    async (input: InputDraft) => {
      if (!lease || readonly) throw new Error("应用已在另一个标签页编辑");
      const scope = lifecycle.current;
      invariant(scope && isCurrentLifecycle(scope), "EDITOR_CLOSED", "编辑器生命周期已结束，本次未发送。");
      if (starting.current) throw new Error("正在提交需求，请稍候。");
      starting.current = true;
      onError("");
      let ownRun: RemoteRun | undefined;
      try {
        const conn = await ensureConnection(input.providerId, input.modelId);
        invariant(conn.isCurrent(), "CREDENTIAL_CHANGED", "连接已取消或模型凭据已变化，请确认后再次发送。");
        const before = await conn.remote.getSnapshot();
        invariant(conn.isCurrent(), "CREDENTIAL_CHANGED", "连接已取消或模型凭据已变化，请确认后再次发送。");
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
        if (!isCurrentLifecycle(scope)) return;
        if (conn.isClosed()) {
          setLiveRunId(undefined);
          setJournalRevision((revision) => revision + 1);
          return;
        }
        setMessages((await conn.remote.getSnapshot()).messages);
        if (result.status !== "completed") {
          if (/\b(?:401|403)\b|authentication|unauthorized|invalid.api.key/i.test(result.error ?? "")) {
            const selected = selections.find((item) => item.provider.id === input.providerId);
            if (selected) credentials.reject(input.providerId, selected.provider.baseUrl, conn.credentialGeneration);
            throw new ProductError("CREDENTIAL_REJECTED", "服务拒绝了本次请求的 Key。输入已保留，请重新输入 Key 后再次发送。");
          }
          onError(runFailureText(result));
        }
      } finally {
        if (ownRun && run.current?.id === ownRun.id) run.current = undefined;
        if (lifecycle.current === scope) starting.current = false;
        if (isCurrentLifecycle(scope)) {
          const current = connection.current;
          const state = current && !current.isClosed()
            ? await current.remote.getSnapshot().catch(() => undefined)
            : undefined;
          setBusy(!!state?.activeRunId);
          if (!state?.activeRunId) dispatchStream({ type: "clear-text" });
        }
      }
    },
    [lease, readonly, ensureConnection, isCurrentLifecycle],
  );
  const disconnect = async () => {
    const scope = lifecycle.current;
    if (!scope) return;
    const epoch = scope.connections;
    await closeConnections(scope, epoch);
    if (isCurrentLifecycle(scope) && scope.connections === epoch) {
      scope.connections = newConnectionEpoch();
      setBusy(false);
      setLiveRunId(undefined);
    }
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
      const current = connection.current;
      if (current && !current.isClosed()) await current.remote.cancelActive();
    },
  };
}
