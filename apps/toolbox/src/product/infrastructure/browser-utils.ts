import { modelErrorText } from "@flash/toolbox-core";
import { invariant } from "@flash/toolbox-contracts";

export function errorText(error: unknown) {
  return modelErrorText(error instanceof Error ? error.message : String(error));
}
export function runtimeUrl(): string {
  const url =
    import.meta.env.VITE_APP_RUNTIME_URL ??
    (import.meta.env.DEV ? "http://localhost:5174" : undefined);
  invariant(
    url,
    "RUNTIME_NOT_CONFIGURED",
    "部署尚未配置独立应用运行域 VITE_APP_RUNTIME_URL。",
  );
  return url;
}
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
