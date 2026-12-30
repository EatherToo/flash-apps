import { useEffect, useState } from "react";
import type { ThreadMessageLike } from "@assistant-ui/react";
import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } from "@assistant-ui/react";
import { cloudApi, CloudApiError } from "../infrastructure/cloud-api";
import { messagesForUI } from "../chat/message-adapter";
import type { Message } from "@flash/agent-loop";
import { UserMessage, AssistantMessage } from "../chat/MessageComponents";
import { ExecutionProjectContext } from "../chat/contexts";

interface ObservationFrame {
  cursor: number;
  event: Record<string, unknown>;
}

function assistantText(frames: readonly ObservationFrame[]): string {
  let text = "";
  for (const frame of frames) {
    if (frame.event.type !== "model.delta") continue;
    const delta = frame.event.event as { type?: string; delta?: unknown } | undefined;
    if (delta?.type === "text" && typeof delta.delta === "string") text += delta.delta;
  }
  return text;
}

function commandOutput(frames: readonly ObservationFrame[]): string {
  let output = "";
  for (const frame of frames) {
    if (frame.event.type !== "sandbox.stdout" && frame.event.type !== "sandbox.stderr") continue;
    if (typeof frame.event.text === "string") output += frame.event.text;
  }
  return output;
}

function observationMessages(frames: readonly ObservationFrame[], runId: string, running: boolean): ThreadMessageLike[] {
  const text = assistantText(frames);
  const messages: Message[] = text.trim()
    ? [{ id: `${runId}:assistant`, role: "assistant", content: [{ type: "text", text }] }]
    : [];
  return messagesForUI(messages, "", running);
}

/** Splits an SSE body into frames, keeping the last complete frame in the returned buffer. */
function readFrames(buffer: string): { frames: Array<{ id?: string; event?: string; data?: string }>; rest: string } {
  const frames: Array<{ id?: string; event?: string; data?: string }> = [];
  let index: number;
  let rest = buffer;
  while ((index = rest.indexOf("\n\n")) >= 0) {
    const block = rest.slice(0, index);
    rest = rest.slice(index + 2);
    const frame: { id?: string; event?: string; data?: string } = {};
    for (const line of block.split("\n")) {
      if (line.startsWith("id: ")) frame.id = line.slice(4).trim();
      else if (line.startsWith("event: ")) frame.event = line.slice(7).trim();
      else if (line.startsWith("data: ")) frame.data = line.slice(6);
    }
    if (frame.id !== undefined || frame.event !== undefined || frame.data !== undefined) frames.push(frame);
  }
  return { frames, rest };
}

function storageKey(runId: string): string {
  return `flash.cloud.run.${runId}`;
}

function restoreObservation(runId: string): { frames: ObservationFrame[]; cursor: number } {
  try {
    const raw = sessionStorage.getItem(storageKey(runId));
    if (!raw) return { frames: [], cursor: 0 };
    const parsed = JSON.parse(raw) as { frames?: unknown; cursor?: unknown };
    const frames = Array.isArray(parsed.frames)
      ? parsed.frames.filter((frame): frame is ObservationFrame =>
          Boolean(frame) && typeof frame === "object" &&
          typeof (frame as ObservationFrame).cursor === "number" &&
          typeof (frame as ObservationFrame).event === "object")
      : [];
    return {
      frames,
      cursor: typeof parsed.cursor === "number" && Number.isSafeInteger(parsed.cursor) && parsed.cursor >= 0
        ? parsed.cursor
        : 0,
    };
  } catch {
    return { frames: [], cursor: 0 };
  }
}

function persistObservation(runId: string, frames: readonly ObservationFrame[], cursor: number): void {
  try {
    const bounded = frames.slice(-200);
    sessionStorage.setItem(storageKey(runId), JSON.stringify({ cursor, frames: bounded }));
  } catch {
    // Storage can be unavailable or full; observation still continues in memory.
  }
}

export function CloudRunView({
  projectId,
  runId,
  running,
  onReconciled,
}: {
  projectId?: string;
  runId: string | null;
  running: boolean;
  onReconciled?: () => void;
}) {
  const [frames, setFrames] = useState<ObservationFrame[]>([]);
  const [notice, setNotice] = useState("");
  const [runState, setRunState] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);

  useEffect(() => {
    const restored = runId ? restoreObservation(runId) : { frames: [], cursor: 0 };
    setFrames(restored.frames);
    setNotice("");
    setRunState(null);
    if (!runId) return;
    let active = true;
    let cursor = restored.cursor;
    let latestFrames = restored.frames;
    const controller = new AbortController();
    void (async () => {
      while (active && !controller.signal.aborted) {
        const response = await fetch(cloudApi.observationUrl(runId, cursor), {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          setNotice("无法读取云端执行事件，请刷新重试。");
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let gap = false;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parsed = readFrames(buffer);
            buffer = parsed.rest;
            const received: ObservationFrame[] = [];
            for (const frame of parsed.frames) {
              if (frame.id !== undefined) cursor = Number(frame.id);
              if (frame.event === "gap") gap = true;
              if (frame.event !== "observation" || frame.data === undefined) continue;
              try {
                const event = JSON.parse(frame.data) as Record<string, unknown>;
                received.push({ cursor: Number(frame.id ?? cursor), event });
              } catch {}
            }
            if (received.length > 0 && active) {
              const lastCursor = latestFrames.at(-1)?.cursor ?? 0;
              const merged = [
                ...latestFrames,
                ...received.filter(frame => frame.cursor > lastCursor),
              ];
              latestFrames = merged;
              setFrames(merged);
              persistObservation(runId, latestFrames, cursor);
            }
          }
        } finally {
          reader.releaseLock();
        }
        if (!active) return;
        if (gap) setNotice("部分执行事件已过期，只显示最新的输出。");
        const run = await cloudApi.getRun(runId).catch(() => null);
        if (!run) return;
        setRunState(run.state);
        if (!["running", "accepted", "accepted_pending"].includes(run.state)) {
          persistObservation(runId, latestFrames, cursor);
          if (run.state === "needs_recovery")
            setNotice("上次执行被中断，需要你确认如何处理。");
          else if (run.state !== "settled")
            setNotice(run.state === "cancelled" ? "本次生成已停止。" : "本次生成未正常完成，请检查后重试。");
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    })().catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [runId]);

  async function reconcile(action: "discard" | "mark_failed") {
    if (!runId) return;
    setReconciling(true);
    try {
      const result = await cloudApi.reconcileRun(runId, action);
      setRunState(result.run.state);
      setNotice(action === "discard" ? "已丢弃本次中断的运行。" : "已将本次中断的运行标记为失败。");
      try { sessionStorage.removeItem(storageKey(runId)); } catch {}
      onReconciled?.();
    } catch (caught) {
      setNotice(caught instanceof CloudApiError ? caught.message : "无法处理中断的运行。");
    } finally {
      setReconciling(false);
    }
  }

  const messages = runId ? observationMessages(frames, runId, running) : [];
  const sandboxOutput = commandOutput(frames);
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: message => message,
    isDisabled: true,
    onNew: async () => {},
  });
  return (
    <ExecutionProjectContext.Provider value={projectId}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="conversation-thread">
          <ThreadPrimitive.Viewport className="conversation-log">
            <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
            {sandboxOutput && (
              <pre className="run-command-output" data-testid="run-command-output">{sandboxOutput}</pre>
            )}
            {running && <p className="empty-state" role="status">云端 Agent 正在运行…</p>}
            {notice && <p className="inline-error" role="status">{notice}</p>}
            {runState === "needs_recovery" && (
              <div className="run-reconcile-actions" role="group" aria-label="中断运行处理">
                <button type="button" className="button secondary small" disabled={reconciling} onClick={() => void reconcile("mark_failed")}>
                  标记为失败
                </button>
                <button type="button" className="button secondary small" disabled={reconciling} onClick={() => void reconcile("discard")}>
                  丢弃本次运行
                </button>
              </div>
            )}
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ExecutionProjectContext.Provider>
  );
}
