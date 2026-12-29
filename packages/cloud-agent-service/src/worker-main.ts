import { dirname, isAbsolute, join } from "node:path";
import { OpenAIResponsesProvider } from "@flash/agent-loop";
import { LIMITS } from "@flash/toolbox-contracts";
import { ProductStoreSqlite } from "./product-store-sqlite";
import { CloudWorkerService } from "./worker-service";
import { CloudAgentRuntime } from "./cloud-agent-runtime";
import { readCloudModelConfig } from "./model-config";
import {
  createOpenSandboxControlPlane,
  OpenSandboxRunner,
  readOpenSandboxConfig,
} from "./opensandbox-runner";
import { LocalBlobStore } from "./local-blob-store";
import {
  MAX_WORKER_IN_FLIGHT,
  WorkerProtocolError,
  isWorkerShutdown,
  parseWorkerRequest,
  validateWorkerMessageSize,
} from "./worker-protocol";
import type { WorkerReply } from "./worker-protocol";

async function main(): Promise<void> {
  const databasePath = process.env.CLOUD_PRODUCT_DB_PATH;
  if (!databasePath || !isAbsolute(databasePath))
    throw new Error("CLOUD_PRODUCT_DB_PATH must be an absolute path");
  const store = new ProductStoreSqlite(databasePath);
  const modelConfig = readCloudModelConfig(process.env);
  const openSandboxConfig = readOpenSandboxConfig(process.env);
  if (modelConfig && !openSandboxConfig)
    throw new Error("OpenSandbox must be configured before enabling cloud Agent Runs");
  const blobs = modelConfig && openSandboxConfig
    ? new LocalBlobStore(join(dirname(databasePath), "blobs"), { maxBlobBytes: LIMITS.fileBytes })
    : undefined;
  const sandboxRunner = modelConfig && openSandboxConfig
    ? new OpenSandboxRunner(store, createOpenSandboxControlPlane(openSandboxConfig), openSandboxConfig)
    : undefined;
  const runtime = modelConfig
    ? new CloudAgentRuntime({
        store,
        journalPath: join(dirname(databasePath), "sessions.sqlite"),
        model: new OpenAIResponsesProvider({
          apiKey: () => modelConfig.apiKey,
          ...(modelConfig.baseUrl === undefined ? {} : { baseUrl: modelConfig.baseUrl }),
          supportsImages: false,
        }),
        modelId: modelConfig.modelId,
        limits: {
          maxModelCalls: modelConfig.maxSteps,
          maxTotalTokens: modelConfig.maxTotalTokens,
          maxCostUsd: modelConfig.maxCostUsd,
          maxRunDurationMs: 600_000,
          modelRequestTimeoutMs: 300_000,
          toolTimeoutMs: 30_000,
          maxOutputTokens: 4096,
        },
        estimateCost: (usage) => {
          if (usage.inputTokens === undefined || usage.outputTokens === undefined)
            return undefined;
          return (
            usage.inputTokens * modelConfig.inputUsdPerMillion +
            usage.outputTokens * modelConfig.outputUsdPerMillion
          ) / 1_000_000;
        },
        ...(blobs === undefined ? {} : { blobs }),
        ...(sandboxRunner === undefined ? {} : { sandboxRunner }),
      })
    : undefined;
  const service = new CloudWorkerService(store, runtime);
  let stopping = false;
  let stopStarted = false;
  let activeRequests = 0;

  const send = (message: WorkerReply): Promise<void> => {
    validateWorkerMessageSize(message);
    if (!process.send)
      return Promise.reject(new Error("Worker IPC channel is unavailable"));
    return new Promise<void>((resolve, reject) => {
      process.send!(message, (error) => error ? reject(error) : resolve());
    });
  };

  const finish = async (): Promise<void> => {
    if (!stopping || activeRequests > 0 || stopStarted) return;
    stopStarted = true;
    try {
      await service.close();
    } finally {
      store.dispose();
    }
    if (process.connected) {
      await send({ version: 1, type: "stopped" });
      process.disconnect();
    }
  };

  process.on("message", (message: unknown) => {
    if (stopping) return;
    try {
      if (isWorkerShutdown(message)) {
        stopping = true;
        void finish().catch(() => {
          process.exitCode = 1;
          if (process.connected) process.disconnect();
        });
        return;
      }

      const request = parseWorkerRequest(message);
      if (activeRequests >= MAX_WORKER_IN_FLIGHT) {
        void send({
          version: 1,
          type: "response",
          id: request.id,
          ok: false,
          error: { code: "WORKER_BUSY", message: "Worker request capacity is full" },
        }).catch(() => {
          process.exitCode = 1;
          if (process.connected) process.disconnect();
        });
        return;
      }

      activeRequests++;
      void service.handle(request)
        .then(send)
        .catch(() => {
          process.exitCode = 1;
          if (process.connected) process.disconnect();
        })
        .finally(() => {
          activeRequests--;
          void finish().catch(() => {
            process.exitCode = 1;
            if (process.connected) process.disconnect();
          });
        });
    } catch (error) {
      process.stderr.write(
        error instanceof WorkerProtocolError
          ? `Cloud Agent Worker rejected IPC: ${error.code}\n`
          : "Cloud Agent Worker rejected malformed IPC\n",
      );
      process.exitCode = 1;
      stopping = true;
      void finish().catch(() => {
        if (process.connected) process.disconnect();
      });
    }
  });

  process.on("disconnect", () => {
    stopping = true;
    void finish().catch(() => {
      process.exitCode = 1;
    });
  });

  await send({ version: 1, type: "ready" });
}

void main().catch(() => {
  process.stderr.write("Cloud Agent Worker failed to initialize\n");
  process.exitCode = 1;
});
