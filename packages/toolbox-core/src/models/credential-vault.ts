import { invariant } from "@flash/toolbox-contracts";
import { normalizeProviderUrl } from "./endpoint-policy";

export class CredentialVault {
  private values = new Map<string, { baseUrl: string; key: string }>();
  private generations = new Map<string, number>();
  private rejected = new Set<string>();
  private listeners = new Set<() => void>();
  private revision = 0;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.revision;
  generation(providerId: string) { return this.generations.get(providerId) ?? 0; }
  has(providerId: string, baseUrl: string): boolean {
    try { return this.values.get(providerId)?.baseUrl === normalizeProviderUrl(baseUrl); } catch { return false; }
  }
  isRejected(providerId: string, baseUrl: string) { return this.has(providerId, baseUrl) && this.rejected.has(providerId); }
  reject(providerId: string, baseUrl: string, generation: number) {
    if (this.has(providerId, baseUrl) && generation === this.generation(providerId)) { this.rejected.add(providerId); this.changed(); }
  }
  private changed() { this.revision++; for (const listener of this.listeners) listener(); }
  set(providerId: string, baseUrl: string, key: string) {
    invariant(
      key.trim().length > 0 && key.length <= 4096,
      "INVALID_CREDENTIAL",
      "请输入有效的 API Key。",
    );
    this.values.set(providerId, {
      baseUrl: normalizeProviderUrl(baseUrl),
      key: key.trim(),
    });
    this.generations.set(providerId, this.generation(providerId) + 1);
    this.rejected.delete(providerId);
    this.changed();
  }
  get(providerId: string, baseUrl: string): string {
    const entry = this.values.get(providerId);
    invariant(
      entry?.baseUrl === normalizeProviderUrl(baseUrl),
      "CREDENTIAL_REQUIRED",
      "请重新输入该模型服务的 API Key。",
    );
    invariant(!this.rejected.has(providerId), "CREDENTIAL_REJECTED", "服务拒绝了当前 Key，请重新输入。");
    return entry.key;
  }
  clear(providerId?: string) {
    if (providerId) {
      this.values.delete(providerId);
      this.generations.set(providerId, this.generation(providerId) + 1);
      this.rejected.delete(providerId);
    } else {
      for (const id of this.values.keys()) this.generations.set(id, this.generation(id) + 1);
      this.values.clear(); this.rejected.clear();
    }
    this.changed();
  }
}
