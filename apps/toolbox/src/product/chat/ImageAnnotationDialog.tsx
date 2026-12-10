import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
type Mark = { x: number; y: number; width: number; height: number; label: string };
export function ImageAnnotationDialog({ url, name, onSave }: { url: string; name: string; onSave(blob: Blob): Promise<void> }) {
  const [open, setOpen] = useState(false), [marks, setMarks] = useState<Mark[]>([]), [label, setLabel] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null), image = useRef<HTMLImageElement | undefined>(undefined), start = useRef<{ x: number; y: number } | null>(null);
  const draw = () => {
    const target = canvas.current, source = image.current;
    if (!target || !source) return;
    const context = target.getContext("2d")!;
    context.clearRect(0, 0, target.width, target.height); context.drawImage(source, 0, 0);
    context.lineWidth = Math.max(2, target.width / 300); context.strokeStyle = "#ed3030"; context.fillStyle = "#ed3030";
    context.font = `${Math.max(14, target.width / 40)}px system-ui`;
    marks.forEach((mark, index) => {
      context.strokeRect(mark.x, mark.y, mark.width, mark.height);
      context.fillText(`${index + 1}. ${mark.label}`, mark.x, Math.max(20, mark.y - 5), Math.max(100, target.width - mark.x));
    });
  };
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const source = new Image();
    source.onload = () => {
      if (cancelled || !canvas.current) return;
      image.current = source; canvas.current.width = source.naturalWidth; canvas.current.height = source.naturalHeight; draw();
    };
    source.src = url;
    return () => { cancelled = true; image.current = undefined; };
  }, [open, url]);
  useEffect(draw, [marks]);
  return <Dialog.Root open={open} onOpenChange={(value) => { if (!busy) { setOpen(value); setMarks([]); setError(""); } }}>
    <Dialog.Trigger asChild><button type="button" className="button secondary small" aria-label={`标注图片 ${name}`}>标注</button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="annotation-dialog">
      <Dialog.Title>标注截图</Dialog.Title><Dialog.Description>在图片上拖动绘制矩形，编号和说明会出现在发送图中。原图保留在本机；只有发送需求才交给模型。</Dialog.Description>
      <label>当前标记说明<input aria-label="标记说明" maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
      <div className="annotation-canvas-scroll"><canvas ref={canvas} aria-label="截图标注画布" tabIndex={0}
        onPointerDown={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          start.current = { x: (event.clientX - box.left) * event.currentTarget.width / box.width, y: (event.clientY - box.top) * event.currentTarget.height / box.height };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={(event) => {
          if (!start.current) return;
          const box = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - box.left) * event.currentTarget.width / box.width, y = (event.clientY - box.top) * event.currentTarget.height / box.height;
          const from = start.current; start.current = null;
          if (marks.length < 20 && Math.abs(x - from.x) >= 2 && Math.abs(y - from.y) >= 2)
            setMarks((items) => [...items, { x: Math.min(x, from.x), y: Math.min(y, from.y), width: Math.abs(x - from.x), height: Math.abs(y - from.y), label: label.slice(0, 100) }]);
        }} /></div>
      <button type="button" className="button secondary small" disabled={!marks.length} onClick={() => setMarks((items) => items.slice(0, -1))}>撤销标记</button>
      {error && <p role="alert">{error}</p>}
      <div><Dialog.Close className="button secondary" disabled={busy}>取消</Dialog.Close><button type="button" className="button primary" disabled={busy || !marks.length} onClick={async () => {
        setBusy(true); setError("");
        try {
          draw();
          const blob = await new Promise<Blob>((resolve, reject) => canvas.current!.toBlob((value) => value ? resolve(value) : reject(new Error("标注图片导出失败。")), "image/png"));
          await onSave(blob); setOpen(false); setMarks([]);
        } catch (error) { setError(error instanceof Error ? error.message : "标注失败。"); } finally { setBusy(false); }
      }}>使用标注图</button></div>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
