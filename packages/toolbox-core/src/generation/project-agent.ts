import { createSession, openSession } from "@flash/agent-loop";
import type {
  AgentRun,
  AgentSession,
  AgentTool,
  RunResult,
  SessionServices,
} from "@flash/agent-loop";
import { createIndexedDBJournal } from "@flash/agent-loop/browser";
import { invariant } from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "../projects/editor-lease";
import type { EditorLease } from "../projects/editor-lease";
import { readSnapshot } from "../projects/snapshots";
import { saveCheckpoint } from "../projects/checkpoints";
import { createProductTools } from "./product-tools";
import { systemPrompt } from "./system-prompt";
import { productGenerationLimits } from "./policy";
import type { ProjectAgentOptions, SubmitInput } from "./types";
import { createRunReconciler } from "./run-reconciliation";
import { createSubmissionService } from "./submission-service";
export async function openProjectAgent(
  db: ToolboxDatabase,
  lease: EditorLease,
  options: ProjectAgentOptions,
) {
  await assertLease(db, lease);
  const initial = await readSnapshot(db, lease.projectId);
  const sessionId = initial.draft.sessionId ?? crypto.randomUUID();
  const ownJournal = options.journal
    ? undefined
    : await createIndexedDBJournal({ databaseName: "flash-agent-product" });
  const journal = options.journal ?? ownJournal!;
  let session: AgentSession;
  let active: AgentRun | undefined,
    starting = false,
    enqueuing = false,
    closed = false;
  let services: SessionServices;
  const checkpointedRuns = new Set<string>();
  const tools = await createProductTools(db, lease, options.compiler);
  const config = {
    sessionId,
    model: options.model,
    modelId: options.modelId,
    journal,
    tools,
    systemPrompt,
    limits: {
      ...productGenerationLimits,
      ...options.limits,
    },
    authorize: async (tool: AgentTool) => tool.effect !== "external",
    extensions: [
      {
        async setup(value: SessionServices) {
          services = value;
        },
        async prepareStep() {
          const runId = session.snapshot().activeRunId;
          if (runId && !checkpointedRuns.has(runId)) {
            await saveCheckpoint(db, lease, { reason: "before_run", runId });
            checkpointedRuns.add(runId);
            const event = services
              .history()
              .find(
                (event) =>
                  event.type === "run.started" && event.runId === runId,
              );
            const clientRequestId = (
              event?.payload as { clientRequestId?: string } | undefined
            )?.clientRequestId;
            await db.transaction(
              "rw",
              [db.projects, db.writers, db.drafts, db.submissions],
              async () => {
                await assertLease(db, lease);
                await db.drafts.update(initial.draft.id, {
                  generationState: "running",
                  activeRunId: runId,
                  generationWriterEpoch: lease.epoch,
                });
                if (clientRequestId)
                  await db.submissions.update(clientRequestId, {
                    status: "accepted",
                    runId,
                  });
              },
            );
          }
          return {};
        },
      },
    ],
  };
  try {
    session = (await journal.read(sessionId)).length
      ? await openSession(config)
      : await createSession(config);
    await db.transaction(
      "rw",
      [db.projects, db.writers, db.drafts, db.projectSessions],
      async () => {
        await assertLease(db, lease);
        await db.drafts.update(initial.draft.id, { sessionId });
        if (!(await db.projectSessions.get(sessionId)))
          await db.projectSessions.add({
            id: sessionId,
            projectId: lease.projectId,
            contextEpoch: initial.draft.contextEpoch,
            providerId: options.providerId,
            modelId: options.modelId,
            createdAt: Date.now(),
          });
      },
    );
  } catch (error) {
    await ownJournal?.dispose();
    throw error;
  }
  const rawStart = session.start.bind(session);
  const rawEnqueue = session.enqueue.bind(session);
  const rawResumeQueue = session.resumeQueue.bind(session);
  const rawCancelInput = session.cancelInput.bind(session);
  const rawClose = session.close.bind(session);
  const rawWaitForIdle = session.waitForIdle.bind(session);
  const { persistResult, flushSettled, reconcileWithdrawals } = createRunReconciler(
    db,
    initial.draft.id,
    sessionId,
    () => services.history(),
    lease,
  );
  await reconcileWithdrawals();
  const observeResults = (async () => {
    for await (const event of session.observe())
      if (event.type === "run.terminal" && event.result)
        await persistResult(event.result as RunResult);
  })();
  void observeResults.catch(async () => {
    await db.drafts
      .update(initial.draft.id, { generationState: "needs_recovery" })
      .catch(() => {});
  });
  async function settle(input: SubmitInput, raw: AgentRun): Promise<RunResult> {
    const result = await raw.result;
    await persistResult(result);
    return result;
  }
  const { persistInput, prepareInput } = createSubmissionService(
    db,
    lease,
    initial.draft.id,
    sessionId,
    options,
  );
  return {
    session,
    modelRef: { providerId: options.providerId, modelId: options.modelId },
    async start(input: SubmitInput): Promise<AgentRun> {
      invariant(
        !closed && !starting && !active && !session.snapshot().activeRunId,
        "RUN_ACTIVE",
        "已有生成任务，请等待或停止后再发送。",
      );
      invariant(
        input.clientRequestId &&
          (input.text.trim() || input.attachments.length),
        "INVALID_INPUT",
        "请输入需求或添加图片。",
      );
      starting = true;
      try {
        const { images, previous } = await prepareInput(input);
        const replay =
          !!previous?.runId &&
          ["completed", "failed"].includes(previous.status);
        if (!replay)
          await db.drafts.update(initial.draft.id, {
            generationState: "running",
            generationWriterEpoch: lease.epoch,
          });
        let raw: AgentRun;
        try {
          raw = await rawStart({
            clientRequestId: input.clientRequestId,
            text: input.text,
            ...(images.length ? { images } : {}),
          });
        } catch (error) {
          if (!replay)
            await db.drafts.update(initial.draft.id, {
              generationState:
                session.snapshot().status === "recovery_required" ||
                session.snapshot().unresolvedInvocations.length
                  ? "needs_recovery"
                  : "idle",
            });
          throw error;
        }
        if (!replay)
          await db.submissions.update(input.clientRequestId, {
            runId: raw.id,
            status: "accepted",
          });
        const result = settle(input, raw).finally(() => {
          if (active?.id === raw.id) active = undefined;
        });
        const run: AgentRun = {
          id: raw.id,
          events: raw.events,
          result,
          cancel: (reason) => raw.cancel(reason),
        };
        active = run;
        return run;
      } finally {
        starting = false;
      }
    },
    async enqueue(input: SubmitInput) {
      invariant(
        !closed && !starting && !enqueuing,
        "RUN_ACTIVE",
        "输入正在提交，请稍候。",
      );
      enqueuing = true;
      try {
        const { previous, images } = await prepareInput(input, false);
        const existing = session
          .snapshot()
          .inbox.find(
            (item) => item.input.clientRequestId === input.clientRequestId,
          );
        if (existing) return existing.id;
        if (previous?.queueId || previous?.runId)
          return previous.queueId ?? previous.runId!;
        invariant(
          session.snapshot().inbox.length < 3,
          "QUEUE_LIMIT",
          "最多等待 3 条需求。",
        );
        if (!previous) await persistInput(input);
        const queueId = await rawEnqueue({
          clientRequestId: input.clientRequestId,
          text: input.text,
          ...(images.length ? { images } : {}),
        });
        await db.submissions.update(input.clientRequestId, { queueId });
        return queueId;
      } finally {
        enqueuing = false;
      }
    },
    async resumeQueue() {
      await assertLease(db, lease);
      await rawResumeQueue();
    },
    async cancelQueued(queueId: string, requestId: string) {
      const item = session.snapshot().inbox.find((item) => item.id === queueId);
      const result = await rawCancelInput(queueId, requestId);
      if (result.outcome === "withdrawn" && item?.input.clientRequestId)
        await db.submissions.update(item.input.clientRequestId, {
          status: "cancelled",
        });
      await reconcileWithdrawals();
      return result;
    },
    async waitForIdle() {
      await rawWaitForIdle();
      await flushSettled();
    },
    async close() {
      if (closed) return;
      closed = true;
      active?.cancel("editor_closed");
      await active?.result.catch(() => {});
      await rawClose();
      await observeResults.catch(() => {});
      await flushSettled();
      await ownJournal?.dispose();
    },
  };
}
