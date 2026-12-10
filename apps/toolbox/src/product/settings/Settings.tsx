import { useState, useRef, useEffect } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useLiveQuery } from "dexie-react-hooks";
import { X } from "lucide-react";
import { saveProvider, connectProviderCatalog } from "@flash/toolbox-core";
import { database, credentials } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
import { LocalDataSettings } from "./LocalDataSettings";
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
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [discovered, setDiscovered] = useState<string[]>([]);
  const discoveryAbort = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => discoveryAbort.current?.abort(), []);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "OpenAI-compatible",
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
  const initializedSelection = useRef(false);
  useEffect(() => {
    if (initializedSelection.current || !providers.length) return;
    initializedSelection.current = true;
    const selected = providers.find((provider) =>
      ui.selected?.providerId === provider.id,
    );
    if (!selected) return;
    const model =
      selected.models.find(
        (model) => selected.id === ui.selected?.providerId && model.id === ui.selected.modelId,
      ) ?? selected.models[0]!;
    setProviderId(selected.id);
    setDiscovered(selected.models.map((model) => model.id));
    form.reset({
      name: selected.name,
      baseUrl: selected.baseUrl,
      protocol: selected.protocol,
      apiKey: "",
      modelId: "",
      modelName: "",
      images: model.images,
      tools: model.tools,
      contextTokens: model.contextWindowTokens,
      outputTokens: model.maxOutputTokens,
    });
  }, [providers, ui.selected, form]);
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
              <Dialog.Title>模型与本地数据</Dialog.Title>
              <Dialog.Description>
                服务配置保存在本机，API Key 只保留在当前页面内存中。
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-button" aria-label="关闭设置">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="provider-list">
            {providers.map((provider) => (
              <button
                key={provider.id}
                onClick={() => {
                  setProviderId(provider.id);
                  discoveryAbort.current?.abort();
                  setDiscovered(provider.models.map((model) => model.id));
                  const model = provider.models[0]!;
                  form.reset({
                    name: provider.name,
                    baseUrl: provider.baseUrl,
                    protocol: provider.protocol,
                    apiKey: "",
                    modelId: "",
                    modelName: "",
                    images: model.images,
                    tools: model.tools,
                    contextTokens: model.contextWindowTokens,
                    outputTokens: model.maxOutputTokens,
                  });
                }}
              >
                {provider.name}
              </button>
            ))}
            <button
              onClick={() => {
                setProviderId(undefined);
                setDiscovered([]);
                form.reset();
              }}
            >
              新建服务
            </button>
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
            {!!discovered.length && (
              <p className="settings-hint wide">
                已配置 {discovered.length} 个模型：
                {discovered.slice(0, 8).join("、")}
                {discovered.length > 8 ? "…" : ""}
              </p>
            )}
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
          <LocalDataSettings providers={providers} onError={setError} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
