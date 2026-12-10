import type { JournalEvent, RunResult } from "@flash/agent-loop";
import type { ToolboxDatabase } from "../persistence/database";

export function createRunReconciler(
  db: ToolboxDatabase,
  draftId: string,
  sessionId: string,
  history: () => readonly JournalEvent[],
) {
  const settledRuns = new Map<string, Promise<void>>();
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
      await db.transaction("rw", [db.drafts, db.submissions], async () => {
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
  }
  return { persistResult, flushSettled };
}
