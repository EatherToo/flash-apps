import * as Select from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import type { Selection } from "../infrastructure/worker-contracts";
import { useProductUI } from "../ui-state";

export function ModelMenu({
  selections,
  selection,
  disabled = false,
}: {
  selections: Selection[];
  selection: Selection | undefined;
  disabled?: boolean;
}) {
  const ui = useProductUI();
  if (!selection)
    return (
      <button
        type="button"
        className="composer-model"
        onClick={() => ui.setSettingsOpen(true)}
      >
        连接模型服务
        <ChevronDown size={12} />
      </button>
    );
  return (
    <Select.Root
      value={`${selection.provider.id}:${selection.model.id}`}
      disabled={disabled}
      onValueChange={(value) => {
        if (value === "__configure") ui.setSettingsOpen(true);
        else ui.setSelected(value);
      }}
    >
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
          sideOffset={8}
        >
          <Select.Viewport>
            <Select.Group>
              <Select.Label className="model-menu-label">选择模型</Select.Label>
              {selections.map((item) => (
                <Select.Item
                  className="model-menu-item"
                  value={`${item.provider.id}:${item.model.id}`}
                  key={`${item.provider.id}:${item.model.id}`}
                  disabled={!item.model.tools}
                >
                  <Select.ItemText>{item.model.name}</Select.ItemText>
                  <Select.ItemIndicator>
                    <Check size={14} />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Group>
            <Select.Separator />
            <Select.Item className="model-menu-item" value="__configure">
              配置模型服务
            </Select.Item>
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}
