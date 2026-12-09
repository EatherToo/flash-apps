import { useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { AttachmentAdapter } from "@assistant-ui/react";
import { ingestImage } from "@flash/toolbox-core";
import { ProductError } from "@flash/toolbox-contracts";
import type { InputAttachment } from "@flash/toolbox-contracts";
import { database } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { resizeImageForModel } from "../image-processing";
import { useProductUI } from "../ui-state";

interface ResizeQuestion {
  id: string;
  name: string;
  resolve(): void;
  reject(): void;
}
export function useComposerAttachments(
  latest: RefObject<{ readonly?: boolean }>,
  inputRestoring: RefObject<boolean>,
  setFailure: (message: string) => void,
) {
  const refs = useRef(new Map<string, InputAttachment>()),
    urls = useRef(new Map<string, string>());
  const restoredAttachments = useRef(new WeakMap<File, InputAttachment>());
  const [urlVersion, setUrlVersion] = useState(0),
    [resizeQuestions, setResizeQuestions] = useState<ResizeQuestion[]>([]);
  const resizePending = useRef(new Map<string, ResizeQuestion>()),
    attachmentAbort = useRef(new AbortController());
  const askResize = (name: string) =>
    new Promise<void>((resolve, reject) => {
      const id = crypto.randomUUID();
      const finish = (accepted: boolean) => {
        resizePending.current.delete(id);
        setResizeQuestions((items) => items.filter((item) => item.id !== id));
        if (accepted) resolve();
        else reject(new ProductError("IMAGE_CANCELLED", "已取消添加图片。"));
      };
      const question = {
        id,
        name,
        resolve: () => finish(true),
        reject: () => finish(false),
      };
      resizePending.current.set(id, question);
      setResizeQuestions((items) => [...items, question]);
    });
  const adapter = useMemo<AttachmentAdapter>(
    () => ({
      accept: "image/png,image/jpeg,image/webp,image/gif",
      async add({ file }) {
        let attachment: InputAttachment;
        try {
          const restored = restoredAttachments.current.get(file);
          if (
            !restored &&
            (inputRestoring.current ||
              latest.current.readonly ||
              useProductUI.getState().databaseOutdated)
          )
            throw new ProductError(
              "INPUT_READ_ONLY",
              "输入正在恢复或当前页面只读。",
            );
          attachment =
            restored ??
            (await ingestImage(database, file, file.name, {
              signal: attachmentAbort.current.signal,
              ...(file.size > 4 * 1024 * 1024 && file.type !== "image/gif"
                ? {
                    transform: async (blob: Blob) => {
                      await askResize(file.name);
                      return resizeImageForModel(
                        blob,
                        attachmentAbort.current.signal,
                      );
                    },
                  }
                : {}),
            }));
        } catch (error) {
          if (!attachmentAbort.current.signal.aborted)
            setFailure(errorText(error));
          throw error;
        }
        refs.current.set(attachment.id, attachment);
        const stored = await database.blobs.get(attachment.blobId);
        urls.current.set(attachment.id, URL.createObjectURL(stored!.data));
        if (attachment.originalBlobId) {
          const original = await database.blobs.get(attachment.originalBlobId);
          if (original)
            urls.current.set(
              `${attachment.id}:original`,
              URL.createObjectURL(original.data),
            );
        }
        setUrlVersion((n) => n + 1);
        return {
          id: attachment.id,
          type: "image",
          name: attachment.name,
          contentType: attachment.mime,
          file,
          status: { type: "requires-action", reason: "composer-send" },
        };
      },
      async send(attachment) {
        const ref = refs.current.get(attachment.id);
        if (!ref) throw new Error("图片尚未准备完成。");
        return {
          id: ref.id,
          type: "image",
          name: ref.name,
          contentType: ref.mime,
          status: { type: "complete" },
          content: [{ type: "image", image: urls.current.get(ref.id)! }],
        };
      },
      async remove(attachment) {
        refs.current.delete(attachment.id);
        const url = urls.current.get(attachment.id);
        if (url) URL.revokeObjectURL(url);
        urls.current.delete(attachment.id);
        const original = urls.current.get(`${attachment.id}:original`);
        if (original) URL.revokeObjectURL(original);
        urls.current.delete(`${attachment.id}:original`);
        setUrlVersion((n) => n + 1);
      },
    }),
    [],
  );
  const imageContext = useMemo(() => new Map(urls.current), [urlVersion]);
  function dispose() {
    attachmentAbort.current.abort();
    for (const question of resizePending.current.values()) question.reject();
    for (const url of urls.current.values()) URL.revokeObjectURL(url);
  }
  return {
    refs,
    restoredAttachments,
    adapter,
    imageContext,
    resizeQuestions,
    dispose,
  };
}
