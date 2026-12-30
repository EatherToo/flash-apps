import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { Check, ChevronDown, LogOut, Search, Trash2, UserRound } from "lucide-react";
import { cloudApi, CloudApiError } from "../infrastructure/cloud-api";
import type { CloudModel, CloudProject } from "../infrastructure/cloud-api";
import { useCloudSession } from "./CloudSessionContext";

function providerLabel(provider: string): string {
  if (provider === "openai-responses") return "OpenAI Responses";
  if (provider === "openai-chat") return "OpenAI Chat";
  if (provider === "anthropic") return "Anthropic";
  return provider;
}

export function CloudModelMenu({ disabled = false }: { disabled?: boolean }) {
  const { models, selectedModel, setSelectedModel } = useCloudSession();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const visible = models.filter(model =>
    `${model.displayName} ${model.provider} ${model.id}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Popover.Root open={open} onOpenChange={value => { setOpen(value); if (!value) setQuery(""); }}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="composer-model"
          role="combobox"
          aria-label="选择云端模型"
          aria-expanded={open}
          disabled={disabled}
          title={disabled
            ? "运行期间不能切换模型"
            : models.length === 0 ? "当前没有可用的云端模型" : undefined}
        >
          <span>{selectedModel?.displayName ?? (models.length === 0 ? "模型不可用" : "选择模型")}</span>
          <ChevronDown size={12} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="model-search-popover" side="top" sideOffset={8} align="end">
          <Command shouldFilter={false} label="搜索云端模型">
            <div className="model-search-field"><Search size={15} aria-hidden="true" /><Command.Input aria-label="搜索模型" placeholder="搜索模型" value={query} onValueChange={setQuery} /></div>
            <Command.List>
              <Command.Empty>没有可用模型。</Command.Empty>
              {visible.map(model => (
                <Command.Item
                  key={model.id}
                  value={model.id}
                  onSelect={() => { setSelectedModel(model.id); setOpen(false); }}
                  aria-label={model.displayName}
                >
                  <span className="model-option-text">
                    <span className="model-option-name">{model.displayName}</span>
                    <small className="model-option-meta">
                      {providerLabel(model.provider)} · {model.capabilities.images ? "支持图片" : "纯文本"} · 输入 ${model.pricing.inputUsdPerMillion}/M · 输出 ${model.pricing.outputUsdPerMillion}/M
                    </small>
                  </span>
                  {selectedModel?.id === model.id && <Check size={13} aria-hidden="true" />}
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function useCloudProjects() {
  const [projects, setProjects] = useState<CloudProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const result = await cloudApi.listProjects();
      setProjects(result.projects);
    } catch {
      setError("无法读取云端应用列表，请检查登录状态与网络连接。");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);
  return { projects, loading, error, refresh, setProjects };
}

export function CloudAccountButton() {
  const { user, signOut } = useCloudSession();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deletionOperationId, setDeletionOperationId] = useState<string | null>(null);

  async function removeAccount() {
    if (!password) {
      setError("请输入密码确认删除账号。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await cloudApi.deleteAccount(
        password,
        deletionOperationId ?? undefined,
      );
      setDeletionOperationId(result.deletion.operationId);
      if (!result.deleted) {
        setError(`删除尚未完成：${result.deletion.failure?.message ?? result.deletion.status}。可重试继续删除。`);
        return;
      }
      setOpen(false);
      setPassword("");
      setDeletionOperationId(null);
      await signOut();
    } catch (caught) {
      setError(caught instanceof CloudApiError ? caught.message : "删除账号失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={value => { setOpen(value); if (!value) { setPassword(""); setError(""); setDeletionOperationId(null); } }}>
      <Dialog.Trigger asChild>
        <button type="button" className="profile-button" aria-label="账号设置">
          <UserRound size={15} />
          <span className="profile-name" title={user?.email}>{user?.email ?? "云端账号"}<small>云端空间</small></span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="account-dialog" aria-describedby={undefined}>
          <Dialog.Title>账号设置</Dialog.Title>
          <p className="account-email">{user?.email}</p>
          <div className="account-actions">
            <button type="button" className="button secondary" onClick={() => void signOut()}>
              <LogOut size={15} />
              退出登录
            </button>
          </div>
          <section className="account-danger" aria-label="删除账号">
            <h2>删除账号</h2>
            <p>删除后，云端项目、草稿、已发布版本与应用数据都会被移除，且无法恢复。</p>
            <label>
              输入密码确认
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={event => setPassword(event.target.value)}
              />
            </label>
            {error && <p role="alert" className="inline-error">{error}</p>}
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() => void removeAccount()}
            >
              <Trash2 size={15} />
              {busy ? "删除中…" : deletionOperationId ? "重试删除账号" : "永久删除账号"}
            </button>
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export type { CloudModel };
