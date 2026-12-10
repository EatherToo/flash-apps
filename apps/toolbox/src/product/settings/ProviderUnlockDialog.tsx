import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { ProviderConfig } from "@flash/toolbox-contracts";
import { credentials } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
export function ProviderUnlockDialog({ provider, open, onOpenChange }: {
  provider: ProviderConfig; open: boolean; onOpenChange(open: boolean): void;
}) {
  const [key, setKey] = useState(""), [error, setError] = useState("");
  return <Dialog.Root open={open} onOpenChange={(value) => { setKey(""); setError(""); onOpenChange(value); }}>
    <Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="restore-dialog">
      <Dialog.Title>输入 Key 后可发送</Dialog.Title><Dialog.Description>{provider.name} · {provider.protocol} · {provider.baseUrl}</Dialog.Description>
      <form onSubmit={(event) => { event.preventDefault(); try { credentials.set(provider.id, provider.baseUrl, key); setKey(""); onOpenChange(false); } catch (error) { setError(errorText(error)); } }}>
        <label className="publish-summary">API Key<input type="password" autoComplete="off" aria-label="解锁服务的 API Key" value={key} onChange={(e) => setKey(e.target.value)} /></label>
        <p>仅在当前页面使用。确认不会查询模型目录或自动发送需求。</p>
        {error && <p role="alert">{error}</p>}
        <div><Dialog.Close type="button" className="button secondary">取消</Dialog.Close><button className="button primary" type="submit">解锁服务</button></div>
      </form>
      <button type="button" onClick={() => { onOpenChange(false); useProductUI.getState().setSettingsOpen(true); }}>编辑服务配置</button>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
