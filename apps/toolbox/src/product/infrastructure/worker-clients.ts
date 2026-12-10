import { createWorkerClient } from "@flash/agent-loop/browser";
import type { RemoteSession } from "@flash/agent-loop/browser";
import type { EditorLease } from "@flash/toolbox-core";
import type { InputDraft, Artifact } from "@flash/toolbox-contracts";
import { invariant, ProductError } from "@flash/toolbox-contracts";
import { wrap, releaseProxy } from "comlink";
import type { ArtifactWorker } from "../workers/artifact.worker";
import type { BackupWorker } from "../workers/backup.worker";
import { database, credentials } from "./app-context";
import { leaseRef } from "./worker-contracts";
import type { Selection } from "./worker-contracts";
const providerConnections = new Map<string, Set<() => Promise<void>>>();
export async function forgetProviderCredentials(providerId: string) {
  const connections = [...(providerConnections.get(providerId) ?? [])];
  credentials.clear(providerId);
  const results = await Promise.allSettled(connections.map((close) => close()));
  const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
  if (errors.length) throw new AggregateError(errors, "本页 Key 已忘记，部分生成连接关闭失败，请检查会话状态。");
}

export async function exportProjectBackup(
  projectId: string,
  includeAppData: boolean,
) {
  const worker = new Worker(
    new URL("../workers/backup.worker.ts", import.meta.url),
    { type: "module" },
  );
  const api = wrap<BackupWorker>(worker);
  try {
    return await api.exportProject(
      database.name,
      crypto.randomUUID(),
      projectId,
      includeAppData,
    );
  } finally {
    api[releaseProxy]();
    worker.terminate();
  }
}
export function createArtifactClient(lease: EditorLease) {
  const worker = new Worker(
    new URL("../workers/artifact.worker.ts", import.meta.url),
    { type: "module" },
  );
  const remote = wrap<ArtifactWorker>(worker);
  let job: string | undefined,
    closed = false;
  return {
    async prepare(): Promise<Artifact> {
      invariant(!closed, "WORKER_CLOSED", "产物准备器已关闭。");
      if (job) await remote.cancel(job);
      job = crypto.randomUUID();
      return remote.prepare(database.name, leaseRef(lease), job);
    },
    close() {
      if (closed) return;
      closed = true;
      remote[releaseProxy]();
      worker.terminate();
    },
  };
}
export async function connectAgent(lease: EditorLease, selection: Selection, signal: AbortSignal) {
  signal.throwIfAborted();
  const credentialGeneration = credentials.generation(selection.provider.id);
  const key = credentials.get(
    selection.provider.id,
    selection.provider.baseUrl,
  );
  const worker = new Worker(
    new URL("../workers/agent.worker.ts", import.meta.url),
    { type: "module" },
  );
  const client = createWorkerClient(worker);
  const group = providerConnections.get(selection.provider.id) ?? new Set<() => Promise<void>>();
  let remote: RemoteSession | undefined;
  let closing: Promise<void> | undefined;
  const credentialsMatch = () =>
    credentials.generation(selection.provider.id) === credentialGeneration &&
    credentials.has(selection.provider.id, selection.provider.baseUrl) &&
    !credentials.isRejected(selection.provider.id, selection.provider.baseUrl);
  const close = () => {
    closing ??= Promise.resolve().then(async () => {
      try { await remote?.close(); }
      finally {
        signal.removeEventListener("abort", onAbort);
        client.close();
        worker.terminate();
        group.delete(close);
        if (!group.size && providerConnections.get(selection.provider.id) === group)
          providerConnections.delete(selection.provider.id);
      }
    });
    return closing;
  };
  const onAbort = () => { void close().catch(() => {}); };
  // Register before the first asynchronous initialization boundary: forgetting
  // credentials must also terminate Workers whose session ID is not known yet.
  group.add(close);
  providerConnections.set(selection.provider.id, group);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    signal.throwIfAborted();
    const session = await client.createSession({
      databaseName: database.name,
      lease: {
        projectId: lease.projectId,
        owner: lease.owner,
        epoch: lease.epoch,
      },
      providerId: selection.provider.id,
      modelId: selection.model.id,
      apiKey: key,
    });
    remote = session;
    invariant(!signal.aborted && !closing && credentialsMatch(), "CREDENTIAL_CHANGED", "连接创建已取消或凭据已变化，本次未发送，请确认后再次发送。");
    return {
      remote: session,
      credentialGeneration,
      isClosed: () => closing !== undefined,
      isCurrent: () => !signal.aborted && !closing && credentialsMatch(),
      async send(input: InputDraft) {
        invariant(!signal.aborted && !closing, "WORKER_CLOSED", "生成连接已关闭，请重新连接。");
        invariant(credentialsMatch(), "CREDENTIAL_CHANGED", "模型凭据已变化，本次未发送，请确认后再次发送。");
        return session.start({ clientRequestId: input.id, text: input.text });
      },
      close,
    };
  } catch (error) {
    const cancelled = closing !== undefined;
    await close().catch(() => {});
    if (signal.aborted)
      throw new ProductError("CONNECTION_CANCELLED", "编辑器生命周期已结束，本次未发送。");
    if (cancelled)
      throw new ProductError("CREDENTIAL_CHANGED", "连接创建已取消，本次未发送，请确认 Key 后再次发送。");
    throw error;
  }
}
