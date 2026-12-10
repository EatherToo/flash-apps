import type { Layout } from "react-resizable-panels";
import type { LibraryView } from "@flash/toolbox-contracts";

export type PreviewMode = "auto" | "phone" | "tablet" | "desktop";
export function loadPreviewMode(): PreviewMode {
  try {
    const value = JSON.parse(localStorage.getItem("flash:preview-layout") ?? "null");
    if (value?.version === 1 && ["auto", "phone", "tablet", "desktop"].includes(value.mode)) return value.mode;
  } catch {}
  return "auto";
}
export function savePreviewMode(mode: PreviewMode) {
  try { localStorage.setItem("flash:preview-layout", JSON.stringify({ version: 1, mode })); } catch {}
}
export function loadLibraryView(): LibraryView {
  let sort: LibraryView["sort"] = "modified";
  try {
    const value = JSON.parse(localStorage.getItem("flash:library-sort") ?? "null");
    if (value?.version === 1 && ["modified", "used", "name"].includes(value.sort)) sort = value.sort;
  } catch {}
  try {
    const value = JSON.parse(sessionStorage.getItem("flash:library-view") ?? "null");
    if (value?.version === 1 && typeof value.query === "string" && ["all", "draft", "trash"].includes(value.filter) &&
      ["modified", "used", "name"].includes(value.sort)) return { query: value.query.slice(0, 500), filter: value.filter, sort: value.sort };
  } catch {}
  return { query: "", filter: "all", sort };
}
export function saveLibraryView(view: LibraryView) {
  try { sessionStorage.setItem("flash:library-view", JSON.stringify({ version: 1, ...view })); } catch {}
  try { localStorage.setItem("flash:library-sort", JSON.stringify({ version: 1, sort: view.sort })); } catch {}
}

export const preferences = {
  sidebarCollapsed: {
    read: () => localStorage.getItem("flash:sidebar-collapsed") === "true",
    write: (value: boolean) =>
      localStorage.setItem("flash:sidebar-collapsed", String(value)),
  },
  selectedModel: {
    read: (): { providerId: string; modelId: string } | null => {
      try {
        const value = JSON.parse(localStorage.getItem("flash:model-selection") ?? "null");
        if (value?.version === 1 && typeof value.providerId === "string" && typeof value.modelId === "string")
          return { providerId: value.providerId, modelId: value.modelId };
      } catch {}
      return null;
    },
    write: (value: { providerId: string; modelId: string } | null) => {
      try { localStorage.setItem("flash:model-selection", JSON.stringify(value ? { version: 1, ...value } : null)); } catch {}
    },
  },
};
export function loadEditorLayout(): Layout | undefined {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem("flash:editor-layout") ?? "null",
    );
    if (
      value &&
      typeof value === "object" &&
      "chat" in value &&
      "preview" in value &&
      typeof value.chat === "number" &&
      typeof value.preview === "number" &&
      value.chat >= 0 &&
      value.preview > 0 &&
      Math.abs(value.chat + value.preview - 100) < 1
    )
      return value as Layout;
  } catch {}
  return undefined;
}
export function saveEditorLayout(layout: Layout) {
  localStorage.setItem("flash:editor-layout", JSON.stringify(layout));
}
