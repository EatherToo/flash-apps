import { randomUUID } from "node:crypto";
import {
  ConnectionConfig,
  Sandbox,
  SandboxManager,
} from "@alibaba-group/opensandbox";
import type { WriteEntry } from "@alibaba-group/opensandbox";
import type { ProductStoreSqlite } from "./product-store-sqlite";
import type { SandboxAttempt } from "./types";

const ATTEMPT_METADATA_KEY = "flash_attempt_id";
const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;
const SANDBOX_TIMEOUT_SECONDS = 600;
const APPROVED_COMMANDS = {
  check: ["npm", "run", "check"],
  build: ["npm", "run", "build"],
  test: ["npm", "test"],
} as const;

export type SandboxOperation = keyof typeof APPROVED_COMMANDS;

export interface OpenSandboxConfig {
  baseUrl: string;
  apiKey: string;
  image: string;
}

export class OpenSandboxConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenSandboxConfigurationError";
  }
}

export interface RemoteSandbox {
  readonly id: string;
  verify(): Promise<{
    image: string;
    metadata: Record<string, string>;
    networkPolicy: unknown;
  }>;
  runCommand(
    command: readonly string[],
    options: {
      timeoutMs: number;
      signal: AbortSignal;
      onStdout(text: string): void;
      onStderr(text: string): void;
    },
  ): Promise<{ complete: boolean; exitCode: number | null }>;
  writeFiles(entries: WriteEntry[]): Promise<void>;
  destroy(): Promise<void>;
}

export interface OpenSandboxCreateOptions {
  image: string;
  metadata: Record<string, string>;
  networkPolicy: { defaultAction: "deny"; egress: [] };
  resource: { cpu: string; memory: string };
  timeoutSeconds: number;
  signal?: AbortSignal;
}

export interface OpenSandboxControlPlane {
  create(options: OpenSandboxCreateOptions): Promise<RemoteSandbox>;
  findByAttemptId(attemptId: string): Promise<RemoteSandbox[]>;
  close(): Promise<void>;
}

export interface SandboxCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  truncated: boolean;
}

export interface RunSandbox {
  readonly id: string;
  attachRun(runId: string): Promise<void>;
  runCommand(input: {
    operation: SandboxOperation;
    timeoutMs?: number;
    signal: AbortSignal;
    onOutput(stream: "stdout" | "stderr", text: string): void;
  }): Promise<SandboxCommandResult>;
  writeFiles(entries: WriteEntry[]): Promise<void>;
  destroy(): Promise<void>;
}

export class OpenSandboxRunnerError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "OpenSandboxRunnerError";
  }
}

export function readOpenSandboxConfig(env: NodeJS.ProcessEnv): OpenSandboxConfig | null {
  const urlValue = env.CLOUD_OPENSANDBOX_URL?.trim() ?? "";
  const apiKey = env.CLOUD_OPENSANDBOX_API_KEY?.trim() ?? "";
  const image = env.CLOUD_OPENSANDBOX_IMAGE?.trim() ?? "";
  if (!urlValue && !apiKey && !image) return null;
  if (!urlValue || !apiKey || !image)
    throw new OpenSandboxConfigurationError("OpenSandbox URL, API key, and image must all be configured");
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    throw new OpenSandboxConfigurationError("OpenSandbox URL must be an absolute HTTP(S) URL");
  }
  const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    (url.protocol === "http:" && !localHosts.has(url.hostname)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new OpenSandboxConfigurationError("OpenSandbox URL must use HTTPS, or local HTTP");
  if (!/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(image))
    throw new OpenSandboxConfigurationError("OpenSandbox image must be pinned by a sha256 digest");
  return { baseUrl: url.toString(), apiKey, image };
}

export class OpenSandboxRunner {
  private readonly active = new Map<string, RunSandbox>();

  constructor(
    private readonly store: ProductStoreSqlite,
    private readonly controlPlane: OpenSandboxControlPlane,
    private readonly config: OpenSandboxConfig,
  ) {}

  async createForRun(input: {
    userId: string;
    submissionId: string;
    runId?: string;
    signal?: AbortSignal;
  }): Promise<RunSandbox> {
    const active = input.runId ? this.active.get(input.runId) : undefined;
    if (active) return active;
    const attemptId = randomUUID();
    const attempt = await this.store.createSandboxAttempt({
      userId: input.userId,
      submissionId: input.submissionId,
      attemptId,
    });
    if (input.runId)
      await this.store.linkSandboxAttemptRun({
        userId: input.userId,
        attemptId,
        runId: input.runId,
      });

    let remote: RemoteSandbox;
    try {
      remote = await this.controlPlane.create({
        image: this.config.image,
        metadata: { flash_managed: "true", [ATTEMPT_METADATA_KEY]: attempt.id },
        networkPolicy: { defaultAction: "deny", egress: [] },
        resource: { cpu: "1", memory: "2Gi" },
        timeoutSeconds: SANDBOX_TIMEOUT_SECONDS,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    } catch (createError) {
      remote = await this.reconcileCreate(input, attempt, createError);
    }

    try {
      await verifySandbox(remote, this.config.image, attempt.id);
      await this.store.setSandboxAttempt({
        userId: input.userId,
        attemptId,
        state: "ready",
        sandboxId: remote.id,
      });
    } catch (error) {
      const failures: unknown[] = [error];
      try {
        await remote.destroy();
        await this.store.setSandboxAttempt({
          userId: input.userId,
          attemptId,
          state: "failed",
        });
      } catch (cleanupError) {
        failures.push(cleanupError);
        try {
          await this.store.setSandboxAttempt({
            userId: input.userId,
            attemptId,
            state: "create_unknown",
          });
        } catch (stateError) {
          failures.push(stateError);
        }
      }
      if (failures.length > 1)
        throw new AggregateError(failures, "Sandbox verification and cleanup failed");
      throw error;
    }

    let handle!: RunSandboxHandle;
    handle = new RunSandboxHandle({
      id: remote.id,
      remote,
      store: this.store,
      userId: input.userId,
      attemptId,
      onAttached: runId => this.active.set(runId, handle),
      onDestroyed: runId => this.active.delete(runId),
    });
    if (input.runId) handle.setAttachedRun(input.runId);
    return handle;
  }

  async destroyRun(runId: string): Promise<void> {
    await this.active.get(runId)?.destroy();
  }

  async close(): Promise<void> {
    const failures: unknown[] = [];
    for (const sandbox of this.active.values()) {
      try {
        await sandbox.destroy();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await this.controlPlane.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "OpenSandbox runner shutdown failed");
  }

  private async reconcileCreate(
    input: { userId: string },
    attempt: SandboxAttempt,
    createError: unknown,
  ): Promise<RemoteSandbox> {
    try {
      const matches = await this.controlPlane.findByAttemptId(attempt.id);
      if (matches.length === 1) return matches[0]!;
      await this.store.setSandboxAttempt({
        userId: input.userId,
        attemptId: attempt.id,
        state: "create_unknown",
      });
      throw createError;
    } catch (reconcileError) {
      if (reconcileError === createError) throw createError;
      if (reconcileError instanceof OpenSandboxRunnerError) throw reconcileError;
      try {
        await this.store.setSandboxAttempt({
          userId: input.userId,
          attemptId: attempt.id,
          state: "create_unknown",
        });
      } catch (stateError) {
        throw new AggregateError(
          [createError, reconcileError, stateError],
          "Sandbox creation and reconciliation failed",
        );
      }
      throw new AggregateError(
        [createError, reconcileError],
        "Sandbox creation could not be reconciled",
      );
    }
  }
}

class RunSandboxHandle implements RunSandbox {
  private destroyed = false;

  constructor(private readonly options: {
    id: string;
    remote: RemoteSandbox;
    store: ProductStoreSqlite;
    userId: string;
    attemptId: string;
    onAttached(runId: string): void;
    onDestroyed(runId: string): void;
  }) {}

  private attachedRunId: string | undefined;
  get id(): string {
    return this.options.id;
  }

  async attachRun(runId: string): Promise<void> {
    if (this.destroyed)
      throw new OpenSandboxRunnerError("SANDBOX_DESTROYED", "Sandbox is already destroyed");
    if (this.attachedRunId === runId) return;
    if (this.attachedRunId !== undefined)
      throw new OpenSandboxRunnerError("SANDBOX_RUN_CONFLICT", "Sandbox is already linked to another Run");
    await this.options.store.linkSandboxAttemptRun({
      userId: this.options.userId,
      attemptId: this.options.attemptId,
      runId,
    });
    this.setAttachedRun(runId);
  }

  setAttachedRun(runId: string): void {
    this.attachedRunId = runId;
    this.options.onAttached(runId);
  }

  async runCommand(input: {
    operation: SandboxOperation;
    timeoutMs?: number;
    signal: AbortSignal;
    onOutput(stream: "stdout" | "stderr", text: string): void;
  }): Promise<SandboxCommandResult> {
    if (this.destroyed)
      throw new OpenSandboxRunnerError("SANDBOX_DESTROYED", "Sandbox is already destroyed");
    const command = APPROVED_COMMANDS[input.operation];
    if (!command)
      throw new OpenSandboxRunnerError("INVALID_COMMAND", "Sandbox operation is not approved");
    const timeoutMs = input.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000)
      throw new OpenSandboxRunnerError("INVALID_COMMAND", "Sandbox command timeout is invalid");
    const output = { stdout: "", stderr: "", bytes: 0, truncated: false };
    const append = (stream: "stdout" | "stderr", text: string) => {
      const remaining = MAX_COMMAND_OUTPUT_BYTES - output.bytes;
      const bounded = truncateUtf8(text, remaining);
      output[stream] += bounded;
      output.bytes += Buffer.byteLength(bounded, "utf8");
      if (bounded !== text) output.truncated = true;
      if (bounded) input.onOutput(stream, bounded);
    };
    const result = await this.options.remote.runCommand([...command], {
      timeoutMs,
      signal: input.signal,
      onStdout: text => append("stdout", text),
      onStderr: text => append("stderr", text),
    });
    if (!result.complete)
      throw new OpenSandboxRunnerError("COMMAND_STREAM_INCOMPLETE", "Sandbox command stream ended without a terminal result");
    return {
      stdout: output.stdout,
      stderr: output.stderr,
      exitCode: result.exitCode ?? -1,
      truncated: output.truncated,
    };
  }

  async writeFiles(entries: WriteEntry[]): Promise<void> {
    if (this.destroyed)
      throw new OpenSandboxRunnerError("SANDBOX_DESTROYED", "Sandbox is already destroyed");
    await this.options.remote.writeFiles(entries);
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    await this.options.remote.destroy();
    await this.options.store.setSandboxAttempt({
      userId: this.options.userId,
      attemptId: this.options.attemptId,
      state: "stopped",
    });
    this.destroyed = true;
    if (this.attachedRunId !== undefined)
      this.options.onDestroyed(this.attachedRunId);
  }
}

function verifySandbox(
  sandbox: RemoteSandbox,
  expectedImage: string,
  expectedAttemptId: string,
): Promise<void> {
  return sandbox.verify().then(({ image, metadata, networkPolicy }) => {
    const policy = isRecord(networkPolicy) ? networkPolicy : {};
    if (
      image !== expectedImage ||
      metadata[ATTEMPT_METADATA_KEY] !== expectedAttemptId ||
      metadata.flash_managed !== "true" ||
      policy.defaultAction !== "deny" ||
      !Array.isArray(policy.egress) ||
      policy.egress.length !== 0
    )
      throw new OpenSandboxRunnerError(
        "SANDBOX_POLICY_UNVERIFIED",
        "Sandbox image, attempt metadata, or deny-by-default egress policy did not verify",
      );
  });
}

export function createOpenSandboxControlPlane(config: OpenSandboxConfig): OpenSandboxControlPlane {
  const connectionConfig = new ConnectionConfig({
    domain: config.baseUrl,
    apiKey: config.apiKey,
    disableMetrics: true,
    requestTimeoutSeconds: 30,
  });
  const manager = SandboxManager.create({ connectionConfig });
  return {
    async create(options) {
      const sandbox = await Sandbox.create({
        connectionConfig,
        image: options.image,
        metadata: options.metadata,
        networkPolicy: options.networkPolicy,
        resource: options.resource,
        timeoutSeconds: options.timeoutSeconds,
        entrypoint: ["/bin/sh", "-c", "sleep infinity"],
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      return remoteSandbox(sandbox);
    },
    async findByAttemptId(attemptId) {
      const { items } = await manager.listSandboxInfos({
        metadata: { flash_managed: "true", [ATTEMPT_METADATA_KEY]: attemptId },
        page: 1,
        pageSize: 10,
      });
      return Promise.all(items.map(async info =>
        remoteSandbox(await Sandbox.connect({ connectionConfig, sandboxId: info.id })),
      ));
    },
    async close() {
      const failures: unknown[] = [];
      try {
        await manager.close();
      } catch (error) {
        failures.push(error);
      }
      try {
        await connectionConfig.closeTransport();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "OpenSandbox control plane close failed");
    },
  };
}

function remoteSandbox(sandbox: Sandbox): RemoteSandbox {
  return {
    id: sandbox.id,
    async verify() {
      const [info, networkPolicy] = await Promise.all([
        sandbox.getInfo(),
        sandbox.getEgressPolicy(),
      ]);
      return {
        image: info.image?.uri ?? "",
        metadata: info.metadata ?? {},
        networkPolicy,
      };
    },
    async runCommand(command, options) {
      const result = await sandbox.commands.run([...command], {
        workingDirectory: "/workspace",
        timeoutSeconds: options.timeoutMs / 1000,
      }, {
        skipAccumulation: true,
        onStdout: message => options.onStdout(message.text),
        onStderr: message => options.onStderr(message.text),
      }, options.signal);
      return {
        // An error event is also a terminal command result (for example a non-zero exit).
        complete: result.complete !== undefined || result.error !== undefined,
        exitCode: result.exitCode ?? null,
      };
    },
    async writeFiles(entries) {
      const directories = new Set<string>(["/workspace"]);
      for (const entry of entries) {
        if (!entry.path.startsWith("/workspace/"))
          throw new OpenSandboxRunnerError("INVALID_WORKSPACE_PATH", "Sandbox file path is outside the workspace");
        const parts = entry.path.slice("/workspace/".length).split("/");
        if (parts.some(part => !part || part === "." || part === ".."))
          throw new OpenSandboxRunnerError("INVALID_WORKSPACE_PATH", "Sandbox file path is not normalized");
        let current = "/workspace";
        for (const part of parts.slice(0, -1)) {
          current += `/${part}`;
          directories.add(current);
        }
      }
      await sandbox.files.createDirectories(
        // The SDK expects octal digits (700), not the POSIX numeric bitmask (448).
        [...directories].map(path => ({ path, mode: 700 })),
      );
      await sandbox.files.writeFiles(entries);
    },
    async destroy() {
      const failures: unknown[] = [];
      try {
        await sandbox.kill();
      } catch (error) {
        failures.push(error);
      }
      try {
        await sandbox.close();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "Sandbox termination failed");
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let result = "";
  let bytes = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > maxBytes) break;
    result += character;
    bytes += characterBytes;
  }
  return result;
}
