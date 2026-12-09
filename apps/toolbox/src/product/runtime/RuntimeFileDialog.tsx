import * as Dialog from "@radix-ui/react-dialog";
import { ProductError } from "@flash/toolbox-contracts";
import type { RefObject } from "react";
import type { FilePrompt } from "./useFileInteraction";

export function RuntimeFileDialog({
  prompt,
  fileInput,
  downloadUrl,
}: {
  prompt: FilePrompt | null;
  fileInput: RefObject<HTMLInputElement | null>;
  downloadUrl: string | undefined;
}) {
  const cancel = () => {
    if (prompt?.type === "pick") prompt.resolve([]);
    else prompt?.reject(new ProductError("USER_CANCELLED", "用户取消了下载。"));
  };
  return (
    <Dialog.Root
      open={!!prompt}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="restore-dialog">
          <Dialog.Title>
            {prompt?.type === "pick" ? "选择应用文件" : "下载应用文件"}
          </Dialog.Title>
          <Dialog.Description>
            {prompt?.type === "pick"
              ? "所选文件仅交给当前应用处理，不会自动发送给模型。"
              : "应用已生成输出，点击下方链接下载到本机。"}
          </Dialog.Description>
          <div>
            <button className="button secondary" onClick={cancel}>
              取消
            </button>
            {prompt?.type === "pick" ? (
              <button
                className="button primary"
                onClick={() => fileInput.current?.click()}
              >
                选择本机文件
              </button>
            ) : (
              <a
                className="button primary"
                href={downloadUrl}
                download={prompt?.name}
                onClick={() => {
                  const request = prompt;
                  setTimeout(() => request?.resolve(undefined), 0);
                }}
              >
                下载 {prompt?.name}
              </a>
            )}
          </div>
          <input
            ref={fileInput}
            className="sr-only"
            type="file"
            accept={prompt?.options?.accept.join(",") ?? ""}
            multiple={prompt?.options?.multiple ?? false}
            aria-label="选择应用文件"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (prompt?.type === "pick") prompt.resolve(files);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
