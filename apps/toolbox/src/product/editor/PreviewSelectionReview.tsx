import * as Tooltip from "@radix-ui/react-tooltip";
import { MousePointer2, Plus, RotateCcw, X } from "lucide-react";
import type { SelectionContext } from "@flash/toolbox-contracts";
import { PreviewActionTooltip } from "./PreviewActionTooltip";
const elementNames: Record<string, string> = {
  button: "按钮", a: "链接", input: "输入框", textarea: "文本框", select: "下拉选择",
  header: "页头", footer: "页脚", nav: "导航", main: "内容区", form: "表单",
  img: "图片", svg: "图标", table: "表格", ul: "列表", ol: "列表", li: "列表项",
  h1: "标题", h2: "标题", h3: "标题", h4: "标题", h5: "标题", h6: "标题",
  p: "段落", span: "文本", section: "区块", article: "内容块", div: "容器",
};

export function PreviewSelectionReview({ selection, stale, onConfirm, onDismiss, onReselect }: {
  selection: SelectionContext; stale: boolean;
  onConfirm(): void; onDismiss(): void; onReselect(): void;
}) {
  const name = selection.target.label || elementNames[selection.target.tag] || "页面元素";
  return <Tooltip.Provider delayDuration={300} disableHoverableContent>
    <div className="composer-preview-selection" role="group" aria-label="选中的预览元素" data-stale={stale}>
      <div className="preview-selection-target">
        <span className="preview-selection-icon"><MousePointer2 size={15} aria-hidden="true" /></span>
        <div className="preview-selection-info">
          <span className="preview-selection-name" title={name}>{name}</span>
          <span className="preview-selection-meta">预览元素 <code>{selection.target.tag}</code></span>
        </div>
        <div className="preview-selection-actions">
          {!stale && <PreviewActionTooltip label="重新选取元素"><button type="button" className="icon-button" aria-label="重新选取元素" onClick={onReselect}><RotateCcw size={13} /></button></PreviewActionTooltip>}
          <PreviewActionTooltip label="取消元素引用"><button type="button" className="icon-button" aria-label="取消元素引用" onClick={onDismiss}><X size={14} /></button></PreviewActionTooltip>
        </div>
      </div>
      <div className="preview-selection-footer">
        <p role="status">{stale ? "预览已更新，请重新选取。" : "仅作修改参考，不会自动发送。"}</p>
        <button type="button" className="preview-selection-confirm" aria-label={stale ? "重新选取元素" : "加入修改需求"} onClick={stale ? onReselect : onConfirm}>
          {stale ? <RotateCcw size={12} /> : <Plus size={12} />}{stale ? "重新选取" : "加入需求"}
        </button>
      </div>
    </div>
  </Tooltip.Provider>;
}
