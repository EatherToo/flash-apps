import type { PreviewMode } from "../infrastructure/preferences";
import { useEffect, useRef } from "react";
export function PreviewToolbar({ mode, onMode, expanded, onExpand }: {
  mode: PreviewMode; onMode(mode: PreviewMode): void; expanded: boolean; onExpand(): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null), previous = useRef(expanded);
  useEffect(() => { if (previous.current && !expanded) trigger.current?.focus(); previous.current = expanded; }, [expanded]);
  return <div className="preview-toolbar" aria-label="布局预览">
    <label>布局预览 <select aria-label="预览尺寸" value={mode} onChange={(event) => onMode(event.target.value as PreviewMode)}>
      <option value="auto">自适应</option><option value="phone">手机 390</option>
      <option value="tablet">平板 768</option><option value="desktop">桌面 1280</option>
    </select></label>
    <button ref={trigger} type="button" className="button secondary small" aria-pressed={expanded} onClick={onExpand}>{expanded ? "退出展开" : "展开预览"}</button>
  </div>;
}
