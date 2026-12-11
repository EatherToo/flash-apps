import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Download, ExternalLink, HardDrive, KeyRound, PackageOpen, ShieldCheck, Trash2, Upload, WifiOff } from "lucide-react";
import {
  garbageCollectBlobs,
  runDeletionJobs,
  exportDiagnostics,
} from "@flash/toolbox-core";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import { database, credentials } from "../infrastructure/app-context";
import {
  errorText,
  downloadBlob,
  runtimeUrl,
} from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
import { WorkspaceBackup } from "../WorkspaceBackup";
import { InstallOffer } from "../platform/InstallOffer";
import { forgetProviderCredentials } from "../infrastructure/worker-clients";

export function LocalDataSettings({
  providers,
  onError,
}: {
  providers: ProviderConfig[];
  onError(message: string): void;
}) {
  const ui = useProductUI(),
    upload = useRef<HTMLInputElement>(null);
  const pendingDeletionCount =
    useLiveQuery(() => database.deletionJobs.count()) ?? 0;
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimate>();
  useEffect(() => {
    void navigator.storage
      ?.estimate()
      .then(setStorageEstimate)
      .catch(() => {});
  }, []);
  return (
    <div className="local-data-settings">
      <WorkspaceBackup />
      <section className="settings-data-card">
        <div className="settings-card-heading"><span className="settings-card-icon"><PackageOpen size={16} /></span><h4>应用包</h4></div>
        <div className="settings-data-row">
          <div className="settings-row-copy"><strong>导入单个应用</strong><p>选择 .flash.zip 应用包，导入为新草稿，不会自动运行或发布。</p></div>
          <button type="button" className="button secondary small" onClick={() => upload.current?.click()}><Upload size={14} />导入应用包</button>
        </div>
      </section>
      <section className="settings-data-card">
        <div className="settings-card-heading"><span className="settings-card-icon"><HardDrive size={16} /></span><h4>存储管理</h4></div>
        {storageEstimate && <div className="settings-storage-stats">
          <div><span>此站点已使用</span><strong>{((storageEstimate.usage ?? 0) / 1024 / 1024).toFixed(1)} <small>MiB</small></strong></div>
          <div><span>浏览器报告配额</span><strong>{((storageEstimate.quota ?? 0) / 1024 / 1024).toFixed(0)} <small>MiB</small></strong></div>
        </div>}
        <div className="settings-data-row">
          <div className="settings-row-copy"><strong>清理空间</strong><p>清理未被引用的内容，保留应用和历史仍需使用的文件。</p></div>
          <button type="button"
        className="button secondary small"
        onClick={async () => {
          try {
            const result = await garbageCollectBlobs(database);
            ui.notify(
              `已清理 ${result.deleted} 份未引用内容，约 ${(result.freedBytes / 1024 / 1024).toFixed(1)}MiB。最近使用和仍被引用的内容会保留。`,
            );
            setStorageEstimate(await navigator.storage?.estimate());
          } catch (error) {
            onError(errorText(error));
          }
        }}
      >
        <Trash2 size={14} />清理未引用内容
      </button>
        </div>
      {pendingDeletionCount > 0 && (
        <div className="settings-data-row"><div className="settings-row-copy"><strong>完成会话清理</strong><p>关闭仍在编辑的页面后，可以重试剩余清理任务。</p></div><button type="button"
          className="button secondary small"
          onClick={async () => {
            try {
              const result = await runDeletionJobs(database);
              ui.notify(
                result.remaining
                  ? `仍有 ${result.remaining} 个会话清理任务等待原编辑页关闭。`
                  : "已完成剩余会话清理。",
              );
            } catch (error) {
              onError(errorText(error));
            }
          }}
        >
          重试会话清理（{pendingDeletionCount}）
        </button></div>
      )}
        <div className="settings-data-row"><div className="settings-row-copy"><strong>持久存储</strong><p>向浏览器申请保留本地数据，仍建议定期导出备份。</p></div><button type="button"
        className="button secondary small"
        onClick={async () => {
          try {
            const granted = await navigator.storage?.persist?.();
            ui.notify(
              granted
                ? "浏览器已批准持久存储；仍建议导出备份。"
                : "浏览器未批准持久存储，请保留本机备份。",
            );
          } catch (error) {
            onError(errorText(error));
          }
        }}
      >
        <ShieldCheck size={14} />申请持久存储
      </button></div>
      </section>
      <section className="settings-data-card">
        <div className="settings-card-heading"><span className="settings-card-icon"><WifiOff size={16} /></span><h4>离线与安装</h4></div>
        <div className="settings-data-row">
          <div className="settings-row-copy"><strong>准备离线使用</strong><p>离线时可查看本机应用和草稿，模型生成需要联网。运行环境需提前准备，浏览器可能限制离线缓存。</p></div>
          <a className="button secondary small" href={new URL("/offline.html", runtimeUrl()).href} target="_blank" rel="noopener noreferrer">准备离线使用<ExternalLink size={13} /></a>
        </div>
        <InstallOffer placement="settings" />
      </section>
      <section className="settings-data-card">
        <div className="settings-card-heading"><span className="settings-card-icon"><ShieldCheck size={16} /></span><h4>诊断与连接</h4></div>
        <div className="settings-data-row">
          <div className="settings-row-copy"><strong>本地诊断</strong><p>仅含事件类型、错误码、随机项目标识、耗时与版本，不含对话、图片、使用数据或凭据。</p></div>
          <button type="button" className="button secondary small" onClick={async () => {
            try { downloadBlob(await exportDiagnostics(database), "flash-diagnostics.json"); }
            catch (error) { onError(errorText(error)); }
          }}><Download size={14} />导出本地诊断</button>
        </div>
        <div className="settings-data-row">
          <div className="settings-row-copy"><strong>本页模型凭据</strong><p>停止本页模型连接并忘记 API Key，之后可重新输入。</p></div>
          <button type="button"
        className="button secondary small settings-forget-key"
        onClick={async () => {
          try {
            for (const provider of providers) await forgetProviderCredentials(provider.id);
            credentials.clear();
            ui.notify("已停止并关闭本页相关连接，忘记本页 Key。");
          } catch (error) { onError(errorText(error)); }
        }}
      >
        <KeyRound size={14} />
        停止并忘记 API Key
      </button></div>
      </section>
      {import.meta.env.PROD && <div className="settings-license-links">
        <a href="/THIRD_PARTY_LICENSES.md" target="_blank" rel="noopener noreferrer">平台开源声明</a>
        <a href="/WORKER_LICENSES.md" target="_blank" rel="noopener noreferrer">Worker 开源声明</a>
      </div>}
      <input
        ref={upload}
        className="sr-only"
        type="file"
        accept=".zip,application/zip"
        aria-label="导入应用包"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          try {
            const { importProjectPackage } = await import(
              "@flash/toolbox-core"
            );
            await importProjectPackage(database, file);
            ui.notify("已导入为新草稿，请检查并发布。");
            ui.setSettingsOpen(false);
          } catch (error) {
            onError(errorText(error));
          }
        }}
      />
    </div>
  );
}
