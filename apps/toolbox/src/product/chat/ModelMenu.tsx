import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { Check, ChevronDown } from "lucide-react";
import { filterModelSelections, providerReadiness } from "@flash/toolbox-core";
import type { Selection } from "../infrastructure/worker-contracts";
import { credentials } from "../infrastructure/app-context";
import { useProductUI } from "../ui-state";
import { ProviderUnlockDialog } from "../settings/ProviderUnlockDialog";
import { forgetProviderCredentials } from "../infrastructure/worker-clients";
export function ModelMenu({ selections, selection, disabled = false, hasImages = false, unlockRequest = 0, running = false }: {
  selections: Selection[]; selection: Selection | undefined; disabled?: boolean; hasImages?: boolean; unlockRequest?: number; running?: boolean;
}) {
  const ui = useProductUI();
  useSyncExternalStore(credentials.subscribe, credentials.snapshot);
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [unlock, setUnlock] = useState(false);
  useEffect(() => { if (unlockRequest > 0 && selection) setUnlock(true); }, [unlockRequest]);
  const filtered = useMemo(() => filterModelSelections(selections, query), [selections, query]);
  const groups = useMemo(() => {
    const result = new Map<string, Selection[]>();
    for (const item of filtered) result.set(item.provider.id, [...(result.get(item.provider.id) ?? []), item]);
    return [...result.values()];
  }, [filtered]);
  const readiness = providerReadiness(selection?.provider, credentials);
  if (!selection && !selections.length) return <button type="button" className="composer-model" onClick={() => ui.setSettingsOpen(true)}>连接模型服务<ChevronDown size={12} /></button>;
  return <>
    <Popover.Root open={open} onOpenChange={(value) => { setOpen(value); if (!value) setQuery(""); }}>
      <Popover.Trigger asChild><button type="button" className="composer-model" role="combobox" aria-label="选择模型" aria-expanded={open} disabled={disabled}>
        <span>{selection?.model.name ?? "选择模型"}{selection && <small>{selection.provider.name}</small>}</span><ChevronDown size={12} />
      </button></Popover.Trigger>
      <Popover.Portal><Popover.Content className="model-search-popover" side="top" sideOffset={8} align="end">
        <Command shouldFilter={false} label="搜索模型"><Command.Input aria-label="搜索模型" placeholder="搜索模型或服务" value={query} onValueChange={setQuery} />
          <Command.List><Command.Empty>没有匹配模型。<button onClick={() => setQuery("")}>清空搜索</button></Command.Empty>
            {groups.map((items) => <Command.Group key={items[0]!.provider.id} heading={items[0]!.provider.name}>
              {items.map((item) => {
                const unavailable = !item.model.tools ? "此应用生成需要工具调用" : hasImages && !item.model.images ? "当前需求含图片，请选择支持图片的模型" : "";
                const key = JSON.stringify([item.provider.id, item.model.id]);
                const active = item.provider.id === selection?.provider.id && item.model.id === selection.model.id;
                return <Command.Item key={key} value={key} disabled={!!unavailable} onSelect={() => {
                  ui.setSelected({ providerId: item.provider.id, modelId: item.model.id }); setOpen(false);
                }} aria-label={item.model.name}>
                  <span>{item.model.name} {active && <Check size={12} />}</span><small>{item.model.id} · {item.model.images ? "图片" : "仅文字"} · {item.model.tools ? "工具" : "无工具"} · {credentials.has(item.provider.id, item.provider.baseUrl) ? "本页 Key 就绪" : "需输入 Key"}</small>
                  {unavailable && <small>{unavailable}</small>}
                </Command.Item>;
              })}
            </Command.Group>)}
          </Command.List>
          <button type="button" className="button secondary small" onClick={() => { setOpen(false); ui.setSettingsOpen(true); }}>配置模型服务</button>
          {selection && readiness === "ready" && <button type="button" className="button secondary small" onClick={() => {
            setOpen(false); void forgetProviderCredentials(selection.provider.id).catch((error) => ui.notify(error instanceof Error ? error.message : "未能忘记 Key。"));
          }}>停止并忘记本页 Key</button>}
        </Command>
      </Popover.Content></Popover.Portal>
    </Popover.Root>
    {disabled && <small className="model-lock-reason">处理完成或移除队列后可切换</small>}
    {selection && readiness === "config-invalid" ? <button type="button" className="provider-unlock" disabled={running} onClick={() => ui.setSettingsOpen(true)}>服务配置无效，请编辑配置</button>
      : selection && readiness !== "ready" && <button type="button" className="provider-unlock" disabled={running} onClick={() => setUnlock(true)}>{readiness === "auth-rejected" ? "Key 被拒绝，重新输入" : "输入 Key 后可发送"}</button>}
    {selection && <ProviderUnlockDialog key={JSON.stringify([selection.provider.id, selection.provider.baseUrl])} provider={selection.provider} open={unlock} onOpenChange={setUnlock} />}
  </>;
}
