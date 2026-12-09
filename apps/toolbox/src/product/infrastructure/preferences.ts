import type { Layout } from "react-resizable-panels";

export const preferences = {
  sidebarCollapsed: {
    read: () => localStorage.getItem("flash:sidebar-collapsed") === "true",
    write: (value: boolean) =>
      localStorage.setItem("flash:sidebar-collapsed", String(value)),
  },
  selectedModel: {
    read: () => localStorage.getItem("flash:last-model") ?? "",
    write: (value: string) => localStorage.setItem("flash:last-model", value),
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
