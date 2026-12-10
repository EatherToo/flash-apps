import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Link,
  useOutletContext,
  useParams,
  useSearchParams,
  useBlocker,
} from "react-router";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import {
  ExternalLink,
  History,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import {
  publish,
  restoreRelease,
  saveInputDraft,
  recoverProjectDraft,
} from "@flash/toolbox-core";
import type { PublishCommand } from "@flash/toolbox-core";
import { database } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
import { useModelSelection } from "../models/useModelSelection";
import { useEditorData } from "./useEditorData";
import { useEditorSession } from "./useEditorSession";
import {
  loadEditorLayout,
  saveEditorLayout,
} from "../infrastructure/preferences";
import { Chat } from "../chat/Chat";
import { ConversationHistory } from "../ConversationHistory";
import { AppFrame } from "../runtime/AppFrame";
import type { ShellContext } from "../Shell";

export function Component() {
  const { projectId } = useParams();
  return <EditorContent key={projectId} />;
}
function EditorContent() {
  const { projectId } = useParams(),
    [search, setSearch] = useSearchParams(),
    shell = useOutletContext<ShellContext>(),
    ui = useProductUI();
  const {
    project,
    draft,
    releases,
    queued,
    artifact,
    previewArtifact,
    loaded,
    fileCount,
    current,
  } = useEditorData(projectId!);
  const { selections, selection } = useModelSelection();
  const [failure, setFailure] = useState("");
  const {
    lease,
    readonly,
    busy,
    setBusy,
    preparing,
    messages,
    setMessages,
    timeline,
    toolSteps,
    delta,
    reasoningDelta,
    streamingTools,
    ensureConnection,
    submit,
    disconnect,
    isClosed,
    cancel,
  } = useEditorSession({
    projectId: projectId!,
    draft,
    artifact,
    fileCount,
    selections,
    onError: setFailure,
  });
  const [pane, setPane] = useState("preview"),
    [tab, setTab] = useState("preview"),
    [chatCollapsed, setChatCollapsed] = useState(false);
  const [intent, setIntent] = useState<PublishCommand | null>(null),
    [summary, setSummary] = useState(""),
    [restoring, setRestoring] = useState<string | null>(null),
    [composerEpoch, setComposerEpoch] = useState(0);
  const [recoveryAction, setRecoveryAction] = useState<
    "keep" | "restore" | null
  >(null);
  const needsRecovery =
    draft?.generationState === "interrupted" ||
    draft?.generationState === "needs_recovery";
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      (busy || draft?.generationState === "running") &&
      currentLocation.pathname !== nextLocation.pathname,
  );
  const panel = usePanelRef();
  const [savedLayout] = useState(loadEditorLayout);
  const initialSent = useRef(false);
  useEffect(() => {
    if (!busy && draft?.generationState !== "running") return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    addEventListener("beforeunload", handler);
    return () => removeEventListener("beforeunload", handler);
  }, [busy, draft?.generationState]);
  useEffect(() => {
    const submission = search.get("submission");
    if (!submission || !lease || !selections.length || initialSent.current)
      return;
    initialSent.current = true;
    void database.inputDrafts
      .get(submission)
      .then(async (input) => {
        if (!input) return;
        try {
          await submit(input);
        } catch (error) {
          if (!isClosed()) {
            setFailure(errorText(error));
            await saveInputDraft(database, {
              ...input,
              id: `composer:${projectId}`,
            });
            setComposerEpoch((n) => n + 1);
          }
        }
      })
      .finally(() => {
        setSearch(
          (params) => {
            params.delete("submission");
            return params;
          },
          { replace: true },
        );
      });
  }, [lease, selections, search, submit, setSearch, projectId]);
  useEffect(() => {
    const from = search.get("fromRelease");
    if (from && lease) setRestoring(from);
  }, [lease, search]);
  if (project === undefined)
    return <p className="empty-state">正在读取应用…</p>;
  if (!project || project.deletedAt)
    return (
      <main className="empty-state">
        <h1>{project ? "应用已移到回收站" : "此浏览器中找不到该应用"}</h1>
        <Link to="/">返回应用墙</Link>
      </main>
    );
  const dirty = !current || current.contentHash !== draft?.contentHash;
  const canPublish =
    !ui.databaseOutdated &&
    !!lease &&
    !busy &&
    !queued.length &&
    !preparing &&
    dirty &&
    draft?.generationState === "idle" &&
    !!artifact &&
    !!loaded;
  const topbar = (
    <>
      <span className="local-state">
        {busy
          ? "正在生成…"
          : preparing
            ? "正在准备预览…"
            : dirty
              ? "有未发布的草稿"
              : current
                ? `V${current.number} 已发布`
                : "未发布"}
      </span>
      {current && (
        <Link
          className="button secondary small"
          target="_blank"
          rel="noopener noreferrer"
          to={`/apps/${project.id}`}
        >
          <ExternalLink size={14} />
          打开应用
        </Link>
      )}
      <button
        className="button primary small"
        disabled={!canPublish}
        onClick={() => {
          setSummary("");
          setIntent({
            operationId: crypto.randomUUID(),
            projectId: project.id,
            expectedDraftRevision: draft!.revision,
            expectedReleaseId: project.currentReleaseId ?? null,
            artifactId: artifact!.id,
            summary: "",
          });
        }}
      >
        发布应用
      </button>
    </>
  );
  const chat = (
    <section className="conversation">
      <div className="panel-heading">
        调整应用
        <button
          className="icon-button chat-collapse-button"
          aria-label="折叠聊天面板"
          onClick={() => panel.current?.collapse()}
        >
          <PanelLeftClose size={17} />
        </button>
      </div>
      {needsRecovery && lease && (
        <div className="draft-recovery">
          <strong>上次生成已中断</strong>
          <p>已提交的草稿和对话仍保留。先选择恢复方式，之后再继续生成。</p>
          <button
            className="button secondary small"
            onClick={() => setRecoveryAction("keep")}
          >
            保留当前草稿
          </button>
          <button
            className="button secondary small"
            disabled={!draft?.lastCheckpointId}
            onClick={() => setRecoveryAction("restore")}
          >
            恢复到修改前
          </button>
        </div>
      )}
      {readonly ? (
        <div className="readonly-editor">
          <strong>应用已在另一个标签页编辑</strong>
          <p>此页面保持只读，关闭原编辑页后可重新打开。</p>
          <button
            className="button secondary small"
            onClick={() => location.reload()}
          >
            重新尝试接管
          </button>
        </div>
      ) : (
        <Chat
          key={`${draft?.contextEpoch ?? 0}:${composerEpoch}`}
          projectId={project.id}
          inputKey={`composer:${project.id}`}
          messages={messages}
          timeline={timeline}
          reasoningDelta={reasoningDelta}
          streamingTools={streamingTools}
          toolSteps={toolSteps}
          delta={delta}
          running={busy || draft?.generationState === "running"}
          readonly={!lease || needsRecovery}
          selections={selections}
          selection={selection}
          onSubmit={submit}
          onCancel={async () => {
            await cancel();
          }}
          queued={queued.map((input) => ({
            id: input.queueId!,
            text: input.text,
          }))}
          onRemoveQueued={async (id) => {
            const input = queued.find((input) => input.queueId === id);
            if (!input) return;
            const conn = await ensureConnection(
              input.providerId,
              input.modelId,
            );
            await conn.remote.cancelInput(id);
          }}
          onResumeQueue={async () => {
            const input = queued[0];
            if (!input) return;
            const conn = await ensureConnection(
              input.providerId,
              input.modelId,
            );
            setBusy(true);
            try {
              await conn.remote.resumeQueue();
              await conn.remote.waitForIdle();
              setMessages((await conn.remote.getSnapshot()).messages);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </section>
  );
  const preview = (
    <Tabs.Root
      className="application-preview"
      value={tab}
      onValueChange={setTab}
    >
      <Tabs.List className="app-tabs" aria-label="应用视图">
        <Tabs.Trigger value="preview">应用预览</Tabs.Trigger>
        <Tabs.Trigger value="releases">
          <History size={15} />
          发布版本
        </Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content className="preview-content" value="preview">
        {previewArtifact ? (
          <>
            <div className="preview-label">
              {artifact ? "草稿预览" : "上次有效预览 · 当前修改尚未检查通过"} ·
              使用独立测试数据
            </div>
            <AppFrame
              artifact={previewArtifact}
              namespace={`preview:${project.id}:${draft?.contextEpoch ?? 0}`}
            />
          </>
        ) : (
          <div className="empty-state">
            <h2>
              {busy
                ? "正在创建应用…"
                : preparing
                  ? "正在准备预览…"
                  : "等待应用内容"}
            </h2>
            <p>{failure || "从左侧描述需求，应用生成后会在这里预览。"}</p>
          </div>
        )}
      </Tabs.Content>
      <Tabs.Content className="versions-content" value="releases">
        <div className="versions-heading">
          <h2>发布版本</h2>
          <ConversationHistory projectId={project.id} />
          <p>只有发布才产生版本，对话修改保存在当前草稿中。</p>
        </div>
        {!releases.length ? (
          <div className="empty-state">
            <h3>尚未发布</h3>
            <p>首次发布后才会生成 V1。</p>
          </div>
        ) : (
          <div className="version-list">
            {[...releases]
              .sort((a, b) => b.number - a.number)
              .map((release) => (
                <article className="version-item" key={release.id}>
                  <span className="version-marker">
                    <History size={15} />
                  </span>
                  <div className="version-details">
                    <div>
                      <span className="version-number">V{release.number}</span>
                      {release.id === project.currentReleaseId && (
                        <span className="current-version">当前发布</span>
                      )}
                      <time>
                        {new Date(release.createdAt).toLocaleString("zh-CN")}
                      </time>
                    </div>
                    <h3>{release.summary}</h3>
                    <Link
                      className="restore-button"
                      to={`/apps/${project.id}/releases/${release.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      查看历史发布
                    </Link>
                    {lease && (
                      <button
                        className="restore-button"
                        disabled={busy || preparing}
                        onClick={() => setRestoring(release.id)}
                      >
                        以此版本继续改进
                      </button>
                    )}
                  </div>
                </article>
              ))}
          </div>
        )}
      </Tabs.Content>
    </Tabs.Root>
  );
  return (
    <main className="application-page product-editor">
      {shell.toolbarMount && createPortal(topbar, shell.toolbarMount)}
      {failure && (
        <div className="editor-notice" role="alert">
          {failure}
          <button onClick={() => setFailure("")} aria-label="关闭错误提示">
            ×
          </button>
        </div>
      )}
      <div className="mobile-pane-switch">
        <button
          className={pane === "chat" ? "selected" : ""}
          onClick={() => setPane("chat")}
        >
          对话
        </button>
        <button
          className={pane === "preview" ? "selected" : ""}
          onClick={() => setPane("preview")}
        >
          应用
        </button>
      </div>
      <div
        className={`product-editor-body ${chatCollapsed ? "chat-collapsed" : ""}`}
        data-pane={pane}
      >
        <Group
          orientation="horizontal"
          id="editor-layout"
          defaultLayout={savedLayout}
          onLayoutChanged={(layout) => saveEditorLayout(layout)}
        >
          <Panel
            id="chat"
            panelRef={panel}
            defaultSize={380}
            minSize={220}
            maxSize={560}
            collapsible
            collapsedSize={0}
            onResize={(size) => setChatCollapsed(size.inPixels === 0)}
          >
            {chat}
          </Panel>
          <Separator
            className="product-chat-separator"
            aria-label="调整聊天面板宽度"
          />
          <Panel id="preview" minSize={260}>
            {preview}
          </Panel>
        </Group>
        {chatCollapsed && (
          <button
            className="icon-button chat-expand-button"
            aria-label="展开聊天面板"
            onClick={() => panel.current?.expand()}
          >
            <PanelLeftOpen size={17} />
          </button>
        )}
      </div>
      <Dialog.Root
        open={!!intent}
        onOpenChange={(open) => !open && setIntent(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>发布 V{project.nextReleaseNumber}</Dialog.Title>
            <Dialog.Description>
              确认已体验当前草稿并符合预期。发布保存在此浏览器，不会自动上传公网。
            </Dialog.Description>
            <label className="publish-summary">
              发布说明
              <input
                aria-label="发布说明"
                value={summary}
                maxLength={1000}
                onChange={(e) => setSummary(e.target.value)}
              />
            </label>
            <div>
              <Dialog.Close className="button secondary">取消</Dialog.Close>
              <button
                className="button primary"
                onClick={async () => {
                  if (!intent || !lease) return;
                  try {
                    await publish(database, lease, { ...intent, summary });
                    setIntent(null);
                    ui.notify("应用发布完成。");
                  } catch (error) {
                    setFailure(errorText(error));
                    setIntent(null);
                  }
                }}
              >
                确认发布
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root
        open={!!restoring}
        onOpenChange={(open) => !open && setRestoring(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>将此发布载入草稿？</Dialog.Title>
            <Dialog.Description>
              会先保留当前草稿的检查点。当前发布不变，重新发布才生成新版本。
            </Dialog.Description>
            <div>
              <Dialog.Close className="button secondary">取消</Dialog.Close>
              <button
                className="button primary"
                onClick={async () => {
                  if (!restoring || !lease) return;
                  try {
                    await disconnect();
                    await restoreRelease(database, lease, restoring);
                    setMessages([]);
                    setRestoring(null);
                    setSearch(
                      (params) => {
                        params.delete("fromRelease");
                        return params;
                      },
                      { replace: true },
                    );
                  } catch (error) {
                    setFailure(errorText(error));
                    setRestoring(null);
                  }
                }}
              >
                载入草稿
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root
        open={!!recoveryAction}
        onOpenChange={(open) => !open && setRecoveryAction(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>
              {recoveryAction === "restore"
                ? "恢复到运行前草稿？"
                : "保留当前草稿并继续？"}
            </Dialog.Title>
            <Dialog.Description>
              当前发布不变。会保存恢复检查点，结束旧生成上下文并取消尚未执行的旧需求；历史记录不会删除，也不会自动发起新的模型请求。
            </Dialog.Description>
            <div>
              <Dialog.Close className="button secondary">取消</Dialog.Close>
              <button
                className="button primary"
                onClick={async () => {
                  if (!lease || !recoveryAction) return;
                  try {
                    await disconnect();
                    await recoverProjectDraft(database, lease, recoveryAction);
                    setRecoveryAction(null);
                    setFailure("");
                  } catch (error) {
                    setFailure(errorText(error));
                    setRecoveryAction(null);
                  }
                }}
              >
                确认恢复
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root
        open={blocker.state === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.state === "blocked") blocker.reset();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>停止生成并离开？</Dialog.Title>
            <Dialog.Description>
              已保存的草稿会保留。停止不会撤销已经提交的文件修改。
            </Dialog.Description>
            <div>
              <button
                className="button secondary"
                onClick={() => {
                  if (blocker.state === "blocked") blocker.reset();
                }}
              >
                留在这里
              </button>
              <button
                className="button primary"
                onClick={() => {
                  if (blocker.state === "blocked") blocker.proceed();
                }}
              >
                停止并离开
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
