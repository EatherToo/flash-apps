import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  ComposerPrimitive,
  ThreadPrimitive,
  AttachmentPrimitive,
  useAuiState,
  MessageNotSentError,
} from "@assistant-ui/react";
import type {
  AppendMessage,
  AssistantRuntime,
  ExternalThreadQueueAdapter,
} from "@assistant-ui/react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUp, Plus, Square, X } from "lucide-react";
import type { Message } from "@flash/agent-loop";
import type { InputDraft } from "@flash/toolbox-contracts";
import { database, credentials } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import type { Selection } from "../infrastructure/worker-contracts";
import { useProductUI } from "../ui-state";
import {
  prepareInputSubmission,
  acknowledgeInputSubmission,
} from "@flash/toolbox-core";
import { useLiveQuery } from "dexie-react-hooks";
import { useComposerPersistence } from "./useComposerPersistence";
import { useComposerAttachments } from "./useComposerAttachments";
import { ToolSteps } from "../ToolSteps";
import type { ToolActivity } from "@flash/toolbox-core";
import type { ExecutionEntry, StreamingTool } from "@flash/toolbox-core";
import { messagesForUI } from "./message-adapter";
import { ModelMenu } from "./ModelMenu";
import { ExecutionProjectContext, ImageContext } from "./contexts";
import { UserMessage, AssistantMessage } from "./MessageComponents";
function AttachmentPreview() {
  const id = useAuiState((s) => s.attachment.id),
    name = useAuiState((s) => s.attachment.name),
    urls = useContext(ImageContext);
  return (
    <AttachmentPrimitive.Root className="attachment-preview" title={name}>
      {urls.get(id) ? (
        <Dialog.Root>
          <Dialog.Trigger asChild>
            <button
              type="button"
              className="attachment-open"
              aria-label={`查看参考图片 ${name}`}
            >
              <img src={urls.get(id)} alt={`待发送：${name}`} />
            </button>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-overlay" />
            <Dialog.Content className="attachment-inspect">
              <div>
                <Dialog.Title>{name}</Dialog.Title>
                <Dialog.Close className="icon-button" aria-label="关闭图片预览">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <Dialog.Description>
                原图仅保存在本机，模型收到的是发送图。
              </Dialog.Description>
              <img
                src={urls.get(`${id}:original`) ?? urls.get(id)}
                alt={`原图：${name}`}
              />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : (
        <span>准备中</span>
      )}
      <AttachmentPrimitive.Remove aria-label={`移除图片 ${name}`}>
        <X size={12} />
      </AttachmentPrimitive.Remove>
    </AttachmentPrimitive.Root>
  );
}
export function ReadOnlyConversation({
  messages,
  toolSteps = [],
  timeline,
  projectId,
}: {
  messages: Message[];
  toolSteps?: ToolActivity[];
  timeline?: ExecutionEntry[];
  projectId?: string;
}) {
  const runtime = useExternalStoreRuntime({
    messages: messagesForUI(messages, "", false, timeline),
    convertMessage: (message) => message,
    isDisabled: true,
    onNew: async () => {},
  });
  return (
    <ExecutionProjectContext.Provider value={projectId}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="conversation-thread">
          <ThreadPrimitive.Viewport className="conversation-log">
            <ThreadPrimitive.Messages
              components={{ UserMessage, AssistantMessage }}
            />
            {!timeline && <ToolSteps steps={toolSteps} />}
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ExecutionProjectContext.Provider>
  );
}
export interface ChatProps {
  projectId?: string;
  inputKey: string;
  creation?: boolean;
  messages: Message[];
  timeline?: ExecutionEntry[];
  reasoningDelta?: string;
  streamingTools?: StreamingTool[];
  toolSteps?: ToolActivity[];
  delta?: string;
  running: boolean;
  readonly?: boolean;
  selections: Selection[];
  selection: Selection | undefined;
  onSubmit(input: InputDraft): Promise<void>;
  onCancel?(): Promise<void>;
  queued?: Array<{ id: string; text: string }>;
  onRemoveQueued?(id: string): Promise<void>;
  onResumeQueue?(): Promise<void>;
}
export function Chat(props: ChatProps) {
  const ui = useProductUI();
  const latest = useRef(props);
  latest.current = props;
  const [failure, setFailure] = useState("");
  const [inputReady, setInputReady] = useState(false);
  const inputRestoring = useRef(true);
  const runtimeRef = useRef<AssistantRuntime | null>(null);
  const {
    refs,
    restoredAttachments,
    adapter,
    imageContext,
    resizeQuestions,
    dispose,
  } = useComposerAttachments(latest, inputRestoring, setFailure);
  const [restoreInput, setRestoreInput] = useState("");
  const savedInputs =
    useLiveQuery(async () => {
      const inputs = await database.inputDrafts
        .filter(
          (input) =>
            input.id !== props.inputKey &&
            input.projectId === props.projectId &&
            !input.providerId &&
            !input.modelId,
        )
        .toArray();
      const submissions = new Set(
        (await database.submissions.toArray()).map((item) => item.id),
      );
      return inputs.filter(
        (input) =>
          !submissions.has(input.id) &&
          (input.text || input.attachments.length),
      );
    }, [props.inputKey, props.projectId]) ?? [];
  const onNew = useCallback(async (message: AppendMessage) => {
    setFailure("");
    let dispatched = false;
    let inputId = "";
    try {
      const current = latest.current,
        selection = current.selection;
      if (inputRestoring.current || current.readonly)
        throw new Error("输入正在恢复或当前页面只读，请稍候。");
      if (!navigator.onLine)
        throw new Error("当前离线，请联网后重新发送；输入已保留。");
      if (!selection) throw new Error("请先连接模型服务。");
      credentials.get(selection.provider.id, selection.provider.baseUrl);
      const attachments = (message.attachments ?? []).map((attachment) => {
        const ref = refs.current.get(attachment.id);
        if (!ref) throw new Error("图片尚未就绪。");
        return ref;
      });
      if (attachments.length && !selection.model.images)
        throw new Error("当前模型未配置图片能力，请切换模型或移除图片。");
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      const input = await prepareInputSubmission(database, current.inputKey, {
        ...(current.projectId ? { projectId: current.projectId } : {}),
        text,
        attachments,
        providerId: selection.provider.id,
        modelId: selection.model.id,
      });
      inputId = input.id;
      dispatched = true;
      await current.onSubmit(input);
      await acknowledgeInputSubmission(database, current.inputKey, input.id);
    } catch (error) {
      setFailure(errorText(error));
      if (!dispatched) throw new MessageNotSentError(errorText(error));
      const submission = await database.submissions.get(inputId);
      if (!submission?.runId && !submission?.queueId)
        throw new MessageNotSentError(errorText(error));
      throw error;
    }
  }, []);
  const messages = useMemo(
    () =>
      messagesForUI(
        props.messages,
        props.delta ?? "",
        props.running,
        props.timeline,
        props.reasoningDelta,
        props.streamingTools,
      ),
    [
      props.messages,
      props.delta,
      props.running,
      props.timeline,
      props.reasoningDelta,
      props.streamingTools,
    ],
  );
  const dispatchQueue = (message: AppendMessage) => {
    void onNew(message)
      .catch(async (error) => {
        if (!(error instanceof MessageNotSentError)) return;
        const composer = runtimeRef.current?.thread.composer;
        if (!composer) return;
        const current = composer.getState();
        if (current.text || current.attachments.length) return;
        composer.setText(
          message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n"),
        );
        for (const attachment of message.attachments ?? [])
          await composer.addAttachment({
            id: attachment.id,
            type: attachment.type,
            name: attachment.name,
            content: attachment.content,
            ...(attachment.contentType
              ? { contentType: attachment.contentType }
              : {}),
          });
      })
      .catch((error) => setFailure(errorText(error)));
  };
  const queue: ExternalThreadQueueAdapter | undefined = props.onRemoveQueued
    ? {
        items: (props.queued ?? []).map((item) => ({
          id: item.id,
          prompt: item.text,
          parts: [{ type: "text", text: item.text }],
        })),
        steerItems: [],
        enqueue: dispatchQueue,
        steer: dispatchQueue,
        move: () => setFailure("当前按提交顺序处理需求，不支持插队。"),
        edit: () => setFailure("请移除待处理需求后重新提交。"),
        remove: (id) => {
          void latest.current
            .onRemoveQueued?.(id)
            .catch((error) => setFailure(errorText(error)));
        },
      }
    : undefined;
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage: (message) => message,
    isRunning: props.running,
    // Programmatic attachment hydration must remain available while the
    // native fieldset prevents user edits; disabled runtimes drop addAttachment.
    isDisabled: ui.databaseOutdated,
    isSendDisabled: !props.selection || !inputReady || !!props.readonly,
    onNew,
    onCancel: async () => {
      await latest.current.onCancel?.();
    },
    ...(queue ? { queue } : {}),
    adapters: { attachments: adapter },
  });
  runtimeRef.current = runtime;
  useComposerPersistence({
    inputKey: props.inputKey,
    runtime,
    restoreInput,
    latest,
    attachments: refs,
    restoredAttachments,
    inputRestoring,
    setInputReady,
    setFailure,
  });
  useEffect(() => dispose, []);
  return (
    <ExecutionProjectContext.Provider value={props.projectId}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ImageContext.Provider value={imageContext}>
          <ThreadPrimitive.Root
            className={
              props.creation ? "creation-thread" : "conversation-thread"
            }
          >
            {!props.creation && (
              <ThreadPrimitive.Viewport className="conversation-log">
                <ThreadPrimitive.Messages
                  components={{ UserMessage, AssistantMessage }}
                />
                {!props.timeline && <ToolSteps steps={props.toolSteps ?? []} />}
                {props.running && (
                  <div className="response-status">
                    {props.reasoningDelta
                      ? "正在接收思考摘要…"
                      : props.delta
                        ? "正在回复…"
                        : "模型正在处理请求…"}
                  </div>
                )}
              </ThreadPrimitive.Viewport>
            )}
            {failure && (
              <p className="inline-error" role="alert">
                {failure}
              </p>
            )}
            {savedInputs.length > 0 && (
              <label className="saved-inputs">
                恢复待发输入
                <select
                  aria-label="恢复待发输入"
                  value={restoreInput}
                  onChange={(event) => setRestoreInput(event.target.value)}
                >
                  <option value="">选择备份中的输入（替换当前输入）</option>
                  {savedInputs.map((input) => (
                    <option key={input.id} value={input.id}>
                      {input.text.slice(0, 60) ||
                        `${input.attachments.length} 张图片`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!!props.queued?.length && (
              <div className="pending-inputs">
                <strong>{props.queued.length} 条待处理需求</strong>
                {props.queued.map((item) => (
                  <div key={item.id}>
                    <span>{item.text || "图片需求"}</span>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="移除待处理需求"
                      onClick={() => {
                        void props
                          .onRemoveQueued?.(item.id)
                          .catch((error) => setFailure(errorText(error)));
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
                {!props.running && (
                  <button
                    className="button secondary small"
                    onClick={() => {
                      void props
                        .onResumeQueue?.()
                        .catch((error) => setFailure(errorText(error)));
                    }}
                  >
                    继续处理队列
                  </button>
                )}
              </div>
            )}
            <ComposerPrimitive.Root
              className={props.creation ? "create-form" : "chat-form"}
            >
              <fieldset
                className="composer-controls"
                disabled={
                  !inputReady || !!props.readonly || ui.databaseOutdated
                }
              >
                <div className="image-input">
                  <div className="attachment-previews">
                    <ComposerPrimitive.Attachments
                      components={{ Attachment: AttachmentPreview }}
                    />
                  </div>
                  <ComposerPrimitive.Input
                    autoFocus
                    aria-label={
                      props.creation ? "创建应用的想法" : "修改应用的想法"
                    }
                    placeholder={
                      props.creation
                        ? "描述你想做的应用，也可以直接粘贴参考图片…"
                        : "和 Flash 一起工作"
                    }
                    minRows={props.creation ? 3 : 2}
                    maxRows={8}
                    addAttachmentOnPaste
                  />
                  <div className="composer-toolbar">
                    <div className="composer-leading">
                      <ComposerPrimitive.AddAttachment
                        className="attach-image-button"
                        aria-label="添加图片"
                        title="添加图片，也可直接粘贴"
                      >
                        <Plus size={20} />
                      </ComposerPrimitive.AddAttachment>
                    </div>
                    <div className="composer-trailing">
                      <ModelMenu
                        selections={props.selections}
                        selection={props.selection}
                        disabled={props.running || !!props.queued?.length}
                      />
                      {props.selection && (
                        <button
                          type="button"
                          className="composer-protocol"
                          title="当前模型服务的实际协议；点击打开设置切换"
                          aria-label="当前模型服务协议"
                          disabled={props.running}
                          onClick={() => ui.setSettingsOpen(true)}
                        >
                          {props.selection.provider.protocol ===
                          "openai-responses"
                            ? "Responses"
                            : props.selection.provider.protocol === "openai"
                              ? "Chat Completions"
                              : "Anthropic"}
                        </button>
                      )}
                      {props.running && (
                        <ComposerPrimitive.Cancel
                          className="stop-button"
                          aria-label="停止生成"
                        >
                          <Square size={13} fill="currentColor" />
                        </ComposerPrimitive.Cancel>
                      )}
                      <ComposerPrimitive.Send
                        className="send-button"
                        aria-label={
                          props.creation
                            ? "创建应用"
                            : props.running
                              ? "加入待处理队列"
                              : "发送修改想法"
                        }
                      >
                        <ArrowUp size={18} />
                      </ComposerPrimitive.Send>
                    </div>
                  </div>
                </div>
              </fieldset>
            </ComposerPrimitive.Root>
          </ThreadPrimitive.Root>
          <Dialog.Root
            open={resizeQuestions.length > 0}
            onOpenChange={(open) => {
              if (!open) resizeQuestions[0]?.reject();
            }}
          >
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content className="restore-dialog">
                <Dialog.Title>缩小图片后添加？</Dialog.Title>
                <Dialog.Description>
                  {resizeQuestions[0]?.name} 超过 4MiB。将最长边限制为 2048px
                  并重新编码为
                  WebP，可能损失部分画质；原图单独保存在本机，不会发送给模型。
                </Dialog.Description>
                <div>
                  <button
                    className="button secondary"
                    onClick={() => resizeQuestions[0]?.reject()}
                  >
                    取消
                  </button>
                  <button
                    className="button primary"
                    onClick={() => resizeQuestions[0]?.resolve()}
                  >
                    缩小并添加
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </ImageContext.Provider>
      </AssistantRuntimeProvider>
    </ExecutionProjectContext.Provider>
  );
}
