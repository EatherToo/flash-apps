import { imageFromBlob } from "@flash/agent-loop";
import { invariant, sha256 } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { assertLease } from "../projects/editor-lease";
import type { EditorLease } from "../projects/editor-lease";
import type { SubmitInput } from "./types";

export function createSubmissionService(
  db: ToolboxDatabase,
  lease: EditorLease,
  draftId: string,
  sessionId: string,
  modelRef: { providerId: string; modelId: string },
) {
  async function persistInput(input: SubmitInput) {
    await db.submissions.add({
      id: input.clientRequestId,
      text: input.text,
      attachments: input.attachments,
      providerId: modelRef.providerId,
      modelId: modelRef.modelId,
      updatedAt: Date.now(),
      projectId: lease.projectId,
      sessionId,
      status: "pending",
    });
  }
  async function prepareInput(input: SubmitInput, persist = true) {
    await assertLease(db, lease);
    const draft = await db.drafts.get(draftId);
    invariant(
      draft &&
        !["interrupted", "needs_recovery"].includes(draft.generationState) &&
        !(
          draft.generationState === "running" &&
          (draft.generationWriterEpoch ?? 0) !== lease.epoch
        ),
      "RECOVERY_REQUIRED",
      "请先检查并恢复中断的草稿，之后再继续生成。",
    );
    invariant(
      input.clientRequestId && (input.text.trim() || input.attachments.length),
      "INVALID_INPUT",
      "请输入需求或添加图片。",
    );
    const previous = await db.submissions.get(input.clientRequestId);
    if (previous)
      invariant(
        previous.projectId === lease.projectId &&
          previous.text === input.text &&
          previous.providerId === modelRef.providerId &&
          previous.modelId === modelRef.modelId &&
          JSON.stringify(previous.attachments) ===
            JSON.stringify(input.attachments),
        "INPUT_CONFLICT",
        "相同输入 ID 的内容已改变。",
      );
    const images = await Promise.all(
      input.attachments.map(async (attachment) => {
        const blob = await db.blobs.get(attachment.blobId);
        invariant(blob, "ATTACHMENT_MISSING", "参考图片已丢失。");
        invariant(
          (await sha256(new Uint8Array(await blob.data.arrayBuffer()))) ===
            attachment.blobId,
          "ATTACHMENT_CORRUPT",
          "参考图片校验失败。",
        );
        return imageFromBlob(blob.data);
      }),
    );
    if (!previous && persist) await persistInput(input);
    return { previous, images };
  }
  return { persistInput, prepareInput };
}
