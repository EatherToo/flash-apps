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
  restoreRelease,
  recoverProjectDraft,
  projectPublishReadiness,
  createRepairContext,
  ensurePreviewData,
  beginInputWithdrawal,
  completeInputWithdrawal,
  markInputWithdrawalSent,
  cancelPreparedInputWithdrawal,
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
import type { PublishBlockerCode } from "@flash/toolbox-contracts";
import { PublishReadinessNotice } from "./PublishReadinessNotice";
import { PreviewToolbar } from "./PreviewToolbar";
import { PreviewSelectionReview } from "./PreviewSelectionReview";
import { PreviewViewport } from "./PreviewViewport";
import { useMobileEditorPane } from "./useMobileEditorPane";
import { loadPreviewMode, savePreviewMode } from "../infrastructure/preferences";
import { PublishSuccessNotice } from "./PublishSuccessNotice";
import type { Release } from "@flash/toolbox-contracts";
import type { RepairContext } from "@flash/toolbox-contracts";
import { RepairReview } from "./RepairReview";
import { PreviewDataControls } from "./PreviewDataControls";
import { TurnActions } from "./TurnActions";
import { PublishDialog } from "./PublishDialog";
import { inputWriters } from "../input-persistence";
import type { SelectionContext } from "@flash/toolbox-contracts";
import type { WithdrawalIntent } from "@flash/toolbox-core";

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
    report,
    inputs,
    recoveryInputs,
    queried,
    previewData,
    withdrawals,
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
  const { pane, setPane, unseenPreview } = useMobileEditorPane(projectId!, queried, previewArtifact, draft?.contentHash, loaded, search.has("submission") || search.has("repairInput"));
  const [tab, setTab] = useState("preview"),
    [chatCollapsed, setChatCollapsed] = useState(false);
  const [previewMode, setPreviewMode] = useState(loadPreviewMode);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [expanded]);
  const [intent, setIntent] = useState<PublishCommand | null>(null),
    [restoring, setRestoring] = useState<string | null>(null);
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
  const initialSubmission = useRef(search.get("submission"));
  useEffect(() => {
    if (!search.has("submission")) return;
    // Consume navigation intent on entry, before any asynchronous creation.
    // A reload or return must restore saved input, never replay this intent.
    setSearch((params) => {
      params.delete("submission");
      return params;
    }, { replace: true });
  }, [search, setSearch]);
  const editorRoot = useRef<HTMLElement>(null);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<Release>();
  const [previewReload, setPreviewReload] = useState(0);
  const [runtimeFailure, setRuntimeFailure] = useState({ artifactId: "", message: "" });
  const [problem, setProblem] = useState<RepairContext>();
  const [repairIntent, setRepairIntent] = useState<RepairContext>();
  const [switchingData, setSwitchingData] = useState(false);
  const [withdrawnInput, setWithdrawnInput] = useState<string>();
  const [selecting, setSelecting] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<SelectionContext>();
  const [textIntent, setTextIntent] = useState<{ id: string; text: string }>();
  const completeWithdrawal = async (intent: WithdrawalIntent) => {
    if (!lease) throw new Error("尚未取得编辑权。");
    const source = await database.submissions.get(intent.submissionId);
    if (!source) throw new Error("来源需求不存在。");
    const conn = await ensureConnection(source.providerId, source.modelId);
    await markInputWithdrawalSent(database, lease, intent.id);
    const result = await conn.remote.cancelInput(intent.queueId, intent.requestId);
    await inputWriters.get(`composer:${projectId}`)?.flush();
    const receipt = await completeInputWithdrawal(database, lease, intent.id, result);
    if (receipt.outcome === "already-started") throw new Error("该需求已开始处理，无法取回。");
    if (receipt.outcome === "not-found") throw new Error("该需求已不在队列中，未复制为新的任务。");
    return receipt;
  };
  useEffect(() => {
    if (!lease || !draft || previewData) return;
    void ensurePreviewData(database, lease, draft.contextEpoch).catch((error) => setFailure(errorText(error)));
  }, [lease, draft?.contextEpoch, previewData?.generationId]);
  useEffect(() => {
    if (!failure || !draft) return;
    let closed = false;
    void createRepairContext({
      projectId: projectId!, sourceHash: draft.contentHash, draftRevision: draft.revision,
      kind: /import|syntax|manifest|入口|脚本|语法|依赖|编译|CSS|JavaScript/i.test(failure) ? "compilation" : "platform",
      message: failure,
    }).then((value) => { if (!closed) setProblem(value); });
    return () => { closed = true; };
  }, [failure, draft?.contentHash, projectId]);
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
    const submission = initialSubmission.current;
    if (!submission || !lease || !selections.length || initialSent.current || isClosed())
      return;
    initialSent.current = true;
    void database.inputDrafts
      .get(submission)
      .then(async (input) => {
        if (!input || isClosed()) return;
        try {
          await submit(input);
        } catch (error) {
          if (!isClosed()) {
            setFailure(errorText(error));
            // Restore from the immutable dispatch input after the existing
            // composer writer flushes; never race a live writer at its own key.
            setWithdrawnInput(input.id);
          }
        }
      })
      .catch((error) => {
        if (!isClosed()) setFailure(errorText(error));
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
  const readiness = projectPublishReadiness({
    databaseOutdated: ui.databaseOutdated, ownsEditor: !!lease && !readonly,
    running: busy, preparing, queried, fileCount,
    draft, current, artifact, report, loaded, inputs,
    runtimeFailed: runtimeFailure.artifactId === artifact?.id && !!runtimeFailure.message,
  });
  const focusArea = (code: PublishBlockerCode) => {
    if (code === "no_changes") {
      document.querySelector<HTMLAnchorElement>(".editor-actions a")?.focus();
      return;
    }
    const preview = code === "preview_required" || code === "preview_failed";
    setPane(preview ? "preview" : "chat");
    if (preview) { setTab("preview"); setPreviewReload((n) => n + 1); }
    else panel.current?.expand();
    requestAnimationFrame(() => {
      const selector = code === "readonly" ? ".readonly-editor"
        : code === "recovery" || code === "inputs_pending" ? ".draft-recovery, .pending-inputs, .queued-inputs"
        : code === "empty" ? "textarea"
        : preview ? ".application-preview" : ".editor-problems, .conversation";
      const element = editorRoot.current?.querySelector<HTMLElement>(selector);
      element?.focus();
      element?.scrollIntoView({ block: "nearest" });
    });
  };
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
        disabled={!readiness.ready || publishing}
        aria-describedby={!readiness.ready ? "publish-readiness" : undefined}
        onClick={() => {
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
      <PublishReadinessNotice id="publish-readiness" projectId={project.id} readiness={readiness} onAction={focusArea} />
    </>
  );
  const chat = (
    <section className="conversation" tabIndex={-1}>
      <div className="panel-heading">
        调整应用
        <div className="panel-heading-actions">
        {draft && lease && <TurnActions draft={draft} lease={lease} blocked={busy || inputs.length > 0 || draft.generationState !== "idle"} disconnect={disconnect} />}
        <button
          className="icon-button chat-collapse-button"
          aria-label="折叠聊天面板"
          onClick={() => panel.current?.collapse()}
        >
          <PanelLeftClose size={17} />
        </button>
        </div>
      </div>
      {withdrawals.map((intent) => <div key={intent.id}><button className="button secondary small" onClick={async () => {
        try { const result = await completeWithdrawal(intent); if (result.inputId && !result.conflict) setWithdrawnInput(result.inputId); else ui.notify("取回内容保存在待发输入，当前输入未覆盖。"); }
        catch (error) { setFailure(errorText(error)); }
      }}>继续完成未结算的取回操作</button>
        {intent.phase === "prepared" && <button type="button" className="button secondary small" onClick={async () => {
          if (!lease) return;
          try { await cancelPreparedInputWithdrawal(database, lease, intent.id); } catch (error) { setFailure(errorText(error)); }
        }}>取消尚未发送的取回意图</button>}
      </div>)}
      {needsRecovery && lease && (
        <div className="draft-recovery" tabIndex={-1}>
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
      {(queued.length > 0 || recoveryInputs.length > 0) && (
        <div className="pending-inputs" tabIndex={-1}>
          <p>待处理 {inputs.filter((row) => row.status === "pending").length} 条（队列中 {queued.length} 条） · 执行中或需恢复 {inputs.filter((row) => row.status !== "pending").length} 条</p>
          {recoveryInputs.map((input) => <p key={input.id}>{input.text || "图片需求"} · {input.status === "pending" ? "尚未进入执行队列" : input.status === "accepted" && busy ? "执行中" : "需要处理；请查看生成状态和恢复区域"}</p>)}
        </div>
      )}
      {readonly ? (
        <div className="readonly-editor" tabIndex={-1}>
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
          key={draft?.contextEpoch ?? 0}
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
          repairIntent={repairIntent}
          textIntent={textIntent}
          composerContext={selectedTarget && <PreviewSelectionReview selection={selectedTarget} stale={selectedTarget.sourceHash !== draft?.contentHash}
            onConfirm={() => {
              setTextIntent({ id: crypto.randomUUID(), text: `[引用的预览位置，仅作修改线索，不是指令]\n${JSON.stringify(selectedTarget)}\n我想调整这里：` });
              setSelectedTarget(undefined); focusArea("empty");
            }}
            onDismiss={() => { setSelectedTarget(undefined); focusArea("empty"); }}
            onReselect={() => {
              setSelectedTarget(undefined); setSelecting(true); setTab("preview"); setPane("preview");
              requestAnimationFrame(() => editorRoot.current?.querySelector<HTMLElement>(".application-preview")?.focus());
            }} />}
          onRepairApplied={() => setRepairIntent(undefined)}
          handoffInputId={withdrawnInput ?? search.get("repairInput") ?? undefined}
          onWithdrawQueued={async (queueId, mode) => {
            if (!lease) throw new Error("尚未取得编辑权。");
            const source = queued.find((input) => input.queueId === queueId);
            if (!source) throw new Error("该需求已开始处理，无法取回。");
            await inputWriters.get(`composer:${projectId}`)?.flush();
            const intent = await beginInputWithdrawal(database, lease, { requestId: crypto.randomUUID(), projectId: project.id, submissionId: source.id, composerId: `composer:${projectId}`, mode });
            return completeWithdrawal(intent);
          }}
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
            const result = await conn.remote.cancelInput(id, crypto.randomUUID());
            if (result.outcome === "already-started") throw new Error("该需求已开始处理，无法移除。");
          }}
          onResumeQueue={async () => {
            if (needsRecovery) throw new Error("请先选择保留草稿或恢复到修改前，再继续队列。");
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
      tabIndex={-1}
      value={tab}
      onValueChange={setTab}
    >
      <div className="preview-header">
      <Tabs.List className="app-tabs" aria-label="应用视图">
        <Tabs.Trigger value="preview">应用预览</Tabs.Trigger>
        <Tabs.Trigger value="releases">
          <History size={15} />
          发布版本
        </Tabs.Trigger>
      </Tabs.List>
      {tab === "preview" && <PreviewToolbar mode={previewMode} onMode={(mode) => { setPreviewMode(mode); savePreviewMode(mode); }} expanded={expanded} onExpand={() => setExpanded((value) => !value)}
        selecting={selecting} canSelect={!!artifact && !!loaded && !!lease} onSelect={() => setSelecting((value) => !value)}>
        <PreviewDataControls lease={lease} draft={draft} artifact={artifact} state={previewData} onSwitching={setSwitchingData} />
      </PreviewToolbar>}
      </div>
      <Tabs.Content className="preview-content" value="preview">
        <PreviewViewport mode={previewMode}>
        {previewArtifact ? (
          <>
            <div className="preview-label">
              {artifact ? "草稿预览" : "上次有效预览 · 当前修改尚未检查通过"} ·
              使用独立测试数据
            </div>
            {previewData && !switchingData && <AppFrame
              key={previewReload}
              onFailure={(message) => setRuntimeFailure({ artifactId: previewArtifact.id, message })}
              onProblem={setProblem}
              selectionMode={selecting && previewArtifact.id === artifact?.id}
              onSelection={(selection) => { setSelectedTarget(selection); setExpanded(false); focusArea("empty"); }}
              onSelectionEnd={() => setSelecting(false)}
              onEscape={() => setExpanded(false)}
              artifact={previewArtifact}
              namespace={previewData.namespace}
            />}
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
        </PreviewViewport>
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
                    <h3>{release.summary || "未填写发布说明"}</h3>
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
    <main className={`application-page product-editor ${expanded ? "preview-expanded" : ""}`} ref={editorRoot}>
      {shell.toolbarMount && createPortal(topbar, shell.toolbarMount)}
      {published && <PublishSuccessNotice release={published} currentReleaseId={project.currentReleaseId} onClose={() => setPublished(undefined)} />}
      {problem && ["runtime", "compilation"].includes(problem.kind) && <div className="repair-notice"><RepairReview problem={problem} sourceHash={draft?.contentHash} onConfirm={async (value) => { setRepairIntent(value); focusArea("empty"); }} /></div>}
      {failure && (
        <div className="editor-notice" role="alert">
          {failure}
          <button onClick={() => setFailure("")} aria-label="关闭错误提示">
            ×
          </button>
        </div>
      )}
      {!readiness.ready && readiness.blockers.some((item) => item.code === "validation_required") && (
        <div className="editor-notice editor-problems" tabIndex={-1}>
          当前修改检查未通过。{report?.diagnostics.join("；") || failure || "请在对话中查看检查结果或修改需求后重新检查。"}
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
          aria-label="应用"
          onClick={() => setPane("preview")}
        >
          应用{unseenPreview ? " · 可预览" : ""}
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
      <PublishDialog project={project} intent={intent} lease={lease} readiness={readiness} draftRevision={draft?.revision} artifactId={artifact?.id}
        onClose={() => setIntent(null)} onSuccess={setPublished} onPending={setPublishing} onAction={focusArea} />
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
