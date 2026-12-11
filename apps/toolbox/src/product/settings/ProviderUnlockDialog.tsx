import { useId, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Settings2, X } from "lucide-react";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import { credentials } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
export function ProviderUnlockDialog({ provider, open, onOpenChange }: {
  provider: ProviderConfig; open: boolean; onOpenChange(open: boolean): void;
}) {
  const [key, setKey] = useState(""), [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId(), errorId = useId();
  const protocol = { "openai-responses": "Responses", openai: "Chat Completions", anthropic: "Anthropic" }[provider.protocol];
  return <Dialog.Root open={open} onOpenChange={(value) => { setKey(""); setError(""); onOpenChange(value); }}>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="provider-unlock-dialog" onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus(); }}>
      <div className="provider-unlock-heading">
        <div><Dialog.Title>输入 Key 后可发送</Dialog.Title><Dialog.Description>连接所选模型的供应商服务</Dialog.Description></div>
        <Dialog.Close type="button" className="icon-button" aria-label="关闭 Key 输入"><X size={17} /></Dialog.Close>
      </div>
      <div className="provider-unlock-service">
        <div><strong>{provider.name}</strong><span>{protocol}</span></div>
        <p>{provider.baseUrl}</p>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); try { credentials.set(provider.id, provider.baseUrl, key); setKey(""); onOpenChange(false); } catch (error) { setError(errorText(error)); } }}>
        <label className="provider-unlock-field">API Key<input ref={input} type="password" autoComplete="off" aria-label="解锁服务的 API Key" aria-describedby={error ? `${hintId} ${errorId}` : hintId} aria-invalid={!!error} placeholder="输入供应商的 API Key" value={key} onChange={(e) => setKey(e.target.value)} /></label>
        <p id={hintId} className="provider-unlock-hint">仅在当前页面使用。确认不会查询模型目录或自动发送需求。</p>
        {error && <p id={errorId} className="provider-unlock-error" role="alert">{error}</p>}
        <div className="provider-unlock-footer">
          <Dialog.Close asChild><button type="button" className="provider-unlock-edit" onClick={() => useProductUI.getState().setSettingsOpen(true)}><Settings2 size={14} />编辑服务配置</button></Dialog.Close>
          <div className="provider-unlock-actions"><Dialog.Close type="button" className="button secondary">取消</Dialog.Close><button className="button primary" type="submit">解锁服务</button></div>
        </div>
      </form>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
