import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { Check, ChevronDown, ChevronRight, LogOut, Search, X } from "lucide-react";
import { cloudApi } from "../infrastructure/cloud-api";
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
  const email = user?.email ?? "云端账号";
  const initial = (email.trim()[0] ?? "云").toUpperCase();
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" className="cloud-account-trigger" aria-label="账号设置">
          <span className="cloud-account-avatar" aria-hidden="true">{initial}</span>
          <span className="cloud-account-text">
            <span className="cloud-account-email" title={email}>{email}</span>
            <span className="cloud-account-role">云端空间</span>
          </span>
          <ChevronRight className="cloud-account-chevron" size={15} aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay cloud-account-overlay" />
        <Dialog.Content className="cloud-account-dialog" aria-describedby={undefined}>
          <Dialog.Close asChild>
            <button type="button" className="icon-button cloud-account-close" aria-label="关闭账号设置">
              <X size={16} aria-hidden="true" />
            </button>
          </Dialog.Close>
          <div className="cloud-account-dialog-head">
            <span className="cloud-account-avatar cloud-account-avatar-large" aria-hidden="true">{initial}</span>
            <div>
              <Dialog.Title className="cloud-account-dialog-title">账号设置</Dialog.Title>
              <p className="cloud-account-dialog-subtitle">管理你的云端账号</p>
            </div>
          </div>
          <div className="cloud-account-identity">
            <span className="cloud-account-identity-label">邮箱</span>
            <span className="cloud-account-identity-email">{email}</span>
          </div>
          <button type="button" className="cloud-account-signout" onClick={() => void signOut()}>
            <LogOut size={15} aria-hidden="true" />
            退出登录
          </button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export type { CloudModel };
