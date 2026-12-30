import { useCallback, useRef, useState } from "react";
import {
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import type { AppendMessage, AssistantRuntime, ThreadMessage } from "@assistant-ui/react";
import { ArrowUp, LoaderCircle, Plus, Square, X } from "lucide-react";
import { cloudApi, CloudApiError } from "../infrastructure/cloud-api";
import type { CloudAttachment } from "../infrastructure/cloud-api";
import { useCloudSession } from "./CloudSessionContext";
import { CloudModelMenu } from "./CloudUI";

export function CloudChat({
  projectId,
  sessionId,
  creation,
  running,
  onSubmit,
  onCancel,
  onError,
}: {
  projectId?: string;
  sessionId?: string;
  creation?: boolean;
  running: boolean;
  onSubmit: (input: { text: string; attachments: CloudAttachment[] }) => Promise<void>;
  onCancel?: () => Promise<void>;
  onError(message: string): void;
}) {
  const { selectedModel } = useCloudSession();
  const [images, setImages] = useState<Array<{ id: string; name: string; url: string; bytes: Uint8Array }>>([]);
  const [busy, setBusy] = useState(false);
  const runtimeRef = useRef<AssistantRuntime | null>(null);
  const selectedRef = useRef(selectedModel);
  selectedRef.current = selectedModel;

  const onNew = useCallback(async (message: AppendMessage) => {
    setBusy(true);
    try {
      const model = selectedRef.current;
      if (!model) throw new CloudApiError("UNKNOWN_MODEL", "UNKNOWN_MODEL", 400);
      const text = message.content
        .filter(part => part.type === "text")
        .map(part => part.text)
        .join("\n");
      if (!text.trim() && !images.length) return;
      if (images.length && !model.capabilities.images)
        throw new Error("当前模型不支持图片输入，请切换模型或移除图片。");
      const attachments: CloudAttachment[] = [];
      if (projectId && images.length) {
        for (const image of images) {
          const uploaded = await cloudApi.uploadBlob(projectId, image.bytes, "image/png");
          attachments.push({ blob: uploaded.blob.hash, contentType: uploaded.blob.contentType });
        }
      }
      await onSubmit({ text, attachments });
      setImages([]);
      runtimeRef.current?.thread.composer.setText("");
    } catch (error) {
      onError(error instanceof CloudApiError ? error.code : error instanceof Error ? error.message : "发送失败");
      throw error;
    } finally {
      setBusy(false);
    }
  }, [images, onSubmit, onError, projectId]);

  const runtime = useExternalStoreRuntime<ThreadMessage>({
    messages: [],
    isRunning: running,
    isDisabled: busy,
    isSendDisabled: !selectedModel || running || busy,
    onNew,
    onCancel: async () => { await onCancel?.(); },
  });
  runtimeRef.current = runtime;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root className={creation ? "creation-thread" : "conversation-thread"}>
        <ComposerPrimitive.Root className={creation ? "create-form" : "chat-form"}>
          <fieldset className="composer-controls">
            <div className="image-input">
              <div className="attachment-previews">
                {images.map(image => (
                  <div className="attachment-preview" key={image.id}>
                    <img src={image.url} alt={image.name} />
                    <button type="button" aria-label={`移除图片 ${image.name}`} onClick={() => setImages(current => current.filter(item => item.id !== image.id))}>
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
              <ComposerPrimitive.Input
                autoFocus
                disabled={running || busy}
                aria-label={creation ? "创建应用的想法" : "修改应用的想法"}
                placeholder={creation ? "描述你想做的应用，也可以直接粘贴参考图片…" : "和 Flash 一起工作"}
                minRows={creation ? 3 : 2}
                maxRows={8}
                addAttachmentOnPaste
              />
              <div className="composer-toolbar">
                <div className="composer-leading">
                  <label className="attach-image-button" aria-label="添加图片">
                    <Plus size={20} />
                    <input
                      type="file"
                      disabled={running || busy}
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={async event => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (!file) return;
                        const bytes = new Uint8Array(await file.arrayBuffer());
                        setImages(current => [...current, {
                          id: crypto.randomUUID(),
                          name: file.name,
                          url: URL.createObjectURL(file),
                          bytes,
                        }]);
                      }}
                    />
                  </label>
                </div>
                <div className="composer-trailing">
                  <CloudModelMenu disabled={running || busy} />
                  {running && (
                    <ComposerPrimitive.Cancel className="stop-button" aria-label="停止生成" aria-busy="true">
                      <LoaderCircle className="stop-progress execution-spin" size={24} aria-hidden="true" />
                      <Square size={10} fill="currentColor" aria-hidden="true" />
                    </ComposerPrimitive.Cancel>
                  )}
                  <AuiIf condition={state => !running || !!state.composer.text.trim() || images.length > 0}>
                    <ComposerPrimitive.Send className="send-button" aria-label={creation ? "创建应用" : "发送修改想法"}>
                      <ArrowUp size={18} />
                    </ComposerPrimitive.Send>
                  </AuiIf>
                </div>
              </div>
            </div>
          </fieldset>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
