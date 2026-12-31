import { chmod, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { AuthOperationError, createPrivateAuth } from "./auth";
import type { PrivateAuthOptions } from "./auth";
import { createBffServer } from "./bff";
import { CloudWorkerClient } from "./worker-client";
import { describeModels, readCloudModelCatalog } from "./model-catalog";
import { readOpenSandboxConfig } from "./opensandbox-runner";

export interface CloudServiceOptions {
  dataDirectory: string;
  publicBaseUrl: string;
  authSecret: string;
  allowedEmails: readonly string[];
  emailVerificationSink?: PrivateAuthOptions["emailVerificationSink"];
  passwordResetSink?: PrivateAuthOptions["passwordResetSink"];
  workerEntryPath?: string;
  requestTimeoutMs?: number;
  workerStartupTimeoutMs?: number;
  faults?: {
    accountDeletion?: {
      beforeAuthDelete?: () => Promise<void> | void;
    };
  };
}

export async function createCloudService(options: CloudServiceOptions) {
  if (!options.dataDirectory || !options.dataDirectory.trim())
    throw new Error("Cloud data directory is required");
  const dataDirectory = resolve(options.dataDirectory);
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  await chmod(dataDirectory, 0o700);
  let worker: CloudWorkerClient | undefined;
  const authOptions: PrivateAuthOptions = {
    databasePath: join(dataDirectory, "auth.sqlite"),
    secret: options.authSecret,
    publicBaseUrl: options.publicBaseUrl,
    allowedEmails: options.allowedEmails,
    isAccountBlocked: async (userId) =>
      worker ? worker.isAccountBlocked({ userId }) : false,
    ...(options.emailVerificationSink === undefined ? {} : { emailVerificationSink: options.emailVerificationSink }),
    ...(options.passwordResetSink === undefined ? {} : { passwordResetSink: options.passwordResetSink }),
  };
  const catalog = readCloudModelCatalog(process.env);
  const openSandboxConfig = readOpenSandboxConfig(process.env);
  const agentCatalog = catalog && openSandboxConfig ? catalog : null;
  const auth = await createPrivateAuth(authOptions);
  try {
    const workerClient = await CloudWorkerClient.spawn({
      workerEntryPath: options.workerEntryPath ??
        fileURLToPath(new URL("./worker-main.js", import.meta.url)),
      productDatabasePath: join(dataDirectory, "product.sqlite"),
      ...(agentCatalog === null ? {} : { catalog: agentCatalog, catalogDescriptors: describeModels(agentCatalog) }),
      ...(openSandboxConfig === null ? {} : { openSandboxConfig }),
      ...(options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: options.requestTimeoutMs }),
      ...(options.workerStartupTimeoutMs === undefined ? {} : { startupTimeoutMs: options.workerStartupTimeoutMs }),
    });
    worker = workerClient;
    const server = createBffServer({
      publicBaseUrl: options.publicBaseUrl,
      authHandler: auth.handler,
      principalResolver: {
        async resolve(headers) {
          const principal = await auth.principalResolver.resolve(headers);
          if (!principal) return null;
          if (await workerClient.isAccountBlocked({ userId: principal.userId })) return null;
          return principal;
        },
      },
      projects: worker,
      models: catalog === null ? [] : describeModels(catalog),
      deleteAccount: async ({ userId, headers, password, operationId }) => {
        if (password !== undefined) await auth.verifyPassword(headers, password);
        const deletion = await workerClient.deleteAccountData({
          userId,
          ...(operationId === undefined ? {} : { operationId }),
        });
        if (deletion.status === "completed" || deletion.status === "failed") return deletion;
        try {
          await options.faults?.accountDeletion?.beforeAuthDelete?.();
          await auth.deleteAccount(headers, password);
        } catch (error) {
          const code = error instanceof AuthOperationError ? error.code : "ACCOUNT_DELETE_FAILED";
          const message = error instanceof Error ? error.message : "Account deletion failed";
          return workerClient.failAccountDeletion({
            userId,
            operationId: deletion.operationId,
            code,
            message,
          });
        }
        return workerClient.completeAccountDeletion({
          userId,
          operationId: deletion.operationId,
        });
      },
      getAccountDeletion: async ({ headers, operationId }) => {
        const session = await auth.sessions.getSession(headers);
        if (!session)
          throw new AuthOperationError("AUTH_REQUIRED", "Authentication is required");
        return workerClient.getAccountDeletion({ userId: session.user.id, operationId });
      },
      resolveAccountDeletionUser: async (headers) => {
        const session = await auth.sessions.getSession(headers);
        return session ? { userId: session.user.id } : null;
      },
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

