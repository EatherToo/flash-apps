import Dexie from "dexie";
import { invariant, sha256 } from "@flash/toolbox-contracts";
import type { InputDraft } from "@flash/toolbox-contracts";
import type { CancelInputResult } from "@flash/agent-loop";
import type { ToolboxDatabase } from "../persistence/database";
import { saveInputDraft } from "./attachments";
import { assertLease } from "../projects/editor-lease";
import type { EditorLease } from "../projects/editor-lease";
export interface WithdrawalIntent {
  version: 1; id: string; requestId: string; projectId: string; submissionId: string;
  queueId: string; composerId: string; composerVersion: string; inputId: string;
  mode: "append" | "replace"; status: "pending" | "committed" | "cancelled";
  phase: "prepared" | "sent";
  result?: { inputId?: string; conflict: boolean; outcome: CancelInputResult["outcome"] };
}
const inputVersion = (input: InputDraft | undefined) => sha256(JSON.stringify(input ? {
  text: input.text, attachments: input.attachments, providerId: input.providerId, modelId: input.modelId,
} : null));
export async function beginInputWithdrawal(db: ToolboxDatabase, lease: EditorLease, input: { requestId: string; projectId: string; submissionId: string; composerId: string; mode: "append" | "replace" }): Promise<WithdrawalIntent> {
  invariant(input.requestId.length > 0 && input.requestId.length <= 200, "INVALID_OPERATION", "取回操作无效。");
  const id = `withdraw-intent:${input.projectId}:${input.requestId}`;
  return db.transaction("rw", [db.settings, db.submissions, db.inputDrafts, db.projects, db.writers], async () => {
    await assertLease(db, lease);
    invariant(input.projectId === lease.projectId, "PROJECT_MISMATCH", "取回需求不属于当前应用。");
    const previous = (await db.settings.get(id))?.value as WithdrawalIntent | undefined;
    if (previous) {
      invariant(previous.submissionId === input.submissionId && previous.composerId === input.composerId && previous.mode === input.mode, "OPERATION_CONFLICT", "取回操作参数不同。");
      return previous;
    }
    const source = await db.submissions.get(input.submissionId);
    invariant(source?.projectId === input.projectId && source.status === "pending" && source.queueId, "INPUT_STARTED", "该需求已开始处理或不在队列中。");
    const project = await db.projects.get(input.projectId);
    invariant(project && !project.deletedAt, "PROJECT_NOT_FOUND", "应用不存在。");
    const composerVersion = await Dexie.waitFor(inputVersion(await db.inputDrafts.get(input.composerId)));
    const intent: WithdrawalIntent = { version: 1, id, ...input, queueId: source.queueId, composerVersion, inputId: `withdrawn:${crypto.randomUUID()}`, status: "pending", phase: "prepared" };
    await db.settings.add({ id, value: intent });
    return intent;
  });
}
export async function markInputWithdrawalSent(db: ToolboxDatabase, lease: EditorLease, intentId: string): Promise<WithdrawalIntent> {
  return db.transaction("rw", [db.settings, db.projects, db.writers], async () => {
    await assertLease(db, lease);
    const intent = (await db.settings.get(intentId))?.value as WithdrawalIntent | undefined;
    invariant(intent?.projectId === lease.projectId && intent.status !== "cancelled", "WITHDRAWAL_CANCELLED", "取回意图已取消或不存在。");
    const sent = { ...intent, phase: "sent" as const };
    await db.settings.put({ id: intentId, value: sent });
    return sent;
  });
}
export async function cancelPreparedInputWithdrawal(db: ToolboxDatabase, lease: EditorLease, intentId: string) {
  await db.transaction("rw", [db.settings, db.projects, db.writers], async () => {
    await assertLease(db, lease);
    const intent = (await db.settings.get(intentId))?.value as WithdrawalIntent | undefined;
    invariant(intent?.projectId === lease.projectId && intent.status === "pending" && intent.phase === "prepared", "WITHDRAWAL_UNCERTAIN", "命令可能已送达 SDK，请先继续核对原回执，不能丢弃未知结果。");
    await db.settings.put({ id: intentId, value: { ...intent, status: "cancelled" } });
  });
}
export async function completeInputWithdrawal(db: ToolboxDatabase, lease: EditorLease, intentId: string, result: CancelInputResult): Promise<{ inputId?: string; conflict: boolean; outcome: CancelInputResult["outcome"] }> {
  return db.transaction("rw", [db.settings, db.submissions, db.inputDrafts, db.blobs, db.projects, db.writers], async () => {
    await assertLease(db, lease);
    const intent = (await db.settings.get(intentId))?.value as WithdrawalIntent | undefined;
    invariant(intent?.version === 1, "WITHDRAWAL_MISSING", "取回意图不存在。");
    invariant(intent.projectId === lease.projectId, "PROJECT_MISMATCH", "取回意图不属于当前应用。");
    if (intent.status === "committed") return intent.result!;
    invariant(intent.status !== "cancelled", "WITHDRAWAL_CANCELLED", "取回意图已取消。");
    invariant(intent.phase === "sent", "WITHDRAWAL_NOT_SENT", "SDK 命令尚未发送，不能完成取回。");
    const source = await db.submissions.get(intent.submissionId);
    invariant(source?.projectId === intent.projectId, "INPUT_MISSING", "来源需求不存在。");
    const project = await db.projects.get(intent.projectId);
    invariant(project && !project.deletedAt, "PROJECT_NOT_FOUND", "应用不存在。");
    if (result.outcome !== "withdrawn") {
      const receipt = { conflict: false, outcome: result.outcome };
      await db.settings.put({ id: intentId, value: { ...intent, status: "committed", result: receipt } });
      return receipt;
    }
    invariant(result.queueId === intent.queueId, "INPUT_CONFLICT", "取回回执不属于此需求。");
    const composer = await db.inputDrafts.get(intent.composerId);
    const conflict = await Dexie.waitFor(inputVersion(composer)) !== intent.composerVersion;
    const target: InputDraft = { id: intent.inputId, projectId: intent.projectId, text: source.text, attachments: structuredClone(source.attachments), providerId: "", modelId: "", updatedAt: Date.now() };
    if (!conflict && composer) {
      if (intent.mode === "append") {
        target.text = [composer.text, source.text].filter(Boolean).join("\n\n");
        target.attachments = [...composer.attachments, ...source.attachments];
      } else if (composer.text || composer.attachments.length) {
        await saveInputDraft(db, { ...composer, id: `saved:${crypto.randomUUID()}`, providerId: "", modelId: "" });
      }
    }
    await saveInputDraft(db, target);
    await db.submissions.update(source.id, { status: "cancelled" });
    const receipt = { inputId: target.id, conflict, outcome: result.outcome };
    await db.settings.put({ id: intentId, value: { ...intent, status: "committed", result: receipt } });
    return receipt;
  });
}
