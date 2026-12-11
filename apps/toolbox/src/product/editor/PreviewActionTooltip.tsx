import type { ReactElement } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";

export function PreviewActionTooltip({ label, disabled, children }: {
  label: string; disabled?: boolean; children: ReactElement;
}) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>{disabled ? <span className="preview-disabled-action" tabIndex={0}>{children}</span> : children}</Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="preview-action-tooltip" side="bottom" sideOffset={8} collisionPadding={8}>
      {label}<Tooltip.Arrow className="preview-tooltip-arrow" />
    </Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>;
}
