import { sha256, invariant } from "@flash/toolbox-contracts";
import type { InputDraft } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import { saveInputDraft } from "./attachments";

type InputValue = Omit<InputDraft, "id" | "updatedAt">;
/** A durable dispatch identity survives uncertain acknowledgements and refresh. */
export async function prepareInputSubmission(
  db: ToolboxDatabase,
  composerId: string,
  value: InputValue,
): Promise<InputDraft> {
  invariant(
    composerId.length > 0 && composerId.length <= 200,
    "INVALID_INPUT",
    "输入表单标识无效。",
  );
  const fingerprint = await sha256(
    JSON.stringify({
      projectId: value.projectId ?? null,
      text: value.text,
      attachments: value.attachments,
      providerId: value.providerId,
      modelId: value.modelId,
    }),
  );
  return db.transaction(
    "rw",
    [db.settings, db.inputDrafts, db.blobs],
    async () => {
      const key = `input-submission:${composerId}`;
      const previous = (await db.settings.get(key))?.value as
        | { id?: string; fingerprint?: string }
        | undefined;
      if (previous?.fingerprint === fingerprint && previous.id) {
        const stored = await db.inputDrafts.get(previous.id);
        if (stored) {
          invariant(
            stored.text === value.text &&
              stored.providerId === value.providerId &&
              stored.modelId === value.modelId &&
              JSON.stringify(stored.attachments) ===
                JSON.stringify(value.attachments) &&
              (!value.projectId || stored.projectId === value.projectId),
            "INPUT_CONFLICT",
            "已保存的请求内容发生变化，请检查输入后重新提交。",
          );
          return stored;
        }
      }
      const input: InputDraft = {
        ...value,
        id: crypto.randomUUID(),
        updatedAt: Date.now(),
      };
      await saveInputDraft(db, input);
      await db.settings.put({ id: key, value: { id: input.id, fingerprint } });
      return input;
    },
  );
}
export async function acknowledgeInputSubmission(
  db: ToolboxDatabase,
  composerId: string,
  inputId: string,
) {
  await db.transaction("rw", db.settings, async () => {
    const key = `input-submission:${composerId}`;
    const previous = (await db.settings.get(key))?.value as
      | { id?: string }
      | undefined;
    if (previous?.id === inputId) await db.settings.delete(key);
  });
}
