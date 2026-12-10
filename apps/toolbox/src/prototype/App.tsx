/** Development-only UX prototype; never the production application state. */
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import * as Select from "@radix-ui/react-select";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  ChevronDown,
  Grid2X2,
  History,
  Menu,
  Plus,
  Search,
  X,
  Zap,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  ExternalLink,
  Copy,
  MoreHorizontal,
} from "lucide-react";
import type { ImageAttachment } from "./data";
import { useUI } from "./store";
import { ToolPreview } from "./components/previews";
import { ToolGlyph } from "./components/ui";

export function App() {
  const state = useUI();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [standalone, setStandalone] = useState(
    () =>
      new URLSearchParams(location.search).has("app") &&
      new URLSearchParams(location.search).get("edit") !== "1",
  );
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("app");
    const tool = useUI.getState().tools.find((item) => item.id === id);
    if (tool) useUI.getState().openTool(tool);
  }, []);
  const navigate = (page: "wall" | "create") => {
    state.navigate(page);
    setMobileOpen(false);
    history.replaceState(null, "", "/?prototype=1");
  };
  const navigation = (
    <>
      <button
        className="brand"
        onClick={() => navigate("wall")}
        aria-label="Flash 首页"
      >
        <span>
          <Zap size={21} fill="currentColor" />
        </span>
        <span className="brand-name">Flash</span>
      </button>
      <nav aria-label="主导航">
        <button
          aria-label="我的应用"
          aria-current={
            state.page === "wall" && !state.selectedTool ? "page" : undefined
          }
          className={
            state.page === "wall" && !state.selectedTool ? "selected" : ""
          }
          onClick={() => navigate("wall")}
        >
          <Grid2X2 size={18} />
          <span className="nav-label">我的应用</span>
          <span className="nav-count">{state.tools.length}</span>
        </button>
        <button
          aria-label="新建应用"
          aria-current={
            state.page === "create" && !state.selectedTool ? "page" : undefined
          }
          className={
            state.page === "create" && !state.selectedTool ? "selected" : ""
          }
          onClick={() => navigate("create")}
        >
          <Plus size={19} />
          <span className="nav-label">新建应用</span>
        </button>
      </nav>
      <div className="sidebar-bottom">
        <span className="profile">E</span>
        <span className="profile-name">
          Eather<small>个人空间</small>
        </span>
      </div>
    </>
  );
  if (standalone) {
    const tool = state.selectedTool;
    return (
      <main className="standalone-app">
        {tool ? (
          <>
            <header className="standalone-toolbar">
              <ToolGlyph preview={tool.preview} color={tool.color} />
              <span>{tool.name}</span>
              <button
                className="button secondary"
                onClick={() => {
                  setStandalone(false);
                  history.replaceState(
                    null,
                    "",
                    `/?prototype=1&app=${encodeURIComponent(tool.id)}&edit=1`,
                  );
                }}
              >
                <Pencil size={15} />
                继续改进
              </button>
            </header>
            <div className="standalone-document">
              <ToolPreview tool={tool} />
            </div>
          </>
        ) : (
          <div className="empty-state">
            <p>未找到这个应用。</p>
            <a href="/">返回应用墙</a>
          </div>
        )}
      </main>
    );
  }
  return (
    <div className={`app-shell ${collapsed ? "sidebar-collapsed" : ""}`}>
      <aside className="sidebar">
        {navigation}
        <button
          className="sidebar-toggle icon-button"
          aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? (
            <PanelLeftOpen size={19} />
          ) : (
            <PanelLeftClose size={19} />
          )}
        </button>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="打开导航"
            onClick={() => setMobileOpen(true)}
          >
            <Menu size={20} />
          </button>
          {state.page === "wall" && !state.selectedTool ? (
            <span className="workspace-label">个人空间</span>
          ) : (
            <button onClick={() => navigate("wall")}>我的应用</button>
          )}
          {state.selectedTool ? (
            <>
              <ChevronRight size={14} />
              <span>{state.selectedTool.name}</span>
            </>
          ) : state.page === "create" ? (
            <>
              <ChevronRight size={14} />
              <span>新建应用</span>
            </>
          ) : null}
          {state.selectedTool ? (
            <div className="editor-actions">
              <span className="local-state">
                {state.dirty
                  ? "有未发布的草稿"
                  : `${state.releases[state.selectedTool.id]?.[0]?.id.toUpperCase() ?? ""} 已发布`}
              </span>
              {state.releases[state.selectedTool.id]?.length ? (
                <a
                  className="button secondary small"
                  href={`/?prototype=1&app=${encodeURIComponent(state.selectedTool.id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink size={14} />
                  打开应用
                </a>
              ) : null}
              <button
                className="button primary small"
                disabled={!state.dirty}
                onClick={() => setPublishOpen(true)}
              >
                发布应用
              </button>
            </div>
          ) : (
            <span className="prototype-label">UI 预览</span>
          )}
        </header>
        {state.selectedTool ? (
          <Application
            key={state.selectedTool.id}
            publishOpen={publishOpen}
            setPublishOpen={setPublishOpen}
          />
        ) : state.page === "create" ? (
          <CreatePage />
        ) : (
          <Wall />
        )}
      </div>
      <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="mobile-navigation">
            <Dialog.Title className="sr-only">应用导航</Dialog.Title>
            <Dialog.Description className="sr-only">
              查看应用或新建应用。
            </Dialog.Description>
            <Dialog.Close
              className="icon-button close-navigation"
              aria-label="关闭导航"
            >
              <X size={20} />
            </Dialog.Close>
            {navigation}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {state.toast && (
        <div className="toast" role="status">
          <Check size={16} />
          {state.toast}
          <button
            className="icon-button"
            aria-label="关闭提示"
            onClick={state.dismissToast}
          >
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

function Wall() {
  const state = useUI();
  const [query, setQuery] = useState("");
  const apps = state.tools.filter((tool) =>
    `${tool.name}${tool.description}`.includes(query),
  );
  return (
    <main className="wall-page">
      <div className="page-heading">
        <div>
          <h1>我的应用</h1>
          <p>{state.tools.length} 个应用</p>
        </div>
        <label className="search-field">
          <Search size={17} />
          <input
            aria-label="搜索应用"
            placeholder="搜索应用"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button aria-label="清空搜索" onClick={() => setQuery("")}>
              <X size={14} />
            </button>
          )}
        </label>
      </div>
      <div className="app-wall">
        {apps.map((tool) => (
          <a
            key={tool.id}
            className={`app-card app-${tool.preview}`}
            aria-label={`打开 ${tool.name}`}
            href={`/?prototype=1&app=${encodeURIComponent(tool.id)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ToolGlyph preview={tool.preview} color={tool.color} />
            <div className="card-info">
              <h2>{tool.name}</h2>
              <p>{tool.description}</p>
            </div>
            <div className="card-meta">
              <span>{tool.category}</span>
              <span>{tool.updated}</span>
            </div>
          </a>
        ))}
      </div>
      {!apps.length && <div className="empty-state">没有找到相关应用。</div>}
    </main>
  );
}

function CreatePage() {
  const state = useUI();
  return (
    <main className="create-page">
      <div className="create-heading">
        <h1>新建应用</h1>
        <p>说说你想解决的问题，或者描述一个简单的想法。</p>
      </div>
      <form
        className="create-form"
        onSubmit={(event) => {
          event.preventDefault();
          state.createPreview();
        }}
      >
        <label className="sr-only" htmlFor="app-idea">
          应用描述
        </label>
        <ImageInput
          images={state.creationImages}
          onChange={state.setCreationImages}
          toolLabel={
            <span
              className="composer-permission"
              title="参考图中的权限样式，仅作界面展示"
            >
              完全访问
            </span>
          }
          action={
            <div className="composer-trailing">
              <ModelSelector />
              <button
                className="send-button"
                type="submit"
                aria-label="创建应用"
                title="创建应用"
                disabled={!state.draft.trim() && !state.creationImages.length}
              >
                <ArrowUp size={18} />
              </button>
            </div>
          }
        >
          <textarea
            autoFocus
            id="app-idea"
            aria-label="创建应用的想法"
            placeholder="例如：做一个简单的记账应用，可以记录每天的开销，查看本月花了多少钱。"
            value={state.draft}
            onChange={(event) => state.setDraft(event.target.value)}
            rows={3}
          />
        </ImageInput>
      </form>
      <p className="create-composer-note">先从一个功能开始，之后随时调整。</p>
    </main>
  );
}

function Application({
  publishOpen,
  setPublishOpen,
}: {
  publishOpen: boolean;
  setPublishOpen(open: boolean): void;
}) {
  const state = useUI();
  const tool = state.selectedTool!;
  const [tab, setTab] = useState("preview");
  const [mobilePane, setMobilePane] = useState("preview");
  const [restore, setRestore] = useState<string | null>(null);
  const [summary, setSummary] = useState("");
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [chatWidth, setChatWidth] = useState(380);
  const [maxChatWidth, setMaxChatWidth] = useState(560);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const max = Math.max(220, Math.min(560, entry!.contentRect.width - 320));
      setMaxChatWidth(max);
      setChatWidth((width) => Math.max(220, Math.min(max, width)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const resizeChat = (width: number) =>
    setChatWidth(Math.round(Math.max(220, Math.min(maxChatWidth, width))));
  const versionList = state.releases[tool.id] ?? [];
  const publishedVersion = versionList[0]?.id;
  return (
    <main className="application-page">
      <div className="mobile-pane-switch">
        <button
          className={mobilePane === "chat" ? "selected" : ""}
          onClick={() => setMobilePane("chat")}
        >
          对话
        </button>
        <button
          className={mobilePane === "preview" ? "selected" : ""}
          onClick={() => setMobilePane("preview")}
        >
          应用
        </button>
      </div>
      <div
        ref={bodyRef}
        className={`application-body ${chatCollapsed ? "chat-collapsed" : ""}`}
        data-pane={mobilePane}
        style={{ "--chat-width": `${chatWidth}px` } as CSSProperties}
      >
        <section className="conversation" id="editor-conversation">
          <div className="panel-heading">
            调整应用
            <button
              className="icon-button chat-collapse-button"
              aria-label="折叠聊天面板"
              aria-expanded={!chatCollapsed}
              aria-controls="editor-conversation"
              onClick={() => setChatCollapsed(true)}
            >
              <PanelLeftClose size={17} />
            </button>
          </div>
          <div className="conversation-log">
            <div className="conversation-date">
              今天{" "}
              {new Date().toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </div>
            {state.messages.map((message) => (
              <div className={`message ${message.role}`} key={message.id}>
                {message.role === "assistant" && (
                  <div className="response-status">
                    已完成
                    <ChevronRight size={13} />
                  </div>
                )}
                {!!message.images?.length && (
                  <div className="message-images">
                    {message.images.map((image, index) => (
                      <div className="message-image" key={index}>
                        <img src={image.url} alt={image.name} />
                      </div>
                    ))}
                  </div>
                )}
                {message.text && <p>{message.text}</p>}
                {message.role === "assistant" && (
                  <div className="message-actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="复制回复"
                      title="复制回复"
                      onClick={() => {
                        void navigator.clipboard.writeText(message.text).then(
                          () => state.showToast("已复制回复"),
                          () => state.showToast("复制失败，请重试。"),
                        );
                      }}
                    >
                      <Copy size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="回复更多操作"
                      title="更多操作"
                      onClick={() =>
                        state.showToast("更多操作入口，仅作界面展示。")
                      }
                    >
                      <MoreHorizontal size={17} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          <form
            className="chat-form"
            onSubmit={(event) => {
              event.preventDefault();
              state.sendChat();
            }}
          >
            <ImageInput
              images={state.chatImages}
              onChange={state.setChatImages}
              action={
                <div className="composer-trailing">
                  <ModelSelector />
                  <button
                    type="submit"
                    className="send-button"
                    aria-label="发送修改想法"
                    disabled={
                      !state.chatDraft.trim() && !state.chatImages.length
                    }
                  >
                    <ArrowUp size={18} />
                  </button>
                </div>
              }
              toolLabel={
                <span
                  className="composer-permission"
                  title="参考图中的权限样式，仅作界面展示"
                >
                  完全访问
                </span>
              }
            >
              <textarea
                aria-label="修改应用的想法"
                placeholder="和 Flash 一起工作"
                value={state.chatDraft}
                onChange={(event) => state.setChatDraft(event.target.value)}
                rows={2}
              />
            </ImageInput>
          </form>
        </section>
        <div
          className="chat-resizer"
          role="separator"
          aria-label="调整聊天面板宽度"
          aria-orientation="vertical"
          aria-controls="editor-conversation"
          aria-valuemin={220}
          aria-valuemax={maxChatWidth}
          aria-valuenow={chatWidth}
          tabIndex={chatCollapsed ? -1 : 0}
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (
              event.currentTarget.hasPointerCapture(event.pointerId) &&
              bodyRef.current
            )
              resizeChat(
                event.clientX - bodyRef.current.getBoundingClientRect().left,
              );
          }}
          onPointerUp={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onKeyDown={(event) => {
            if (
              ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
            ) {
              event.preventDefault();
              resizeChat(
                event.key === "Home"
                  ? 220
                  : event.key === "End"
                    ? maxChatWidth
                    : chatWidth + (event.key === "ArrowLeft" ? -20 : 20),
              );
            }
          }}
        />
        {chatCollapsed && (
          <button
            className="icon-button chat-expand-button"
            aria-label="展开聊天面板"
            aria-expanded={false}
            aria-controls="editor-conversation"
            onClick={() => setChatCollapsed(false)}
          >
            <PanelLeftOpen size={17} />
          </button>
        )}
        <Tabs.Root
          className="application-preview"
          value={tab}
          onValueChange={setTab}
        >
          <Tabs.List className="app-tabs" aria-label="应用视图">
            <Tabs.Trigger value="preview">应用预览</Tabs.Trigger>
            <Tabs.Trigger value="versions">
              <History size={15} />
              发布版本
            </Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="preview" className="preview-content">
            <div className="preview-document">
              <ToolPreview key={tool.id} tool={tool} />
            </div>
          </Tabs.Content>
          <Tabs.Content value="versions" className="versions-content">
            <div className="versions-heading">
              <h2>发布版本</h2>
              <p>
                只有发布才会生成版本。对话修改保留在草稿中，不影响已发布应用。
              </p>
            </div>
            {!versionList.length && (
              <div className="empty-state">
                <h3>尚未发布</h3>
                <p>当前内容是草稿，首次发布后会生成 V1。</p>
              </div>
            )}
            <div className="version-list">
              {versionList.map((version) => (
                <article className="version-item" key={version.id}>
                  <div className="version-marker">
                    {version.id === publishedVersion ? (
                      <Check size={15} />
                    ) : (
                      <History size={15} />
                    )}
                  </div>
                  <div className="version-details">
                    <div>
                      <span className="version-number">
                        {version.id.toUpperCase()}
                      </span>
                      {version.id === publishedVersion && (
                        <span className="current-version">当前发布</span>
                      )}
                      <time>{version.time}</time>
                    </div>
                    <h3>{version.title}</h3>
                    <p>{version.description}</p>
                    {version.id !== publishedVersion && (
                      <button
                        className="restore-button"
                        onClick={() => setRestore(version.id)}
                      >
                        以此版本继续改进
                        <ArrowRight size={13} />
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </Tabs.Content>
        </Tabs.Root>
      </div>
      <Dialog.Root
        open={restore !== null}
        onOpenChange={(open) => !open && setRestore(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>将此版本载入草稿？</Dialog.Title>
            <Dialog.Description>
              将以「
              {versionList.find((version) => version.id === restore)?.title}
              」继续编辑。当前发布保持不变，重新发布才会生成新版本。
            </Dialog.Description>
            <div>
              <Dialog.Close className="button secondary">取消</Dialog.Close>
              <button
                className="button primary"
                onClick={() => {
                  state.restoreDraft(restore!);
                  setRestore(null);
                }}
              >
                载入草稿
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={publishOpen} onOpenChange={setPublishOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="restore-dialog">
            <Dialog.Title>发布 {`V${versionList.length + 1}`}</Dialog.Title>
            <Dialog.Description>
              将当前草稿发布为一个独立版本。聊天过程不会生成版本。此操作仅保存在本地原型中。
            </Dialog.Description>
            <label className="publish-summary">
              发布说明
              <input
                aria-label="发布说明"
                value={summary}
                placeholder={
                  versionList.length ? "这次更新了什么？" : "首次发布"
                }
                onChange={(event) => setSummary(event.target.value)}
              />
            </label>
            <div>
              <Dialog.Close className="button secondary">取消</Dialog.Close>
              <button
                className="button primary"
                onClick={() => {
                  state.publish(summary);
                  setSummary("");
                  setPublishOpen(false);
                }}
              >
                确认发布
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}

function ModelSelector() {
  const model = useUI((state) => state.model);
  const setModel = useUI((state) => state.setModel);
  return (
    <Select.Root value={model} onValueChange={setModel}>
      <Select.Trigger className="composer-model" aria-label="选择模型">
        <Select.Value />
        <Select.Icon>
          <ChevronDown size={12} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          className="model-menu"
          position="popper"
          side="top"
          align="end"
          sideOffset={10}
        >
          <Select.Viewport>
            <Select.Group>
              <Select.Label className="model-menu-label">
                选择模型<span>本地界面演示</span>
              </Select.Label>
              {[
                { value: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
                { value: "claude-sonnet-4.5", label: "Claude Sonnet 4.5" },
                { value: "gemini-3-pro", label: "Gemini 3 Pro" },
              ].map((item) => (
                <Select.Item
                  className="model-menu-item"
                  value={item.value}
                  key={item.value}
                >
                  <Select.ItemText>{item.label}</Select.ItemText>
                  <Select.ItemIndicator>
                    <Check size={14} />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Group>
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

function ImageInput({
  images,
  onChange,
  children,
  action,
  toolLabel,
}: {
  images: ImageAttachment[];
  onChange(images: ImageAttachment[]): void;
  children?: ReactNode;
  action?: ReactNode;
  toolLabel?: ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const latest = useRef({ images, onChange });
  latest.current = { images, onChange };
  async function addFiles(files: File[]) {
    if (!files.length) return;
    setLoading(true);
    try {
      const attachments = await Promise.all(
        files.map(
          (file) =>
            new Promise<ImageAttachment>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({
                  name: file.name || "粘贴的图片.png",
                  url: String(reader.result),
                });
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(file);
            }),
        ),
      );
      latest.current.onChange([...latest.current.images, ...attachments]);
    } catch {
      useUI.getState().showToast("图片读取失败，请重新选择或粘贴。");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    const form = rootRef.current?.closest("form");
    if (!form) return;
    const paste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      const files = Array.from(data?.items ?? [])
        .filter(
          (item) => item.kind === "file" && item.type.startsWith("image/"),
        )
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (!files.length) return;
      if (!data?.getData("text/plain")) event.preventDefault();
      void addFiles(files);
    };
    form.addEventListener("paste", paste);
    return () => form.removeEventListener("paste", paste);
  }, []);
  return (
    <div className="image-input" ref={rootRef}>
      {!!images.length && (
        <div className="attachment-previews">
          {images.map((image, index) => (
            <div className="attachment-preview" key={index} title={image.name}>
              <img src={image.url} alt={`待发送：${image.name}`} />
              <button
                type="button"
                aria-label={`移除图片 ${image.name}`}
                onClick={() => onChange(images.filter((_, i) => i !== index))}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {children}
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        accept="image/*"
        multiple
        aria-label="选择参考图片"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []).filter((file) =>
            file.type.startsWith("image/"),
          );
          event.target.value = "";
          void addFiles(files);
        }}
      />
      <div className="composer-toolbar">
        <div className="composer-leading">
          <button
            className="attach-image-button"
            type="button"
            aria-label={loading ? "读取图片中" : "添加图片"}
            title="添加图片，也可直接粘贴"
            aria-busy={loading}
            disabled={loading}
            onClick={() => inputRef.current?.click()}
          >
            <Plus size={20} />
          </button>
          {toolLabel}
        </div>
        {action}
      </div>
    </div>
  );
}
