import type { PreviewMode } from "../infrastructure/preferences";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import * as Select from "@radix-ui/react-select";
import * as Tooltip from "@radix-ui/react-tooltip";
import { PreviewActionTooltip } from "./PreviewActionTooltip";
import { Check, ChevronDown, Maximize, Minimize, Monitor, MousePointer2, Smartphone, Tablet } from "lucide-react";
const previewModes = [
  { value: "auto", label: "自适应", icon: Monitor },
  { value: "phone", label: "手机 390", icon: Smartphone },
  { value: "tablet", label: "平板 768", icon: Tablet },
  { value: "desktop", label: "桌面 1280", icon: Monitor },
] as const;
export function PreviewToolbar({ mode, onMode, expanded, onExpand, selecting, canSelect, onSelect, children }: {
  mode: PreviewMode; onMode(mode: PreviewMode): void; expanded: boolean; onExpand(): void;
  selecting: boolean; canSelect: boolean; onSelect(): void; children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null), previous = useRef(expanded);
  useEffect(() => { if (previous.current && !expanded) trigger.current?.focus(); previous.current = expanded; }, [expanded]);
  const ModeIcon = previewModes.find((item) => item.value === mode)!.icon;
  const selectionLabel = selecting ? "取消位置选取（Escape）" : "选择预览位置";
  const expandLabel = expanded ? "退出展开" : "展开预览";
  return <Tooltip.Provider delayDuration={300} disableHoverableContent><div className="preview-toolbar" role="group" aria-label="预览操作">
    <Select.Root value={mode} onValueChange={onMode}>
      <PreviewActionTooltip label="切换预览尺寸"><Select.Trigger className="preview-size-trigger" aria-label="预览尺寸">
        <ModeIcon size={15} /><span className="preview-size-label"><Select.Value /></span>
        <Select.Icon><ChevronDown size={12} /></Select.Icon>
      </Select.Trigger></PreviewActionTooltip>
      <Select.Portal><Select.Content className="select-content preview-size-menu" position="popper" align="end" sideOffset={6} collisionPadding={8}>
        <Select.Viewport>{previewModes.map(({ value, label, icon: Icon }) =>
          <Select.Item key={value} value={value} className="select-item">
            <Icon size={14} /><Select.ItemText>{label}</Select.ItemText><Select.ItemIndicator><Check size={14} /></Select.ItemIndicator>
          </Select.Item>)}</Select.Viewport>
      </Select.Content></Select.Portal>
    </Select.Root>
    <PreviewActionTooltip label={canSelect ? selectionLabel : "应用预览就绪后可选取位置"} disabled={!canSelect}>
      <button type="button" className="icon-button" aria-label={selectionLabel} aria-pressed={selecting} disabled={!canSelect} onClick={onSelect}><MousePointer2 size={16} /></button>
    </PreviewActionTooltip>
    {children}
    <PreviewActionTooltip label={expandLabel}><button ref={trigger} type="button" className="icon-button" aria-label={expandLabel} aria-pressed={expanded} onClick={onExpand}>{expanded ? <Minimize size={16} /> : <Maximize size={16} />}</button></PreviewActionTooltip>
  </div></Tooltip.Provider>;
}
