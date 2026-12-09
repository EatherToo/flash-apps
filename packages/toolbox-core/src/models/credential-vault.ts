import { invariant } from "@flash/toolbox-contracts";
import { normalizeProviderUrl } from "./endpoint-policy";

export class CredentialVault {
  private values = new Map<string, { baseUrl: string; key: string }>();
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
  }
  get(providerId: string, baseUrl: string): string {
    const entry = this.values.get(providerId);
    invariant(
      entry?.baseUrl === normalizeProviderUrl(baseUrl),
      "CREDENTIAL_REQUIRED",
      "请重新输入该模型服务的 API Key。",
    );
    return entry.key;
  }
  clear(providerId?: string) {
    if (providerId) this.values.delete(providerId);
    else this.values.clear();
  }
}
