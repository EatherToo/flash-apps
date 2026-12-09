/** Prototype presentation primitives. */
import * as Select from "@radix-ui/react-select";
import {
  Braces,
  Check,
  ChevronDown,
  FilePenLine,
  FileSpreadsheet,
  Image,
  NotebookPen,
  Sparkles,
  Timer,
  Type, Palette, Ruler, QrCode, Wallet, ListChecks,
} from "lucide-react";
import type { PreviewKind } from "../data";

const icons = {
  csv: FileSpreadsheet,
  json: Braces,
  image: Image,
  report: NotebookPen,
  rename: FilePenLine,
  focus: Timer,
  new: Sparkles,
  text: Type, palette: Palette, unit: Ruler, qr: QrCode, expense: Wallet, tasks: ListChecks,
};
export function ToolGlyph({
  preview,
  color,
}: {
  preview: PreviewKind;
  color: string;
}) {
  const Icon = icons[preview];
  return (
    <span className={`tool-glyph ${color}`}>
      <Icon size={20} strokeWidth={1.8} />
    </span>
  );
}
export function SelectControl({
  label,
  items,
  value,
  onValueChange,
}: {
  label: string;
  items: Array<{ value: string; label: string }>;
  value: string;
  onValueChange(value: string): void;
}) {
  return (
    <Select.Root value={value} onValueChange={onValueChange}>
      <Select.Trigger className="select-trigger" aria-label={label}>
        <Select.Value />
        <Select.Icon>
          <ChevronDown size={14} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          className="select-content"
          position="popper"
          sideOffset={4}
        >
          <Select.Viewport>
            {items.map((item) => (
              <Select.Item
                className="select-item"
                value={item.value}
                key={item.value}
              >
                <Select.ItemText>{item.label}</Select.ItemText>
                <Select.ItemIndicator>
                  <Check size={14} />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
