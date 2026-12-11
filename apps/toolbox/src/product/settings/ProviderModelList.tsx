import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import { filterModelSelections, setProviderVisibleModels } from "@flash/toolbox-core";
import { database } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";

export function ProviderModelList({ provider, disabled, onError }: {
  provider: ProviderConfig | undefined; disabled: boolean; onError(message: string): void;
}) {
  const [query, setQuery] = useState(""), [pending, setPending] = useState(false);
  const models = useMemo(() => provider ? filterModelSelections(provider.models.map((model) => ({ provider, model })), query).map((item) => item.model) : [], [provider, query]);
  const hidden = new Set(provider?.hiddenModelIds);
  const visibleIds = provider?.models.filter((model) => !hidden.has(model.id)).map((model) => model.id) ?? [];
  const save = async (ids: string[]) => {
    if (!provider || pending) return;
    setPending(true); onError("");
    try { await setProviderVisibleModels(database, provider.id, ids); }
    catch (error) { onError(errorText(error)); }
    finally { setPending(false); }
  };
  return <section className="provider-models wide" aria-label="供应商模型列表">
    <div className="provider-models-heading"><h4>模型列表</h4>{provider && <span>显示 {visibleIds.length} / {provider.models.length} 个</span>}</div>
    <p>勾选要在输入框模型列表中展示的模型。更改立即保存，不改变当前对话使用的模型。</p>
    {provider ? <>
      <div className="provider-models-toolbar">
        <label className="provider-model-search"><Search size={14} aria-hidden="true" /><input aria-label="搜索供应商模型" placeholder="搜索模型" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <button type="button" disabled={disabled || pending} onClick={() => void save(provider.models.map((model) => model.id))}>全部显示</button>
        <button type="button" disabled={disabled || pending} onClick={() => void save([])}>全部隐藏</button>
      </div>
      <div className="provider-model-options">
        {models.map((model) => <label className="provider-model-option" key={model.id}>
          <input type="checkbox" aria-label={`在输入框显示 ${model.name}`} checked={!hidden.has(model.id)} disabled={disabled || pending}
            onChange={(event) => void save(event.target.checked ? [...visibleIds, model.id] : visibleIds.filter((id) => id !== model.id))} />
          <span><span>{model.name}</span>{model.id !== model.name && <small>{model.id}</small>}</span>
        </label>)}
        {!models.length && <p className="provider-models-empty">没有匹配的模型</p>}
      </div>
    </> : <p className="provider-models-empty">连接服务或刷新模型目录后，模型会显示在这里。</p>}
  </section>;
}
