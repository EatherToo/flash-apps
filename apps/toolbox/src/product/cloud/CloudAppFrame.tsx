import { useEffect, useMemo, useRef, useState } from "react";
import { cloudApi, CloudApiError } from "../infrastructure/cloud-api";
import type { CloudReleaseArtifact, CloudRevisionFile } from "../infrastructure/cloud-api";

const BRIDGE_SCRIPT = (computeModules: Record<string, string>, capabilities: readonly string[]) => `(() => {
  "use strict";
  const computeModules = ${JSON.stringify(computeModules)};
  const allowedCapabilities = new Set(${JSON.stringify(capabilities)});
  const pending = new Map();
  const send = (message) => parent.postMessage(message, "*");
  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const data = event.data;
    if (!data || data.protocol !== 2 || data.type !== "flash.reply") return;
    const entry = pending.get(data.requestId);
    if (!entry) return;
    pending.delete(data.requestId);
    clearTimeout(entry.timer);
    if (data.ok) entry.resolve(data.value);
    else {
      const error = new Error((data.error && data.error.message) || "能力请求失败");
      error.code = data.error && data.error.code;
      entry.reject(error);
    }
  });
  const rpc = (capability, method, payload) => {
    if (pending.size >= 4) return Promise.reject(new Error("并发请求过多"));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error("能力请求超时")); }, 30000);
      pending.set(requestId, { resolve, reject, timer });
      send({ protocol: 2, type: "flash.rpc", requestId, capability, method, payload });
    });
  };
  const operations = new Map();
  let activeCompute = 0;
  const computeRun = async (input) => {
    const entry = input && input.entry;
    const args = input && input.args;
    const operationId = input && input.operationId;
    if (typeof entry !== "string" || typeof operationId !== "string" || !operationId || operationId.length > 200)
      throw new Error("计算参数无效。");
    if (!Object.prototype.hasOwnProperty.call(computeModules, entry))
      throw new Error("此产物没有该计算模块。");
    const fingerprint = JSON.stringify([entry, args, operationId]);
    const previous = operations.get(operationId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new Error("相同计算 ID 的参数不同。");
      return previous.result;
    }
    if (activeCompute > 0) throw new Error("当前已有计算任务。");
    activeCompute++;
    const result = (async () => {
      try {
        const runner = new Function(
          "args",
          computeModules[entry] + "\\nreturn __flashCompute && typeof __flashCompute.run === 'function' ? __flashCompute.run(args) : undefined;",
        );
        return await Promise.race([
          Promise.resolve(runner(args)),
          new Promise((_, reject) => setTimeout(() => reject(new Error("计算超时。")), 10000)),
        ]);
      } finally {
        activeCompute--;
      }
    })();
    operations.set(operationId, { fingerprint, result });
    return result;
  };
  const capabilityError = (code, message) => {
    const error = new Error(message);
    error.code = code;
    return error;
  };
  const requireCapability = (capability) => {
    if (!allowedCapabilities.has(capability))
      throw capabilityError("CAPABILITY_DENIED", "应用未获准执行此操作。");
  };
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
  const MAX_FILES = 20;
  const fileMap = new Map();
  let picking = false;
  const acceptPattern = /^(\\.[a-zA-Z0-9]+|[\\w.+-]+\\/[\\w.*+-]+)$/;
  const mimePattern = /^[\\w.+-]+\\/[\\w.+-]+$/;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const safeName = (name) => String(name).replace(/[\\\\/\\u0000-\\u001f\\u007f]/g, "_").slice(0, 200) || "output.bin";
  const usageBytes = () => {
    let total = 0;
    for (const row of fileMap.values()) total += row.blob.size;
    return total;
  };
  const readBytes = (bytes) => {
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
    if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    throw capabilityError("INVALID_PAYLOAD", "导出文件参数无效。");
  };
  const pickFiles = async (raw) => {
    requireCapability("files.pick");
    const input = raw && typeof raw === "object" ? raw : {};
    const accept = Array.isArray(input.accept) ? input.accept : null;
    if (!accept || accept.length > 20 || !accept.every((item) => typeof item === "string" && item.length <= 100 && acceptPattern.test(item)))
      throw capabilityError("INVALID_PAYLOAD", "文件选择参数无效。");
    if (typeof input.multiple !== "boolean")
      throw capabilityError("INVALID_PAYLOAD", "文件选择参数无效。");
    if (picking) throw capabilityError("FILE_PICK_BUSY", "已有文件选择请求，请先完成或取消。");
    picking = true;
    const element = document.createElement("input");
    element.type = "file";
    element.accept = accept.join(",");
    element.multiple = input.multiple;
    element.style.display = "none";
    try {
      const selected = await new Promise((resolve) => {
        let settled = false;
        const finish = (files) => {
          if (settled) return;
          settled = true;
          removeEventListener("focus", onFocus);
          clearTimeout(timer);
          resolve(files);
        };
        const onFocus = () => setTimeout(() => finish([]), 400);
        const timer = setTimeout(() => finish([]), 120000);
        element.addEventListener("change", () => finish(Array.from(element.files || [])));
        element.addEventListener("cancel", () => finish([]));
        addEventListener("focus", onFocus, { once: true });
        document.body.appendChild(element);
        element.click();
      });
      if (!input.multiple && selected.length > 1)
        throw capabilityError("FILE_LIMIT", "本次只允许选择一个文件。");
      if (selected.length > MAX_FILES || selected.some((file) => file.size > MAX_FILE_BYTES))
        throw capabilityError("FILE_QUOTA", "最多选择 20 个文件，每个不超过 20MiB。");
      const added = selected.reduce((sum, file) => sum + file.size, 0);
      if (usageBytes() + added > MAX_TOTAL_BYTES)
        throw capabilityError("FILE_QUOTA", "运行实例临时文件超过 50MiB。");
      return selected.map((file) => {
        const handle = crypto.randomUUID();
        fileMap.set(handle, { blob: file, name: file.name, output: false });
        return { handle, name: file.name, size: file.size, mime: file.type };
      });
    } finally {
      picking = false;
      element.remove();
    }
  };
  const readFile = async (raw) => {
    requireCapability("files.pick");
    const handle = raw && typeof raw === "object" ? raw.handle : null;
    if (typeof handle !== "string" || !uuidPattern.test(handle))
      throw capabilityError("INVALID_PAYLOAD", "文件读取参数无效。");
    const row = fileMap.get(handle);
    if (!row) throw capabilityError("FILE_HANDLE_INVALID", "文件句柄不存在或已失效。");
    return await row.blob.arrayBuffer();
  };
  const createOutput = async (raw) => {
    requireCapability("files.download");
    const input = raw && typeof raw === "object" ? raw : {};
    if (typeof input.suggestedName !== "string" || input.suggestedName.length < 1 || input.suggestedName.length > 200)
      throw capabilityError("INVALID_PAYLOAD", "导出文件参数无效。");
    if (typeof input.mime !== "string" || input.mime.length > 100 || !mimePattern.test(input.mime))
      throw capabilityError("INVALID_PAYLOAD", "导出文件参数无效。");
    const bytes = readBytes(input.bytes);
    if (bytes.byteLength > MAX_FILE_BYTES || usageBytes() + bytes.byteLength > MAX_TOTAL_BYTES)
      throw capabilityError("FILE_QUOTA", "导出文件超过运行实例预算。");
    const handle = crypto.randomUUID();
    fileMap.set(handle, {
      blob: new Blob([bytes], { type: input.mime }),
      name: safeName(input.suggestedName),
      output: true,
    });
    return { handle };
  };
  const downloadFile = async (raw) => {
    requireCapability("files.download");
    const input = raw && typeof raw === "object" ? raw : {};
    if (typeof input.handle !== "string" || !uuidPattern.test(input.handle))
      throw capabilityError("INVALID_PAYLOAD", "下载参数无效。");
    if (typeof input.suggestedName !== "string" || input.suggestedName.length < 1 || input.suggestedName.length > 200)
      throw capabilityError("INVALID_PAYLOAD", "下载参数无效。");
    const row = fileMap.get(input.handle);
    if (!row || !row.output)
      throw capabilityError("FILE_HANDLE_INVALID", "请先生成输出文件，不能直接下载输入句柄。");
    await rpc("files.download", "download", {
      suggestedName: safeName(input.suggestedName),
      mime: row.blob.type || "application/octet-stream",
      bytes: await row.blob.arrayBuffer(),
    });
    return null;
  };
  const flash = Object.freeze({
    data: Object.freeze({
      get: (key) => rpc("appData.read", "get", { key }),
      list: (options) => rpc("appData.read", "list", options || {}),
      set: (input) => rpc("appData.write", "set", input),
      remove: (input) => rpc("appData.write", "remove", input),
    }),
    files: Object.freeze({
      pick: (options) => pickFiles(options),
      read: (handle) => readFile({ handle }),
      createOutput: (input) => createOutput(input),
      download: (input) => downloadFile(input),
    }),
    compute: Object.freeze({ run: (input) => computeRun(input) }),
  });
  Object.defineProperty(globalThis, "flash", { value: flash, writable: false, configurable: false });
})();`;

const CAPABILITY_METHODS: Record<string, readonly string[]> = {
  "appData.read": ["get", "list"],
  "appData.write": ["set", "remove"],
  "files.pick": ["pick", "read"],
  "files.download": ["createOutput", "download"],
};

function escapeStyle(css: string): string {
  return css.replaceAll(/<\/style/gi, "<\\/style");
}

function escapeScript(source: string): string {
  return source.replaceAll(/<\/script/gi, "<\\/script");
}

function injectDocument(
  html: string,
  css: string,
  javascript: string,
  computeModules: Record<string, string>,
  capabilities: readonly string[],
): string {
  const csp = "default-src 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const headInjection =
    `<meta http-equiv="Content-Security-Policy" content="${csp}"><style>${escapeStyle(css)}</style>`;
  const bodyInjection =
    `<script>${escapeScript(BRIDGE_SCRIPT(computeModules, capabilities))}</script><script type="module">${escapeScript(javascript)}</script>`;
  let document = html;
  if (/<\/head>/i.test(document)) document = document.replace(/<\/head>/i, `${headInjection}</head>`);
  else document = `${headInjection}${document}`;
  if (/<\/body>/i.test(document)) document = document.replace(/<\/body>/i, `${bodyInjection}</body>`);
  else document = `${document}${bodyInjection}`;
  return document;
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${mime};base64,${btoa(binary)}`;
}

async function buildSourceDocument(
  projectId: string,
  artifact: CloudReleaseArtifact,
  files: readonly CloudRevisionFile[],
): Promise<string> {
  let html = artifact.html;
  let css = artifact.css;
  let javascript = artifact.javascript;
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const resource of artifact.resources) {
    const file = byPath.get(resource.path);
    if (!file) continue;
    const dataUrl = bytesToDataUrl(
      await cloudApi.blobBytes(projectId, file.blob),
      file.blob.contentType,
    );
    const token = `flash-resource:${encodeURIComponent(resource.path)}`;
    html = html.replaceAll(token, dataUrl);
    css = css.replaceAll(token, dataUrl);
    javascript = javascript.replaceAll(token, dataUrl);
  }
  return injectDocument(
    html,
    css,
    javascript,
    artifact.computeModules ?? {},
    artifact.manifest.capabilities,
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof CloudApiError) return error.message;
  return error instanceof Error ? error.message : "能力调用失败";
}

export function CloudAppFrame({
  projectId,
  artifact,
  files,
  scope,
  generation,
  title,
}: {
  projectId: string;
  artifact: CloudReleaseArtifact;
  files: readonly CloudRevisionFile[];
  scope: "preview" | "production";
  generation: string;
  title?: string;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [sourceDocument, setSourceDocument] = useState("");
  const [failure, setFailure] = useState("");
  const capabilities = useMemo(() => new Set(artifact.manifest.capabilities), [artifact]);

  useEffect(() => {
    let cancelled = false;
    setSourceDocument("");
    setFailure("");
    void buildSourceDocument(projectId, artifact, files)
      .then((document) => {
        if (!cancelled) setSourceDocument(document);
      })
      .catch((error) => {
        if (!cancelled) setFailure(errorMessage(error));
      });
    return () => { cancelled = true; };
  }, [projectId, artifact, files]);

  useEffect(() => {
    async function handleMessage(event: MessageEvent) {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as {
        protocol?: unknown;
        type?: unknown;
        requestId?: unknown;
        capability?: unknown;
        method?: unknown;
        payload?: unknown;
      } | null;
      if (!data || data.protocol !== 2 || data.type !== "flash.rpc") return;
      const requestId = typeof data.requestId === "string" ? data.requestId.slice(0, 100) : "";
      const reply = (body: { ok: boolean; value?: unknown; error?: { code: string; message: string } }) => {
        iframeRef.current?.contentWindow?.postMessage(
          { protocol: 2, type: "flash.reply", requestId, ...body },
          "*",
        );
      };
      try {
        const capability = typeof data.capability === "string" ? data.capability : "";
        const method = typeof data.method === "string" ? data.method : "";
        const allowedMethods = CAPABILITY_METHODS[capability];
        if (!capabilities.has(capability) || !allowedMethods?.includes(method)) {
          reply({ ok: false, error: { code: "CAPABILITY_DENIED", message: "应用未获准执行此操作。" } });
          return;
        }
        const payload = (data.payload && typeof data.payload === "object" ? data.payload : {}) as Record<string, unknown>;
        if (capability === "appData.read" && method === "get") {
          const key = String(payload.key ?? "");
          const result = await cloudApi.getAppData(projectId, scope, generation, key);
          reply({ ok: true, value: result.record });
          return;
        }
        if (capability === "appData.read" && method === "list") {
          const result = await cloudApi.listAppData(projectId, scope, generation, {
            ...(typeof payload.prefix === "string" ? { prefix: payload.prefix } : {}),
            ...(typeof payload.cursor === "string" ? { cursor: payload.cursor } : {}),
            ...(typeof payload.limit === "number" ? { limit: payload.limit } : {}),
          });
          reply({ ok: true, value: result });
          return;
        }
        if (capability === "appData.write" && method === "set") {
          const result = await cloudApi.setAppData(projectId, scope, generation, {
            key: String(payload.key ?? ""),
            value: payload.value,
            expectedRevision: typeof payload.expectedRevision === "number" ? payload.expectedRevision : null,
            operationId: String(payload.operationId ?? ""),
          });
          reply({ ok: true, value: result });
          return;
        }
        if (capability === "appData.write" && method === "remove") {
          await cloudApi.removeAppData(projectId, scope, generation, {
            key: String(payload.key ?? ""),
            expectedRevision: Number(payload.expectedRevision),
            operationId: String(payload.operationId ?? ""),
          });
          reply({ ok: true, value: null });
          return;
        }
        if (capability === "files.download" && method === "download") {
          const name = String(payload.suggestedName ?? "output.bin")
            .replaceAll(/[\\/\u0000-\u001f\u007f]/g, "_")
            .slice(0, 200) || "output.bin";
          const mime = typeof payload.mime === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(payload.mime)
            ? payload.mime
            : "application/octet-stream";
          const bytes = payload.bytes;
          if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > 20 * 1024 * 1024) {
            reply({ ok: false, error: { code: "INVALID_PAYLOAD", message: "下载文件参数无效。" } });
            return;
          }
          const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = name;
          anchor.style.display = "none";
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          reply({ ok: true, value: null });
          return;
        }
        reply({ ok: false, error: { code: "CAPABILITY_UNAVAILABLE", message: "当前宿主未启用此能力。" } });
      } catch (error) {
        reply({
          ok: false,
          error: {
            code: error instanceof CloudApiError ? error.code : "CAPABILITY_ERROR",
            message: errorMessage(error),
          },
        });
      }
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [capabilities, projectId, scope, generation]);

  if (failure) return <p className="inline-error" role="alert">{failure}</p>;
  if (!sourceDocument) return <p className="empty-state" role="status">正在加载应用预览…</p>;
  return (
    <iframe
      ref={iframeRef}
      className="cloud-app-frame"
      title={title ?? "应用预览"}
      sandbox="allow-scripts allow-forms"
      srcDoc={sourceDocument}
    />
  );
}
