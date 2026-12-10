import { useEffect, useRef, useState } from "react";
import type { ToolboxDatabase } from "@flash/toolbox-core";
import type { Artifact } from "@flash/toolbox-contracts";
import { mountRuntime } from "@flash/toolbox-core";
import { database } from "../infrastructure/app-context";
import { runtimeUrl, errorText } from "../infrastructure/browser-utils";
import { recordDiagnostic } from "@flash/toolbox-core";
import { createRepairContext } from "@flash/toolbox-core";
import type { RepairContext } from "@flash/toolbox-contracts";
import type { SelectionContext } from "@flash/toolbox-contracts";
import { useFileInteraction } from "./useFileInteraction";
import { RuntimeFileDialog } from "./RuntimeFileDialog";
export function AppFrame({
  artifact,
  namespace,
  readonly = false,
  db = database,
  onFailure,
  onLoaded,
  onProblem,
  selectionMode = false,
  onSelection,
  onSelectionEnd,
  onEscape,
}: {
  artifact: Artifact;
  namespace: string;
  readonly?: boolean;
  db?: ToolboxDatabase;
  onFailure?: (message: string) => void;
  onLoaded?: ((instanceId: string) => void) | undefined;
  onProblem?: ((problem: RepairContext) => void) | undefined;
  selectionMode?: boolean;
  onSelection?: ((selection: SelectionContext) => void) | undefined;
  onSelectionEnd?: (() => void) | undefined;
  onEscape?: (() => void) | undefined;
}) {
  const container = useRef<HTMLDivElement>(null),
    [failure, setFailure] = useState(""),
    [loading, setLoading] = useState(true),
    [reload, setReload] = useState(0);
  const [computing, setComputing] = useState(false),
    activeInstance = useRef<Awaited<ReturnType<typeof mountRuntime>> | null>(
      null,
    );
  const { ask, prompt, fileInput, downloadUrl } = useFileInteraction();
  const failureCallback = useRef(onFailure);
  failureCallback.current = onFailure;
  const loadedCallback = useRef(onLoaded);
  loadedCallback.current = onLoaded;
  const problemCallback = useRef(onProblem);
  problemCallback.current = onProblem;
  const selectionCallbacks = useRef({ onSelection, onSelectionEnd, onEscape });
  selectionCallbacks.current = { onSelection, onSelectionEnd, onEscape };
  useEffect(() => {
    if (loading) return;
    if (selectionMode) activeInstance.current?.startSelection();
    else activeInstance.current?.stopSelection();
    return () => activeInstance.current?.stopSelection();
  }, [selectionMode, loading]);
  useEffect(() => {
    const startedAt = performance.now();
    const diagnostic = (
      event: "runtime_failed" | "runtime_loaded",
      code: string,
    ) => {
      void recordDiagnostic(db, {
        event,
        code,
        projectId: artifact.projectId,
        durationMs: performance.now() - startedAt,
      }).catch(() => {});
    };
    let closed = false,
      instance: Awaited<ReturnType<typeof mountRuntime>> | undefined;
    setLoading(true);
    setFailure("");
    failureCallback.current?.("");
    setComputing(false);
    void mountRuntime(db, {
      container: container.current!,
      runtimeUrl: runtimeUrl(),
      artifact,
      dataNamespace: namespace,
      readonly,
      onSelection: (value) => { selectionCallbacks.current.onSelection?.(value); selectionCallbacks.current.onSelectionEnd?.(); },
      onSelectionCancelled: () => selectionCallbacks.current.onSelectionEnd?.(),
      onEscape: () => selectionCallbacks.current.onEscape?.(),
      pickFiles: async (options, signal) =>
        (await ask({ type: "pick", options }, signal)) ?? [],
      downloadFile: async (blob, name, signal) => {
        await ask({ type: "download", blob, name }, signal);
      },
      onEvent: (event) => {
        if (closed) return;
        if (event.type === "error") {
          diagnostic("runtime_failed", "RUNTIME_ERROR");
          setFailure(event.message ?? "应用发生错误。");
          failureCallback.current?.(event.message ?? "应用发生错误。");
          setLoading(false);
          void createRepairContext({ projectId: artifact.projectId, artifactId: artifact.id, sourceHash: artifact.sourceHash, kind: "runtime", message: event.message ?? "应用发生错误。", ...(instance ? { instanceId: instance.instanceId } : {}) })
            .then((problem) => { if (!closed) problemCallback.current?.(problem); });
        }
        if (event.type === "loaded") {
          setLoading(false);
          loadedCallback.current?.(event.instanceId);
          diagnostic("runtime_loaded", "RUNTIME_LOADED");
        }
        if (event.type === "compute-started") setComputing(true);
        if (event.type === "compute-ended") setComputing(false);
      },
    })
      .then((result) => {
        instance = result;
        if (closed) result.dispose();
        else {
          activeInstance.current = result;
          return result.loaded;
        }
      })
      .catch((error) => {
        if (!closed) {
          diagnostic("runtime_failed", "RUNTIME_START_FAILED");
          setFailure(
            navigator.onLine
              ? errorText(error)
              : "当前离线，浏览器未能加载独立运行壳。即使已准备运行域缓存，跨站存储限制仍可能阻止应用启动。请联网后点击“重新加载”；本机应用和数据仍保留。",
          );
          setLoading(false);
          failureCallback.current?.(errorText(error));
          void createRepairContext({ projectId: artifact.projectId, artifactId: artifact.id, sourceHash: artifact.sourceHash, kind: navigator.onLine ? "platform" : "offline", message: errorText(error) })
            .then((problem) => { if (!closed) problemCallback.current?.(problem); });
        }
      });
    return () => {
      closed = true;
      instance?.dispose();
      if (activeInstance.current?.instanceId === instance?.instanceId)
        activeInstance.current = null;
    };
  }, [artifact.id, namespace, readonly, reload, db]);
  return (
    <div className="live-app-frame">
      {loading && (
        <div className="runtime-loading" role="status">
          正在加载应用…
        </div>
      )}
      {computing && (
        <div className="runtime-loading">
          正在计算…{" "}
          <button
            className="button secondary small"
            onClick={() => activeInstance.current?.cancelComputations()}
          >
            停止计算
          </button>
        </div>
      )}
      {failure && (
        <div className="runtime-failure" role="alert">
          <p>{failure}</p>
          <button
            className="button secondary small"
            onClick={() => setReload((n) => n + 1)}
          >
            重新加载
          </button>
        </div>
      )}
      <div ref={container} className="runtime-container" />
      <RuntimeFileDialog
        prompt={prompt}
        fileInput={fileInput}
        downloadUrl={downloadUrl}
      />
    </div>
  );
}
