// This is the only trusted script in the runtime document. It is hash-pinned.
(() => {
  "use strict";
  const nonce = new URLSearchParams(location.hash.slice(1)).get("nonce");
  const pending = new Map();
  const resources = new Set();
  let port,
    instanceId,
    destroyed = false;
  let scriptUrl;
  const emit = (type, payload) => {
    if (!destroyed && port) port.postMessage({ type, instanceId, payload });
  };
  const sanitizeError = (value) =>
    String(value instanceof Error ? value.message : value).slice(0, 4000);
  const rpc = (capability, method, payload) => {
    if (destroyed) return Promise.reject(new Error("Runtime disposed"));
    if (pending.size >= 4)
      return Promise.reject(new Error("Too many concurrent requests"));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("Capability request timed out"));
      }, 30000);
      pending.set(requestId, { resolve, reject, timer });
      port.postMessage({
        protocol: 2,
        instanceId,
        requestId,
        capability,
        method,
        payload,
      });
    });
  };
  const flash = Object.freeze({
    data: Object.freeze({
      get: (key) => rpc("appData.read", "get", { key }),
      list: (options) => rpc("appData.read", "list", options),
      set: (input) => rpc("appData.write", "set", input),
      remove: (input) => rpc("appData.write", "remove", input),
    }),
    files: Object.freeze({
      pick: (options) => rpc("files.pick", "pick", options),
      read: (handle) => rpc("files.pick", "read", { handle }),
      createOutput: (input) => rpc("files.download", "createOutput", input),
      download: (input) => rpc("files.download", "download", input),
    }),
    compute: Object.freeze({
      run: (input) => rpc("compute.run", "run", input),
    }),
  });
  Object.defineProperty(globalThis, "flash", {
    value: flash,
    writable: false,
    configurable: false,
  });
  addEventListener("error", (event) =>
    emit("runtime.error", {
      message: sanitizeError(event.message || "Application failed"),
    }),
  );
  addEventListener("unhandledrejection", (event) =>
    emit("runtime.error", { message: sanitizeError(event.reason) }),
  );
  const log = console.log.bind(console);
  let logCount = 0;
  console.log = (...values) => {
    log(...values);
    if (++logCount <= 100)
      emit("runtime.log", {
        message: values.map(sanitizeError).join(" ").slice(0, 2000),
      });
  };
  const cleanup = () => {
    stopSelection();
    destroyed = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Runtime disposed"));
    }
    pending.clear();
    for (const url of resources) URL.revokeObjectURL(url);
    if (scriptUrl) URL.revokeObjectURL(scriptUrl);
    port?.close();
  };
  let editorEnabled = false, selectionNonce = null, selectionOverlay = null;
  const stopSelection = () => {
    selectionNonce = null;
    selectionOverlay?.remove(); selectionOverlay = null;
    removeEventListener("pointerover", hoverSelection, true);
    removeEventListener("click", chooseSelection, true);
    removeEventListener("keydown", cancelSelection, true);
  };
  const hoverSelection = (event) => {
    if (!selectionNonce || !(event.target instanceof Element)) return;
    const rect = event.target.getBoundingClientRect();
    if (!selectionOverlay) {
      selectionOverlay = document.createElement("div");
      selectionOverlay.style.cssText = "position:fixed;pointer-events:none;border:2px solid #6762d9;background:#6762d918;z-index:2147483647;";
      document.documentElement.append(selectionOverlay);
    }
    Object.assign(selectionOverlay.style, { left: `${Math.max(0, rect.x)}px`, top: `${Math.max(0, rect.y)}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  };
  const chooseSelection = (event) => {
    if (!selectionNonce || !(event.target instanceof Element)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const element = event.target;
    if (element.closest("input[type=password],[autocomplete=current-password],[autocomplete=new-password]")) return;
    const rect = element.getBoundingClientRect();
    const payload = {
      viewport: { width: innerWidth, height: innerHeight },
      target: { tag: element.tagName.toLowerCase().slice(0, 40), role: (element.getAttribute("role") || "").slice(0, 80), label: (element.getAttribute("aria-label") || "").slice(0, 160) },
      bounds: { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.max(0, rect.width), height: Math.max(0, rect.height) },
    };
    port.postMessage({ protocol: 2, type: "editor.selection", instanceId, nonce: selectionNonce, payload });
    stopSelection();
  };
  const cancelSelection = (event) => {
    if (event.key !== "Escape" || !selectionNonce) return;
    event.preventDefault(); event.stopImmediatePropagation();
    emit("editor.cancelled", { nonce: selectionNonce }); stopSelection();
  };
  addEventListener("keydown", (event) => { if (event.key === "Escape" && !selectionNonce) emit("runtime.escape", null); });
  addEventListener("pagehide", cleanup);
  async function mount(payload) {
    editorEnabled = payload?.editor === true;
    if (
      !payload ||
      typeof payload.html !== "string" ||
      typeof payload.css !== "string" ||
      typeof payload.javascript !== "string"
    )
      throw new Error("Invalid artifact");
    if (
      payload.html.length + payload.css.length + payload.javascript.length >
      20 * 1024 * 1024
    )
      throw new Error("Artifact too large");
    const mapping = new Map();
    for (const resource of payload.resources || []) {
      const url = URL.createObjectURL(
        new Blob([resource.bytes], { type: resource.mime }),
      );
      resources.add(url);
      mapping.set(`flash-resource:${encodeURIComponent(resource.path)}`, url);
    }
    const replace = (source) =>
      source.replace(/flash-resource:[a-zA-Z0-9%._~-]+/g, (token) => {
        const url = mapping.get(token);
        if (!url) throw new Error("Missing artifact resource");
        return url;
      });
    const policy = document
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.cloneNode(true);
    document.documentElement.innerHTML = replace(payload.html);
    if (policy) document.head.prepend(policy);
    const style = document.createElement("style");
    style.textContent = replace(payload.css);
    document.head.append(style);
    scriptUrl = URL.createObjectURL(
      new Blob([replace(payload.javascript)], { type: "text/javascript" }),
    );
    const script = document.createElement("script");
    script.type = "module";
    script.src = scriptUrl;
    script.onload = () => emit("runtime.loaded", null);
    script.onerror = () =>
      emit("runtime.error", {
        message: "Application JavaScript could not load",
      });
    document.body.append(script);
  }
  addEventListener("message", function initialize(event) {
    if (
      event.source !== parent ||
      event.data?.type !== "flash.runtime.init" ||
      event.data.protocol !== 2 ||
      event.data.nonce !== nonce ||
      event.ports.length !== 1 ||
      typeof event.data.instanceId !== "string"
    )
      return;
    removeEventListener("message", initialize);
    instanceId = event.data.instanceId;
    port = event.ports[0];
    let mounted = false;
    port.onmessage = (event) => {
      if (destroyed) return;
      const data = event.data;
      if (data?.type === "editor.select.start") {
        if (editorEnabled && data.protocol === 2 && data.instanceId === instanceId && typeof data.nonce === "string" && /^[a-f0-9-]{36}$/.test(data.nonce)) {
          stopSelection(); selectionNonce = data.nonce;
          addEventListener("pointerover", hoverSelection, true);
          addEventListener("click", chooseSelection, true);
          addEventListener("keydown", cancelSelection, true);
        }
        return;
      }
      if (data?.type === "editor.select.stop" && data.protocol === 2 && data.instanceId === instanceId) { stopSelection(); return; }
      if (data?.type === "runtime.mount" && data.protocol === 2 && data.instanceId === instanceId && !mounted) {
        mounted = true;
        void mount(data.payload).catch((error) =>
          emit("runtime.error", { message: sanitizeError(error) }),
        );
        return;
      }
      if (data?.type === "runtime.dispose" && data.protocol === 2 && data.instanceId === instanceId) {
        cleanup();
        return;
      }
      if (data?.protocol !== 2 || typeof data.requestId !== "string") return;
      const request = pending.get(data.requestId);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(data.requestId);
      if (data.ok) request.resolve(data.value);
      else
        request.reject(
          Object.assign(new Error(data.error?.message || "Capability denied"), {
            code: data.error?.code,
          }),
        );
    };
    port.start();
    emit("runtime.ready", { nonce, protocol: 2 });
  });
})();
