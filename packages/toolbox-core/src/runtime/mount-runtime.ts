import { invariant, sha256, ProductError, editorSelectionSchema } from "@flash/toolbox-contracts";
import type { Artifact } from "@flash/toolbox-contracts";
import { ToolboxDatabase } from "../persistence/database";
import { CapabilityBroker } from "./capability-broker";
import { recordRuntimeLoaded } from "../projects/publishing";
import { FileCapabilitySession } from "./file-session";
import type { RuntimeMountOptions } from "./types";
import { ComputationSession } from "./computation-session";
import { sanitizeRepairText } from "../execution/repair-context";
export async function mountRuntime(
  db: ToolboxDatabase,
  options: RuntimeMountOptions,
): Promise<{
  instanceId: string;
  dispose(): void;
  cancelComputations(): void;
  loaded: Promise<void>;
  startSelection(): void;
  stopSelection(): void;
}> {
  const instanceId = crypto.randomUUID(),
    nonce = crypto.randomUUID();
  invariant(options.artifact.runtimeProtocolVersion === 2, "RUNTIME_PROTOCOL", "运行协议不匹配，请使用当前构建重新检查应用。");
  const editorEnabled = options.dataNamespace.startsWith(`preview:${options.artifact.projectId}:`) && !options.readonly;
  let selectionNonce: string | null = null;
  const url = new URL(options.runtimeUrl);
  invariant(
    url.origin !== location.origin,
    "RUNTIME_ORIGIN",
    "应用运行器必须位于独立 origin。",
  );
  invariant(
    url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname)),
    "RUNTIME_ORIGIN",
    "不允许的运行域。",
  );
  url.hash = new URLSearchParams({ nonce }).toString();
  const resources = await Promise.all(
    options.artifact.resources.map(async (resource) => {
      const blob = await db.blobs.get(resource.blobId);
      invariant(blob, "BLOB_MISSING", `资源缺失：${resource.path}`);
      const bytes = new Uint8Array(await blob.data.arrayBuffer());
      invariant(
        (await sha256(bytes)) === resource.blobId,
        "BLOB_CORRUPT",
        "应用资源校验失败。",
      );
      return { path: resource.path, mime: resource.mime, bytes };
    }),
  );
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", options.artifact.manifest.name);
  frame.style.cssText =
    "display:block;width:100%;height:100%;min-height:400px;border:0;background:white";
  const channel = new MessageChannel();
  const files = new FileCapabilitySession({
    pick:
      options.pickFiles ??
      (async () => {
        throw new ProductError(
          "FILE_INTERACTION_REQUIRED",
          "此宿主没有提供文件选择入口。",
        );
      }),
    download:
      options.downloadFile ??
      (async () => {
        throw new ProductError(
          "FILE_INTERACTION_REQUIRED",
          "此宿主没有提供下载入口。",
        );
      }),
  });
  const computations = new ComputationSession(options, instanceId, url);
  const broker = new CapabilityBroker(db, {
    instanceId,
    projectId: options.artifact.projectId,
    namespace: options.dataNamespace,
    capabilities: options.artifact.manifest.capabilities,
    ...(options.readonly ? { readonly: true } : {}),
    handlers: {
      "files.pick": (method, payload, signal) =>
        files.handlePick(method, payload, signal),
      "files.download": (method, payload, signal) =>
        files.handleDownload(method, payload, signal),
      "compute.run": (method, payload, signal) =>
        computations.handle(method, payload, signal),
    },
  });
  let disposed = false,
    settled = false;
  let resolve!: () => void, reject!: (error: Error) => void;
  const loaded = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // Prevent an unhandled rejection if a caller closes before attaching a listener.
  void loaded.catch(() => {});
  const timer = setTimeout(() => fail("应用启动超时。"), 10000);
  function fail(message: string) {
    options.onEvent?.({ type: "error", instanceId, message });
    if (!settled) {
      settled = true;
      clearTimeout(timer);
      reject(new Error(message));
    }
    void db.runtimeChecks.delete(options.artifact.id);
  }
  channel.port1.onmessage = (event) => {
    if (disposed) return;
    const data = event.data;
    if (data?.type === "editor.selection") {
      if (!editorEnabled || !selectionNonce || data.instanceId !== instanceId || data.nonce !== selectionNonce) return;
      const parsed = editorSelectionSchema.safeParse(data);
      if (editorEnabled && selectionNonce && parsed.success && parsed.data.instanceId === instanceId && parsed.data.nonce === selectionNonce) {
        selectionNonce = null;
        const target = parsed.data.payload.target;
        options.onSelection?.({ ...parsed.data.payload, target: { ...target, label: sanitizeRepairText(target.label).slice(0, 160), role: sanitizeRepairText(target.role).slice(0, 80) }, artifactId: options.artifact.id, sourceHash: options.artifact.sourceHash });
      }
      return;
    }
    if (data?.type === "editor.cancelled") {
      if (data.instanceId === instanceId && data.payload?.nonce === selectionNonce) { selectionNonce = null; options.onSelectionCancelled?.(); }
      return;
    }
    if (data?.type === "runtime.escape" && data.instanceId === instanceId) { options.onEscape?.(); return; }
    if (data?.type && data.instanceId === instanceId) {
      if (data.type === "runtime.ready" && data.payload?.nonce === nonce && data.payload.protocol !== 2) {
        fail("运行协议不匹配，请刷新平台和运行壳，使用同一份当前构建。");
        return;
      }
      if (data.type === "runtime.ready" && data.payload?.nonce === nonce && data.payload.protocol === 2) {
        options.onEvent?.({ type: "ready", instanceId });
        channel.port1.postMessage({
          type: "runtime.mount",
          protocol: 2,
          instanceId,
          payload: {
            html: options.artifact.html,
            css: options.artifact.css,
            javascript: options.artifact.javascript,
            resources,
            editor: editorEnabled,
          },
        });
      } else if (data.type === "runtime.loaded") {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          void recordRuntimeLoaded(db, options.artifact.id, instanceId).then(
            () => {
              if (!disposed) {
                options.onEvent?.({ type: "loaded", instanceId });
                resolve();
              }
            },
            (error) => {
              fail(String(error));
              reject(error instanceof Error ? error : new Error(String(error)));
            },
          );
        }
      } else if (data.type === "runtime.error")
        fail(String(data.payload?.message ?? "应用发生异常。").slice(0, 4000));
      else if (data.type === "runtime.log")
        options.onEvent?.({
          type: "log",
          instanceId,
          message: String(data.payload?.message ?? "").slice(0, 2000),
        });
      return;
    }
    void broker.handle(data).then((reply) => {
      if (!disposed) channel.port1.postMessage(reply);
    });
  };
  channel.port1.start();
  frame.addEventListener(
    "load",
    () => {
      if (!disposed)
        frame.contentWindow?.postMessage(
          { type: "flash.runtime.init", protocol: 2, nonce, instanceId },
          "*",
          [channel.port2],
        );
    },
    { once: true },
  );
  frame.src = url.href;
  options.container.append(frame);
  return {
    instanceId,
    loaded,
    startSelection() {
      invariant(editorEnabled && !disposed, "EDITOR_SELECTION_DENIED", "仅当前草稿预览支持位置选取。");
      selectionNonce = crypto.randomUUID();
      channel.port1.postMessage({ type: "editor.select.start", protocol: 2, instanceId, nonce: selectionNonce });
    },
    stopSelection() {
      selectionNonce = null;
      channel.port1.postMessage({ type: "editor.select.stop", protocol: 2, instanceId });
    },
    cancelComputations() {
      computations.cancel();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      selectionNonce = null;
      clearTimeout(timer);
      broker.dispose();
      files.dispose();
      computations.clear();
      channel.port1.postMessage({ type: "runtime.dispose", protocol: 2, instanceId });
      channel.port1.close();
      channel.port2.close();
      frame.remove();
      if (!settled) {
        settled = true;
        reject(new Error("运行实例已关闭。"));
      }
    },
  };
}
