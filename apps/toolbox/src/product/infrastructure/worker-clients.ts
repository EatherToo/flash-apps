import { createWorkerClient } from "@flash/agent-loop/browser";
import type { EditorLease } from "@flash/toolbox-core";
import type { InputDraft, Artifact } from "@flash/toolbox-contracts";
import { invariant } from "@flash/toolbox-contracts";
import { wrap, releaseProxy } from "comlink";
import type { ArtifactWorker } from "../workers/artifact.worker";
import type { BackupWorker } from "../workers/backup.worker";
import { database, credentials } from "./app-context";
import { leaseRef } from "./worker-contracts";
import type { Selection } from "./worker-contracts";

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
export async function connectAgent(lease: EditorLease, selection: Selection) {
  const key = credentials.get(
    selection.provider.id,
    selection.provider.baseUrl,
  );
  const worker = new Worker(
    new URL("../workers/agent.worker.ts", import.meta.url),
    { type: "module" },
  );
  const client = createWorkerClient(worker);
  try {
    const remote = await client.createSession({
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
    return {
      remote,
      async send(input: InputDraft) {
        return remote.start({ clientRequestId: input.id, text: input.text });
      },
      async close() {
        try {
          await remote.close();
        } finally {
          client.close();
          worker.terminate();
        }
      },
    };
  } catch (error) {
    client.close();
    worker.terminate();
    throw error;
  }
}
