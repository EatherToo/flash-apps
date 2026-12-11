import { useEffect, useRef, useState } from "react";
import { wrap, releaseProxy } from "comlink";
import type { BackupWorker } from "./workers/backup.worker";
import { database } from "./infrastructure/app-context";
import { downloadBlob, errorText } from "./infrastructure/browser-utils";
import { useProductUI } from "./ui-state";
import { useLiveQuery } from "dexie-react-hooks";
import { recordWorkspaceExport, readBackupCoverage } from "@flash/toolbox-core";
import type { WorkspaceBackupCoverage } from "@flash/toolbox-contracts";
import { Archive, Clock3, Download, Upload } from "lucide-react";

export function WorkspaceBackup() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [includeConversations, setIncludeConversations] = useState(false);
  const [review, setReview] = useState<{
    file: Blob;
    names: string[];
    inputs: number;
    conversations: number;
  }>();
  const upload = useRef<HTMLInputElement>(null);
  const job = useRef<{ cancel(): void } | undefined>(undefined);
  const ui = useProductUI();
  const lastExport = useLiveQuery(async () => (await database.settings.get("backup:workspace:last-export"))?.value as WorkspaceBackupCoverage | undefined);
  const currentCoverage = useLiveQuery(() => readBackupCoverage(database, lastExport?.includeConversations ?? false), [lastExport?.includeConversations]);
  useEffect(() => () => job.current?.cancel(), []);
  async function run(archive?: Blob, confirmed = false) {
    if (busy) return;
    const worker = new Worker(
      new URL("./workers/backup.worker.ts", import.meta.url),
      { type: "module" },
    );
    const api = wrap<BackupWorker>(worker),
      id = crypto.randomUUID();
    job.current = {
      cancel() {
        void api.cancel(id);
      },
    };
    setBusy(true);
    setError("");
    try {
      if (archive && !confirmed) {
        const summary = await api.inspect(id, archive);
        setReview({ file: archive, ...summary });
        return;
      }
      const result = await api.run(
        database.name,
        id,
        archive,
        includeConversations,
      );
      if ("blob" in result) {
        downloadBlob(
          result.blob,
          `flash-workspace-${new Date().toISOString().slice(0, 10)}.zip`,
        );
        try { await recordWorkspaceExport(database, result.coverage); }
        catch { setError("文件已准备并发起下载，但导出记录未保存，请确认文件已保存。"); }
      } else {
        setReview(undefined);
        ui.notify(
          `已恢复 ${result.projects.length} 个新草稿和 ${result.inputs} 条待发输入；请检查后使用。`,
        );
      }
    } catch (error) {
      setError(errorText(error));
    } finally {
      api[releaseProxy]();
      worker.terminate();
      job.current = undefined;
      setBusy(false);
    }
  }
  return (
    <section className="workspace-backup settings-data-card">
      <div className="settings-card-heading"><span className="settings-card-icon"><Archive size={16} /></span><h4>工作区备份</h4></div>
      <p className="settings-card-description">
        包含所有应用、应用使用数据和待发图片输入，不包含模型凭据。
      </p>
      <p className="settings-backup-status"><Clock3 size={13} aria-hidden="true" /><span>{lastExport ? `上次生成工作区备份：${new Date(lastExport.createdAt).toLocaleString()} · ${lastExport.includeConversations ? "包含" : "未包含"}对话归档` : "尚未记录工作区备份导出"}</span></p>
      {lastExport && currentCoverage && Object.entries(currentCoverage.tokens).some(([key, token]) => lastExport.tokens[key] !== token) && <p className="settings-backup-update">上次导出后仍有新修改，备份文件不会自动更新。</p>}
      <label className="settings-backup-option">
        <input
          type="checkbox"
          checked={includeConversations}
          disabled={busy}
          onChange={(event) => setIncludeConversations(event.target.checked)}
        />
        <span><span>包含只读对话归档</span><small>请先关闭所有编辑页；不恢复执行日志或自动请求。</small></span>
      </label>
      <div className="settings-card-actions">
      <button
        type="button"
        className="button primary small"
        disabled={busy}
        onClick={() => void run()}
      >
        <Download size={14} />导出工作区备份
      </button>
      <button
        type="button"
        className="button secondary small"
        disabled={busy}
        onClick={() => upload.current?.click()}
      >
        <Upload size={14} />恢复工作区备份
      </button>
      {busy && (
        <button
          className="button secondary small"
          onClick={() => job.current?.cancel()}
        >
          取消备份操作
        </button>
      )}
      </div>
      <p className="settings-card-footnote">备份文件未加密，请妥善保存。</p>
      <input
        ref={upload}
        type="file"
        className="sr-only"
        accept=".zip,application/zip"
        aria-label="恢复工作区备份"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void run(file);
        }}
      />
      {busy && <p role="status">正在处理工作区备份…</p>}
      {review && !busy && (
        <div className="backup-review">
          <p>
            已检查：{review.names.length} 个应用、{review.inputs} 条待发输入、
            {review.conversations}{" "}
            段只读对话。将创建新项目，不覆盖本机同名内容，不自动运行或发送。
          </p>
          <p>{review.names.join("、")}</p>
          <div className="settings-card-actions"><button
            className="button primary small"
            onClick={() => void run(review.file, true)}
          >
            确认恢复为新项目
          </button>
          <button
            className="button secondary small"
            onClick={() => setReview(undefined)}
          >
            取消恢复
          </button></div>
        </div>
      )}
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </section>
  );
}
