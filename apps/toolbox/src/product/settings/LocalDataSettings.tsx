import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Upload, Trash2 } from "lucide-react";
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
    <section className="local-data-settings">
      <WorkspaceBackup />
      {import.meta.env.PROD && (
        <p>
          <a
            href="/THIRD_PARTY_LICENSES.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            平台第三方开源声明
          </a>{" "}
          ·{" "}
          <a
            href="/WORKER_LICENSES.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            Worker 第三方开源声明
          </a>
        </p>
      )}
      <p>
        本地诊断仅包含事件类型、错误码、随机项目标识、耗时与版本，不含对话、图片、使用数据或凭据。
      </p>
      <button
        className="button secondary small"
        onClick={async () => {
          try {
            downloadBlob(
              await exportDiagnostics(database),
              "flash-diagnostics.json",
            );
          } catch (error) {
            onError(errorText(error));
          }
        }}
      >
        导出上述本地诊断
      </button>
      <p>
        离线时可查看本机应用和草稿；模型生成需要联网。独立运行域需另行准备，浏览器可能限制跨站离线缓存。
      </p>
      <a
        className="button secondary small"
        href={new URL("/offline.html", runtimeUrl()).href}
        target="_blank"
        rel="noopener noreferrer"
      >
        准备运行壳离线缓存
      </a>
      <InstallOffer placement="settings" />
      <h3>本地数据</h3>
      <p>应用仅保存在此浏览器中。导入的应用不会自动运行或发布。</p>
      {storageEstimate && (
        <p>
          此站点约使用 {((storageEstimate.usage ?? 0) / 1024 / 1024).toFixed(1)}
          MiB，浏览器报告配额约{" "}
          {((storageEstimate.quota ?? 0) / 1024 / 1024).toFixed(0)}MiB。
        </p>
      )}
      <button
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
        清理未引用内容
      </button>
      {pendingDeletionCount > 0 && (
        <button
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
        </button>
      )}
      <button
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
        申请持久存储
      </button>
      <button
        className="button secondary small"
        onClick={() => upload.current?.click()}
      >
        <Upload size={14} />
        导入应用包
      </button>
      <button
        className="button secondary small"
        onClick={async () => {
          try {
            for (const provider of providers) await forgetProviderCredentials(provider.id);
            credentials.clear();
            ui.notify("已停止并关闭本页相关连接，忘记本页 Key。");
          } catch (error) { onError(errorText(error)); }
        }}
      >
        <Trash2 size={14} />
        停止并忘记 API Key
      </button>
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
      {providers.map((provider) => (
        <div className="provider-cleanup" key={provider.id}>
          <span>{provider.name}</span>
          <button
            className="icon-button"
            title="删除服务配置"
            aria-label={`删除服务 ${provider.name}`}
            onClick={async () => {
              await forgetProviderCredentials(provider.id);
              await database.providers.delete(provider.id);
            }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
    </section>
  );
}
