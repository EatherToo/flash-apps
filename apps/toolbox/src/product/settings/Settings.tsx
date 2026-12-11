import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, HardDrive, Plus, SlidersHorizontal, X } from "lucide-react";
import { saveProvider, connectProviderCatalog, providerReadiness } from "@flash/toolbox-core";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import { database, credentials } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
import { LocalDataSettings } from "./LocalDataSettings";
import { ProviderModelList } from "./ProviderModelList";
import { forgetProviderCredentials } from "../infrastructure/worker-clients";
const schema = z.object({
  name: z.string().trim().min(1),
  baseUrl: z.string().url(),
  apiKey: z.string(),
  protocol: z.enum(["openai-responses", "openai", "anthropic"]),
  modelId: z.string().trim(),
  modelName: z.string().trim(),
  images: z.boolean(),
  tools: z.boolean(),
  contextTokens: z.number().int().min(1024),
  outputTokens: z.number().int().min(128),
});
type Values = z.infer<typeof schema>;
export function Settings() {
  const ui = useProductUI(),
    providers = useLiveQuery(() => database.providers.toArray()) ?? [];
  const [providerId, setProviderId] = useState<string | undefined>(),
    [editing, setEditing] = useState(false),
    [section, setSection] = useState("models"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [discovered, setDiscovered] = useState<string[]>([]);
  const discoveryAbort = useRef<AbortController | undefined>(undefined);
  useSyncExternalStore(credentials.subscribe, credentials.snapshot);
  useEffect(() => () => discoveryAbort.current?.abort(), []);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      protocol: "openai-responses",
      modelId: "",
      modelName: "",
      images: true,
      tools: true,
      contextTokens: 128000,
      outputTokens: 16384,
    },
  });
  useEffect(() => {
    if (ui.settingsOpen) return;
    discoveryAbort.current?.abort();
    setEditing(false);
    setSection("models");
    setError("");
    form.setValue("apiKey", "");
  }, [ui.settingsOpen, form]);
  const openEditor = (provider?: ProviderConfig) => {
    discoveryAbort.current?.abort();
    setProviderId(provider?.id);
    setDiscovered(provider?.models.map((model) => model.id) ?? []);
    setError("");
    const model = provider?.models.find((model) => model.id === ui.selected?.modelId) ?? provider?.models[0];
    form.reset({
      name: provider?.name ?? "",
      baseUrl: provider?.baseUrl ?? "https://api.openai.com/v1",
      protocol: provider?.protocol ?? "openai-responses",
      apiKey: "",
      modelId: "",
      modelName: "",
      images: model?.images ?? true,
      tools: model?.tools ?? true,
      contextTokens: model?.contextWindowTokens ?? 128000,
      outputTokens: model?.maxOutputTokens ?? 16384,
    });
    setEditing(true);
  };
  const leaveEditor = () => {
    discoveryAbort.current?.abort();
    form.setValue("apiKey", "");
    setEditing(false);
    setError("");
  };
  const submit = form.handleSubmit(async (values) => {
    setError("");
    setBusy(true);
    try {
      const id = providerId ?? crypto.randomUUID();
      discoveryAbort.current?.abort();
      const controller = new AbortController();
      discoveryAbort.current = controller;
      if (!values.modelId) {
        const provider = await connectProviderCatalog(
          database,
          credentials,
          {
            id,
            name: values.name,
            baseUrl: values.baseUrl,
            apiKey: values.apiKey,
            protocol: values.protocol,
          },
          controller.signal,
        );
        setDiscovered(provider.models.map((model) => model.id));
        const selected =
          provider.models.find(
            (model) => model.id === "gpt-6.1-sol" && model.tools,
          ) ??
          provider.models.find((model) => model.tools) ??
          provider.models[0]!;
        ui.setSelected({ providerId: id, modelId: selected.id });
        ui.setSettingsOpen(false);
        ui.notify(
          `已连接服务，自动填充 ${provider.models.length} 个模型。Key 仅在当前页面内存中保留。`,
        );
        form.setValue("apiKey", "");
        return;
      }
      const old = await database.providers.get(id);
      const model = {
        id: values.modelId,
        name: values.modelName || values.modelId,
        images: values.images,
        tools: values.tools,
        contextWindowTokens: values.contextTokens,
        maxOutputTokens: values.outputTokens,
      };
      const models = [
        ...(old?.models.filter((row) => row.id !== model.id) ?? []),
        model,
      ];
      await saveProvider(
        database,
        credentials,
        {
          id,
          name: values.name,
          baseUrl: values.baseUrl,
          protocol: values.protocol,
          models,
          updatedAt: Date.now(),
        },
        values.apiKey,
      );
      ui.setSelected({ providerId: id, modelId: model.id });
      ui.setSettingsOpen(false);
      ui.notify("模型服务已保存。Key 仅在当前页面内存中保留。");
      form.setValue("apiKey", "");
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  });
  return (
    <Dialog.Root open={ui.settingsOpen} onOpenChange={ui.setSettingsOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="product-settings">
          <div className="settings-title">
            <div>
              <Dialog.Title>设置</Dialog.Title>
              <Dialog.Description>
                服务配置保存在本机，API Key 只保留在当前页面内存中。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-button" aria-label="关闭设置">
              <X size={18} />
            </Dialog.Close>
          </div>
          <Tabs.Root className="settings-body" value={section} onValueChange={(value) => { leaveEditor(); setSection(value); }}>
            <Tabs.List className="settings-nav" aria-label="设置分类">
              <Tabs.Trigger value="models" disabled={busy}><SlidersHorizontal size={16} />模型服务</Tabs.Trigger>
              <Tabs.Trigger value="data" disabled={busy}><HardDrive size={16} />本地数据</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content className="settings-panel" value="models">
            {editing ? <>
              <div className="provider-editor-heading">
                <button type="button" className="icon-button" aria-label="返回供应商列表" disabled={busy} onClick={leaveEditor}><ArrowLeft size={17} /></button>
                <h3>{providerId ? "编辑供应商" : "添加模型供应商"}</h3>
              </div>
              <form onSubmit={submit} className="provider-form">
            <label>
              服务名称
              <input {...form.register("name")} aria-label="服务名称" />
            </label>
            <label>
              接口协议
              <select {...form.register("protocol")} aria-label="接口协议">
                <option value="openai-responses">
                  OpenAI Responses API（默认）
                </option>
                <option value="openai">OpenAI Chat Completions</option>
                <option value="anthropic">Anthropic-compatible</option>
              </select>
            </label>
            <label className="wide">
              服务地址
              <input
                {...form.register("baseUrl")}
                aria-label="服务地址"
                spellCheck={false}
              />
            </label>
            <label className="wide">
              API Key
              <input
                {...form.register("apiKey")}
                aria-label="API Key"
                type="password"
                autoComplete="off"
                placeholder={providerId ? "重新输入以在当前页面使用" : ""}
              />
            </label>
            <p className="settings-hint wide">
              填写服务地址和 API Key 后保存，自动读取并填充全部模型 ID
              和名称。地址填写到 /v1，无需逐个添加模型。
            </p>
            <ProviderModelList key={providerId ?? "new"} provider={providers.find((provider) => provider.id === providerId)} disabled={busy} onError={setError} />
            <details className="wide provider-advanced">
              <summary>高级设置（可选，手动覆盖单个模型）</summary>
              <label>
                模型 ID
                <input
                  {...form.register("modelId")}
                  aria-label="模型 ID"
                  list="provider-discovered-models"
                  spellCheck={false}
                />
                <datalist id="provider-discovered-models">
                  {discovered.map((id) => (
                    <option value={id} key={id} />
                  ))}
                </datalist>
              </label>
              <label>
                模型名称
                <input {...form.register("modelName")} aria-label="模型名称" />
              </label>
              <label>
                上下文窗口
                <input
                  type="number"
                  {...form.register("contextTokens", { valueAsNumber: true })}
                  aria-label="上下文窗口"
                />
              </label>
              <label>
                最大输出 token
                <input
                  type="number"
                  {...form.register("outputTokens", { valueAsNumber: true })}
                  aria-label="最大输出 token"
                />
              </label>
              <label className="checkbox-field">
                <input type="checkbox" {...form.register("images")} />
                支持图片输入
              </label>
              <label className="checkbox-field">
                <input type="checkbox" {...form.register("tools")} />
                支持工具调用
              </label>
              <p className="settings-hint wide">
                自动目录使用服务返回的能力与限额；未提供时使用默认值，调用失败可在此调整。切换服务地址会清除旧
                Key。
              </p>
            </details>
            {(error || Object.keys(form.formState.errors).length > 0) && (
              <p role="alert" className="inline-error wide">
                {error || "请填写有效的服务地址。"}
              </p>
            )}
            <div className="settings-actions wide">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const values = form.getValues(),
                      id = providerId ?? crypto.randomUUID();
                    discoveryAbort.current?.abort();
                    const controller = new AbortController();
                    discoveryAbort.current = controller;
                    const provider = await connectProviderCatalog(
                      database,
                      credentials,
                      {
                        id,
                        name: values.name,
                        baseUrl: values.baseUrl,
                        apiKey: values.apiKey,
                        protocol: values.protocol,
                      },
                      controller.signal,
                    );
                    setProviderId(id);
                    setDiscovered(provider.models.map((model) => model.id));
                    setError("");
                  } catch (error) {
                    setError(errorText(error));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                刷新全部模型
              </button>
              <button className="button primary" disabled={busy} type="submit">
                保存服务
              </button>
            </div>
              </form>
            </> : <>
              <div className="settings-section-heading"><h3>模型供应商</h3><p>添加供应商并填写 API Key，即可使用其模型。</p></div>
              <div className="provider-list">
                {providers.map((provider) => {
                  const readiness = providerReadiness(provider, credentials);
                  const status = readiness === "ready" ? "本页已就绪" : readiness === "auth-rejected" ? "Key 被拒绝" : readiness === "config-invalid" ? "配置无效" : "待输入 Key";
                  return <div className="provider-row" key={provider.id}>
                    <div className="provider-row-info"><span className="provider-name">{provider.name}</span><span className="provider-status" data-ready={readiness === "ready"} title={status}><span aria-hidden="true" />{status}</span></div>
                    <div className="provider-row-actions">
                      <button type="button" className="button secondary small" aria-label={`编辑 ${provider.name}`} disabled={busy} onClick={() => openEditor(provider)}>编辑</button>
                      <button type="button" className="provider-delete" aria-label={`删除服务 ${provider.name}`} disabled={busy} onClick={async () => {
                        setBusy(true); setError("");
                        try {
                          await forgetProviderCredentials(provider.id);
                          await database.providers.delete(provider.id);
                        } catch (error) { setError(errorText(error)); }
                        finally { setBusy(false); }
                      }}>删除</button>
                    </div>
                  </div>;
                })}
                <button type="button" className="provider-add" onClick={() => openEditor()} disabled={busy}><Plus size={16} />添加模型供应商</button>
              </div>
              {error && <p role="alert" className="inline-error">{error}</p>}
            </>}
            </Tabs.Content>
            <Tabs.Content className="settings-panel" value="data">
              <div className="settings-section-heading"><h3>本地数据</h3><p>管理此浏览器中的应用、备份与存储。</p></div>
              <LocalDataSettings providers={providers} onError={setError} />
              {error && <p role="alert" className="inline-error">{error}</p>}
            </Tabs.Content>
          </Tabs.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
