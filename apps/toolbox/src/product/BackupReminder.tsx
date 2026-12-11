import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Archive, ChevronDown, Clock3 } from "lucide-react";
import { claimBackupReminder, snoozeBackupReminder } from "@flash/toolbox-core";
import { database } from "./infrastructure/app-context";
import { useProductUI } from "./ui-state";
export function BackupReminder() {
  const [visible, setVisible] = useState(false), [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const tokens = useLiveQuery(() => database.settings.where("id").startsWith("backup:change:").toArray());
  const last = useLiveQuery(async () => (await database.settings.get("backup:workspace:last-export")) ?? null);
  useEffect(() => {
    if (!tokens || last === undefined) return;
    const coverage = last?.value as { includeConversations?: boolean; tokens?: Record<string, string> } | undefined;
    if (coverage?.tokens && tokens.filter((row) => coverage.includeConversations || !row.id.startsWith("backup:change:conversations:"))
      .every((row) => coverage.tokens![row.id] === (row.value as { token: string }).token)) {
      setVisible(false); return;
    }
    let closed = false;
    void claimBackupReminder(database).then((yes) => { if (!closed && yes) setVisible(true); }).catch(() => {});
    return () => { closed = true; };
  }, [tokens?.map((row) => (row.value as { token: string }).token).join(","), last]);
  if (!visible) return null;
  return <div className="backup-reminder" role="group" aria-label="工作区备份提醒">
    <Tooltip.Provider delayDuration={300} disableHoverableContent><Tooltip.Root><Tooltip.Trigger asChild>
      <button type="button" className="backup-reminder-open" aria-label="打开工作区备份" onClick={() => useProductUI.getState().setSettingsOpen(true, "data")}>
        <span className="backup-reminder-icon"><Archive size={15} aria-hidden="true" /><span aria-hidden="true" /></span>工作区备份
      </button>
    </Tooltip.Trigger><Tooltip.Portal><Tooltip.Content className="backup-reminder-tooltip" sideOffset={8}>最近的修改尚未导出工作区备份。<Tooltip.Arrow className="backup-reminder-tooltip-arrow" /></Tooltip.Content></Tooltip.Portal></Tooltip.Root></Tooltip.Provider>
    <Menu.Root><Menu.Trigger asChild><button type="button" className="backup-reminder-options" aria-label="备份提醒选项" title="备份提醒选项"><ChevronDown size={13} /></button></Menu.Trigger>
      <Menu.Portal><Menu.Content className="backup-reminder-menu" align="end" sideOffset={8} collisionPadding={12}>
        <Menu.Label className="backup-reminder-message">最近的修改尚未导出工作区备份。</Menu.Label>
        <Menu.Item disabled={pending} onSelect={(event) => {
          event.preventDefault(); setPending(true); setError("");
          void snoozeBackupReminder(database).then(() => setVisible(false)).catch(() => setError("未能保存提醒偏好。")).finally(() => setPending(false));
        }}><Clock3 size={14} aria-hidden="true" />七天后再提醒</Menu.Item>
        {error && <p role="alert">{error}</p>}
      </Menu.Content></Menu.Portal>
    </Menu.Root>
  </div>;
}
