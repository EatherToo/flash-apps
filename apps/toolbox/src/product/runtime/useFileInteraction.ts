import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PickOptions } from "@flash/toolbox-core";
import { ProductError } from "@flash/toolbox-contracts";

export type FilePrompt = {
  id: string;
  type: "pick" | "download";
  options?: PickOptions;
  blob?: Blob;
  name?: string;
  resolve(value: File[] | undefined): void;
  reject(error: Error): void;
};
export function useFileInteraction() {
  const [prompt, setPrompt] = useState<FilePrompt | null>(null),
    promptRef = useRef<FilePrompt | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const ask = useCallback(
    (
      input:
        | { type: "pick"; options: PickOptions }
        | { type: "download"; blob: Blob; name: string },
      signal: AbortSignal,
    ) =>
      new Promise<File[] | undefined>((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        if (promptRef.current) {
          reject(new ProductError("FILE_PICK_BUSY", "请先完成当前文件操作。"));
          return;
        }
        const id = crypto.randomUUID();
        let done = false;
        const finish = (value?: File[], error?: Error) => {
          if (done) return;
          done = true;
          signal.removeEventListener("abort", abort);
          if (promptRef.current?.id === id) {
            promptRef.current = null;
            setPrompt(null);
          }
          if (error) reject(error);
          else resolve(value);
        };
        const abort = () =>
          finish(undefined, new DOMException("Runtime closed", "AbortError"));
        const request: FilePrompt = {
          id,
          ...input,
          resolve: (value) => finish(value),
          reject: (error) => finish(undefined, error),
        };
        promptRef.current = request;
        setPrompt(request);
        signal.addEventListener("abort", abort, { once: true });
      }),
    [],
  );
  const downloadUrl = useMemo(
    () =>
      prompt?.type === "download" && prompt.blob
        ? URL.createObjectURL(
            new Blob([prompt.blob], { type: "application/octet-stream" }),
          )
        : undefined,
    [prompt],
  );
  useEffect(
    () => () => {
      if (downloadUrl) setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    },
    [downloadUrl],
  );
  return { ask, prompt, fileInput, downloadUrl };
}
