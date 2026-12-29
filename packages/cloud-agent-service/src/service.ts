import { chmod, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { createPrivateAuth } from "./auth";
import type { PrivateAuthOptions } from "./auth";
import { createBffServer } from "./bff";
import { CloudWorkerClient } from "./worker-client";
import { readCloudModelConfig } from "./model-config";
import { readOpenSandboxConfig } from "./opensandbox-runner";

export interface CloudServiceOptions {
  dataDirectory: string;
  publicBaseUrl: string;
  authSecret: string;
  allowedEmails: readonly string[];
  emailVerificationSink?: PrivateAuthOptions["emailVerificationSink"];
  workerEntryPath?: string;
  requestTimeoutMs?: number;
  workerStartupTimeoutMs?: number;
}

export async function createCloudService(options: CloudServiceOptions) {
  if (!options.dataDirectory || !options.dataDirectory.trim())
    throw new Error("Cloud data directory is required");
  const dataDirectory = resolve(options.dataDirectory);
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  await chmod(dataDirectory, 0o700);
  const authOptions: PrivateAuthOptions = {
    databasePath: join(dataDirectory, "auth.sqlite"),
    secret: options.authSecret,
    publicBaseUrl: options.publicBaseUrl,
    allowedEmails: options.allowedEmails,
    ...(options.emailVerificationSink === undefined ? {} : { emailVerificationSink: options.emailVerificationSink }),
  };
  const modelConfig = readCloudModelConfig(process.env);
  const openSandboxConfig = readOpenSandboxConfig(process.env);
  if (modelConfig && !openSandboxConfig)
    throw new Error("OpenSandbox must be configured before enabling cloud Agent Runs");
  const auth = await createPrivateAuth(authOptions);
  let worker: CloudWorkerClient | undefined;
  try {
    const workerClient = await CloudWorkerClient.spawn({
      workerEntryPath: options.workerEntryPath ??
        fileURLToPath(new URL("./worker-main.js", import.meta.url)),
      productDatabasePath: join(dataDirectory, "product.sqlite"),
      ...(modelConfig === null ? {} : { modelConfig }),
      ...(openSandboxConfig === null ? {} : { openSandboxConfig }),
      ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
      ...(options.workerStartupTimeoutMs === undefined ? {} : { startupTimeoutMs: options.workerStartupTimeoutMs }),
    });
    worker = workerClient;
    const server = createBffServer({
      publicBaseUrl: options.publicBaseUrl,
      authHandler: auth.handler,
      principalResolver: auth.principalResolver,
      projects: worker,
    });
    let closed = false;
    return {
      server,
      async close() {
        if (closed) return;
        closed = true;
        const failures: unknown[] = [];
        try {
          await server.close();
        } catch (error) {
          failures.push(error);
        }
        try {
          await workerClient.close();
        } catch (error) {
          failures.push(error);
        }
        try {
          auth.dispose();
        } catch (error) {
          failures.push(error);
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1)
          throw new AggregateError(failures, "Cloud service shutdown failed");
      },
    };
  } catch (error) {
    const failures: unknown[] = [error];
    if (worker) {
      try {
        await worker.close();
      } catch (closeError) {
        failures.push(closeError);
      }
    }
    try {
      auth.dispose();
    } catch (closeError) {
      failures.push(closeError);
    }
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "Cloud service startup and cleanup failed");
  }
}

