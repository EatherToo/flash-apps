import type { JournalEvent, RunResult } from "@flash/agent-loop";
import type { ToolboxDatabase } from "../persistence/database";
import type { TurnEvidence } from "@flash/toolbox-contracts";
import { assertLease } from "../projects/editor-lease";
import type { EditorLease } from "../projects/editor-lease";

export function createRunReconciler(
  db: ToolboxDatabase,
  draftId: string,
  sessionId: string,
  history: () => readonly JournalEvent[],
  lease: EditorLease,
) {
  const settledRuns = new Map<string, Promise<void>>();
  async function reconcileWithdrawals() {
    const ids = new Set(history().filter((event) => event.type === "input.withdrawal").flatMap((event) => {
      const payload = event.payload as { id?: unknown; result?: { outcome?: unknown } };
      return payload.result?.outcome === "withdrawn" && typeof payload.id === "string" ? [payload.id] : [];
    }));
    if (!ids.size) return;
    await db.transaction("rw", [db.projects, db.writers, db.drafts, db.submissions], async () => {
      await assertLease(db, lease);
      if ((await db.drafts.get(draftId))?.sessionId !== sessionId) return;
      await db.submissions.where("sessionId").equals(sessionId)
        .filter((row) => row.projectId === lease.projectId && row.status === "pending" && !!row.queueId && ids.has(row.queueId))
        .modify({ status: "cancelled" });
    });
  }
  async function persistResult(result: RunResult): Promise<void> {
    const existing = settledRuns.get(result.runId);
    if (existing) return existing;
    const operation = (async () => {
      const started = history().find(
        (event) => event.type === "run.started" && event.runId === result.runId,
      );
      const clientRequestId = (
        started?.payload as { clientRequestId?: string } | undefined
      )?.clientRequestId;
      const recovery =
        result.durability !== "committed" ||
        result.unresolvedInvocations.length > 0 ||
        result.cleanup !== "complete" ||
        result.status === "interrupted";
      await db.transaction("rw", [db.drafts, db.submissions, db.settings], async () => {
        const draft = await db.drafts.get(draftId);
        if (
          draft?.sessionId === sessionId &&
          (!draft.activeRunId || draft.activeRunId === result.runId)
        ) {
          const next = {
            ...draft,
            generationState: recovery
              ? ("needs_recovery" as const)
              : ("idle" as const),
            updatedAt: Date.now(),
          };
          delete next.activeRunId;
          await db.drafts.put(next);
          const id = `turn:${draft.projectId}:latest`;
          const evidence = (await db.settings.get(id))?.value as TurnEvidence | undefined;
          if (evidence?.runId === result.runId) await db.settings.put({ id, value: {
            ...evidence, afterContentHash: draft.contentHash, afterRevision: draft.revision, terminalStatus: recovery ? "interrupted" : result.status,
          } });
        }
        if (clientRequestId)
          await db.submissions.update(clientRequestId, {
            status: recovery
              ? "interrupted"
              : result.status === "completed"
                ? "completed"
                : result.status === "interrupted"
                  ? "interrupted"
                  : "failed",
          });
      });
    })();
    settledRuns.set(result.runId, operation);
    return operation;
  }
  async function flushSettled() {
    for (const event of history())
      if (event.type === "run.settled") {
        const result = (event.payload as { result?: RunResult }).result;
        if (result) await persistResult(result);
      }
    await Promise.all(settledRuns.values());
    await reconcileWithdrawals();
  }
  return { persistResult, flushSettled, reconcileWithdrawals };
}
