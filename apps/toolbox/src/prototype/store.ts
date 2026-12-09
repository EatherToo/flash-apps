/** Prototype state; production state belongs to product/ and IndexedDB. */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { initialTools, projectConversations, versions } from "./data";
import type { ChatMessage, ToolItem, ImageAttachment } from "./data";

interface UIState {
  model: string;
  setModel(model: string): void;
  page: "wall" | "create";
  tools: ToolItem[];
  selectedTool: ToolItem | null;
  draft: string;
  chatDraft: string;
  messages: ChatMessage[];
  creationImages: ImageAttachment[];
  chatImages: ImageAttachment[];
  setCreationImages(images: ImageAttachment[]): void;
  setChatImages(images: ImageAttachment[]): void;
  runState: "ready" | "complete";
  toast: string | null;
  releases: Record<string, typeof versions>;
  dirty: boolean;
  publish(summary: string): void;
  restoreDraft(version: string): void;
  navigate(page: UIState["page"]): void;
  openTool(tool: ToolItem): void;
  setDraft(value: string): void;
  setChatDraft(value: string): void;
  createPreview(): void;
  sendChat(): void;
  runPreview(): void;
  resetPreview(): void;
  showToast(text: string): void;
  dismissToast(): void;
}
let sequence = 0;
export const useUI = create<UIState>()(
  persist(
    (set, get) => ({
      model: "gpt-6.1-sol",
      setModel: (model) => set({ model }),
      page: "wall",
      tools: initialTools.filter((tool) => tool.kind === "app"),
      selectedTool: null,
      draft: "",
      chatDraft: "",
      messages: [],
      creationImages: [],
      chatImages: [],
      setCreationImages: (creationImages) => set({ creationImages }),
      setChatImages: (chatImages) => set({ chatImages }),
      runState: "ready",
      toast: null,
      releases: Object.fromEntries(
        initialTools.map((tool) => [tool.id, versions]),
      ),
      dirty: false,
      navigate: (page) => set({ page, selectedTool: null, toast: null }),
      setDraft: (draft) => set({ draft }),
      setChatDraft: (chatDraft) => set({ chatDraft }),
      openTool: (tool) =>
        set({
          selectedTool: tool,
          dirty: false,
          runState: "ready",
          chatDraft: "",
          chatImages: [],
          toast: null,
          messages: projectConversations[tool.id] ?? [
            { id: "request", role: "user", text: `做一个${tool.name}。` },
            {
              id: "response",
              role: "assistant",
              text: "这是应用的界面预览。你可以继续描述想调整的地方。",
            },
          ],
        }),
      createPreview: () => {
        const text = get().draft.trim();
        const images = get().creationImages;
        if (!text && !images.length) return;
        set({
          selectedTool: {
            id: `draft-${Date.now()}`,
            name: "未命名应用",
            description: text || "根据参考图片创建应用。",
            kind: "app",
            preview: "new",
            color: "blue",
            category: "我的应用",
            favorite: false,
            updated: "刚刚",
            date: 7,
          },
          draft: "",
          creationImages: [],
          chatImages: [],
          dirty: true,
          chatDraft: "",
          runState: "ready",
          messages: [
            { id: `u-${++sequence}`, role: "user", text, images },
            {
              id: `a-${++sequence}`,
              role: "assistant",
              text: "已为你准备一个初始布局。你可以继续描述需要的功能和想调整的地方。",
            },
          ],
        });
      },
      sendChat: () => {
        const text = get().chatDraft.trim();
        const images = get().chatImages;
        if (!text && !images.length) return;
        set((state) => ({
          chatDraft: "",
          chatImages: [],
          dirty: true,
          messages: [
            ...state.messages,
            { id: `u-${++sequence}`, role: "user", text, images },
            {
              id: `a-${++sequence}`,
              role: "assistant",
              text: "已记录到当前草稿。发布后才会生成新的版本；当前仅演示界面，应用内容暂未改变。",
            },
          ],
        }));
      },
      publish: (summary) => {
        const tool = get().selectedTool;
        if (!tool || !get().dirty) return;
        const previous = get().releases[tool.id] ?? [];
        const release = {
          id: `v${previous.length + 1}`,
          title: summary.trim() || (previous.length ? "更新应用" : "首次发布"),
          description: "已发布的应用版本",
          time: new Date().toLocaleString("zh-CN", {
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
        };
        set((state) => ({
          dirty: false,
          releases: { ...state.releases, [tool.id]: [release, ...previous] },
          tools: state.tools.some((item) => item.id === tool.id)
            ? state.tools
            : [{ ...tool, updated: "刚刚" }, ...state.tools],
          toast: `已发布 ${release.id.toUpperCase()}（本地演示）`,
        }));
      },
      restoreDraft: (version) =>
        set({
          dirty: true,
          toast: `已将 ${version.toUpperCase()} 载入草稿，发布后才会更新线上版本。`,
        }),
      runPreview: () => set({ runState: "complete" }),
      resetPreview: () => set({ runState: "ready" }),
      showToast: (toast) => set({ toast }),
      dismissToast: () => set({ toast: null }),
    }),
    {
      name: "flash-prototype-releases",
      partialize: (state) => ({ tools: state.tools, releases: state.releases }),
    },
  ),
);
