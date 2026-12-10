import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { claimBackupReminder, snoozeBackupReminder } from "@flash/toolbox-core";
import { database } from "./infrastructure/app-context";
import { useProductUI } from "./ui-state";
export function BackupReminder() {
  const [visible, setVisible] = useState(false), [error, setError] = useState("");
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
  return <aside className="backup-reminder"><p>最近的修改尚未导出工作区备份。</p>
    <button className="button secondary small" onClick={() => useProductUI.getState().setSettingsOpen(true)}>打开工作区备份</button>
    <button className="button secondary small" onClick={async () => { try { await snoozeBackupReminder(database); setVisible(false); } catch { setError("未能保存提醒偏好。"); } }}>七天后再提醒</button>
    {error && <p role="alert">{error}</p>}
  </aside>;
}
