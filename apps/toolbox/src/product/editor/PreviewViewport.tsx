import type { ReactNode } from "react";
import type { PreviewMode } from "../infrastructure/preferences";
const widths = { auto: "100%", phone: "390px", tablet: "768px", desktop: "1280px" };
export function PreviewViewport({ mode, children }: { mode: PreviewMode; children: ReactNode }) {
  return <div className="preview-viewport"><div className="preview-target" style={{ width: widths[mode] }}>{children}</div></div>;
}
