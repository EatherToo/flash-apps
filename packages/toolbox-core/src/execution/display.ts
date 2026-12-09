import { safePath } from "@flash/toolbox-contracts";
import type { JsonValue } from "@flash/agent-loop";

export function displayValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[内容过深]";
  if (typeof value === "string")
    return (
      value
        .replace(/\bsk-[a-zA-Z0-9_-]{12,}\b/g, "[已隐藏凭据]")
        .slice(0, 32000) + (value.length > 32000 ? "\n…（内容已截断）" : "")
    );
  if (Array.isArray(value))
    return value.slice(0, 40).map((item) => displayValue(item, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 80)
        .map(([key, value]) => [
          key,
          /api.?key|authorization|password|secret|encrypted_content/i.test(key)
            ? "[已隐藏]"
            : displayValue(value, depth + 1),
        ]),
    );
  return value;
}
export const describe = (value: unknown) =>
  JSON.stringify(displayValue(value), null, 2)?.slice(0, 32000) ?? "";
export function outputText(value: JsonValue | undefined): string {
  if (typeof value !== "string") return describe(value);
  try {
    return describe(JSON.parse(value));
  } catch {
    return String(displayValue(value));
  }
}
export function filePaths(value: unknown): string[] {
  const input =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const paths = [
    ...(Array.isArray(input.paths) ? input.paths : []),
    ...(Array.isArray(input.files)
      ? input.files.map((file) => file?.path)
      : []),
    ...(typeof input.path === "string" ? [input.path] : []),
  ];
  return [
    ...new Set(
      paths.filter((path): path is string => {
        if (typeof path !== "string") return false;
        try {
          safePath(path);
          return true;
        } catch {
          return false;
        }
      }),
    ),
  ].slice(0, 20);
}
