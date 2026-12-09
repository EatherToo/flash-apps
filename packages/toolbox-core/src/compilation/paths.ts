import { invariant, safePath } from "@flash/toolbox-contracts";
export const resourceToken = (path: string) =>
  `flash-resource:${encodeURIComponent(path)}`;
export function resolveProjectPath(importer: string, request: string): string {
  invariant(
    !/[\\:%?#\u0000-\u001f]/.test(request) && !request.startsWith("/"),
    "IMPORT_DENIED",
    `不允许的资源路径：${request}`,
  );
  const parts = importer.split("/").slice(0, -1);
  for (const part of request.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      invariant(parts.length, "IMPORT_DENIED", "资源越过了项目根目录。");
      parts.pop();
    } else parts.push(part);
  }
  return safePath(parts.join("/"));
}
