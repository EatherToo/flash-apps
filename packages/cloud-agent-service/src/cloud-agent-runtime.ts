import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import {
  createSession as createSdkSession,
  openSession as openSdkSession,
  createWorkspaceTools,
  defineTool,
} from "@flash/agent-loop";
import type {
  AgentTool,
  AgentRun,
  AgentSession,
  Limits,
  ModelAdapter,
  RunResult,
  ToolContext,
  UsageRecord,
  Workspace,
} from "@flash/agent-loop";
import { createSQLiteJournal } from "@flash/agent-loop/node";
import { CloudDraftWorkspace } from "./cloud-draft-workspace";
import type { LocalBlobStore } from "./local-blob-store";
import type { RunSandbox, SandboxOperation } from "./opensandbox-runner";
import type { OpenSandboxRunner } from "./opensandbox-runner";
import type { CloudSubmission, ProjectWriterLease } from "./types";
import { cloudAgentSystemPrompt } from "./cloud-system-prompt";
import { compactSessionJournal } from "./cloud-session-journal";
import type { ProductStoreSqlite } from "./product-store-sqlite";

const MAX_JOURNAL_EVENT_BYTES = 1024 * 1024;
const WRITER_RENEW_INTERVAL_MS = 10_000;

export interface CloudAgentRuntimeOptions {
  store: ProductStoreSqlite;
  journalPath: string;
  catalog: import("./model-catalog").CloudModelCatalog;
  limits?: Partial<Limits>;
  onBackgroundError?: (error: unknown) => void;
  blobs?: LocalBlobStore;
  sandboxRunner?: OpenSandboxRunner;
}

export interface CloudRunExecution {
  runId: string;
  submissionId: string;
  duplicate: boolean;
  completion: Promise<RunResult>;
}

export interface RunObservation {
  cursor: number;
  observedAt: number;
  event: Record<string, unknown>;
}

export interface RunObservationPage {
  cursor: number;
  gap: boolean;
  terminal: boolean;
  events: RunObservation[];
}

export class CloudAgentRuntimeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "CloudAgentRuntimeError";
  }
}

export class CloudAgentRuntime {
  private readonly journal: ReturnType<typeof createSQLiteJournal>;
  private readonly sessions = new Map<string, AgentSession>();
  private readonly sessionModels = new Map<string, string>();
  private readonly activeSessionRuns = new Map<string, string>();
  private readonly activeRuns = new Map<string, {
    userId: string;
    run: AgentRun;
    completion: Promise<RunResult>;
    observations: RunObservationLog;
  }>();
  private readonly sessionLocks = new Map<string, Promise<void>>();
  private readonly sessionContexts = new Map<string, {
    sessionId: string;
    runId: string | undefined;
    runContext: {
      workspace: CloudDraftWorkspace;
      sandbox: RunSandbox;
      observations: RunObservationLog;
    } | undefined;
  }>();
  private readonly backgroundError: (error: unknown) => void;
  private closed = false;

  constructor(private readonly options: CloudAgentRuntimeOptions) {
    mkdirSync(dirname(options.journalPath), { recursive: true });
    this.journal = createSQLiteJournal(options.journalPath, { maxEventBytes: MAX_JOURNAL_EVENT_BYTES });
    this.backgroundError = options.onBackgroundError ?? ((error) => {
      const code = errorCode(error) ?? "UNKNOWN";
      process.stderr.write(`Cloud Agent run background operation failed (${code})\n`);
    });
  }

  async createSession(input: { userId: string; projectId: string }): Promise<string> {
    this.assertOpen();
    const sessionId = randomUUID();
    await this.options.store.createSession({
      userId: input.userId,
      projectId: input.projectId,
      sessionId,
    });
    await this.openSdkSession(sessionId);
    return sessionId;
  }

  async submit(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    clientRequestId: string;
    text: string;
    modelId: string;
    images?: readonly { readonly blob: string; readonly contentType: string }[];
  }): Promise<CloudRunExecution> {
    this.assertOpen();
    return this.withSessionLock(input.sessionId, async () => {
      if (typeof input.text !== "string" || input.text.trim().length === 0 || input.text.length > 32_000)
        throw new CloudAgentRuntimeError("INVALID_INPUT", "Run text must be 1–32000 characters");
      const model = this.options.catalog.resolve(input.modelId);
      if (!model)
        throw new CloudAgentRuntimeError("UNKNOWN_MODEL", "Selected model is not available");
      if (input.images && input.images.length > 0 && !model.capabilities.images)
        throw new CloudAgentRuntimeError(
          "INVALID_MODEL_CAPABILITY",
          "Selected model does not accept image input",
        );
      const previous = await this.options.store.findSubmission({
        userId: input.userId,
        projectId: input.projectId,
        sessionId: input.sessionId,
        clientRequestId: input.clientRequestId,
        input: submissionInput(input),
      });
      if (previous) return this.restoreDuplicate(previous, input.userId);
      if (this.activeSessionRuns.has(input.sessionId)) {
        const currentModelId = this.sessionModels.get(input.sessionId);
        throw currentModelId !== undefined && currentModelId !== input.modelId
          ? new CloudAgentRuntimeError(
              "MODEL_SWITCH_BUSY",
              "The model cannot be changed while this Session is running",
            )
          : new CloudAgentRuntimeError("SESSION_BUSY", "Agent Session is not ready");
      }
      let session = await this.resolveSession(input);
      if (session.snapshot().status !== "ready")
        throw new CloudAgentRuntimeError("SESSION_BUSY", "Agent Session is not ready");
      if (this.sessionModels.get(input.sessionId) !== input.modelId) {
        await session.close();
        this.sessions.delete(input.sessionId);
        this.sessionContexts.delete(input.sessionId);
        session = await this.openSdkSession(input.sessionId, input.modelId);
        if (session.snapshot().status !== "ready")
          throw new CloudAgentRuntimeError("SESSION_BUSY", "Agent Session is not ready");
      }
      await this.options.store.setOwnedSessionModel({
        userId: input.userId,
        sessionId: input.sessionId,
        modelId: input.modelId,
      });
      const submission = await this.options.store.createSubmission({
        userId: input.userId,
        projectId: input.projectId,
        sessionId: input.sessionId,
        ownerId: "cloud-agent-worker",
        clientRequestId: input.clientRequestId,
        input: submissionInput(input),
      });
      if (submission.duplicate)
        return this.restoreDuplicate(submission, input.userId);

      const lease = leaseFor(submission);
      let runContext: {
        workspace: CloudDraftWorkspace;
        sandbox: RunSandbox;
        observations: RunObservationLog;
        runId?: string;
      } | undefined;
      try {
        if (this.options.sandboxRunner && this.options.blobs) {
          const sandbox = await this.options.sandboxRunner.createForRun({
            userId: input.userId,
            submissionId: submission.id,
          });
          try {
            const workspace = await CloudDraftWorkspace.open({
              store: this.options.store,
              blobs: this.options.blobs,
              sandbox,
              userId: input.userId,
              projectId: input.projectId,
              sessionId: input.sessionId,
              submissionId: submission.id,
              sourceRevision: submission.sourceDraftRevision,
              projectWriterEpoch: submission.writerEpoch,
            });
            runContext = { workspace, sandbox, observations: new RunObservationLog() };
            const sessionContext = this.sessionContexts.get(input.sessionId);
            if (sessionContext) {
              sessionContext.runContext = runContext;
              sessionContext.runId = undefined;
            }
          } catch (error) {
            try {
              await sandbox.destroy();
            } catch (cleanupError) {
              throw new AggregateError([error, cleanupError], "Sandbox workspace initialization and cleanup failed");
            }
            throw error;
          }
        }
        const run = await session.start({
          text: input.text,
          clientRequestId: submission.clientRequestId,
        });
        await this.options.store.attachRun({
          userId: input.userId,
          submissionId: submission.id,
          runId: run.id,
        });
        if (runContext) {
          await runContext.sandbox.attachRun(run.id);
          runContext.runId = run.id;
          const sessionContext = this.sessionContexts.get(input.sessionId);
          if (sessionContext) sessionContext.runId = run.id;
        }
        return this.trackRun(run, submission, lease, input.userId, false, runContext);
      } catch (error) {
        const failures: unknown[] = [error];
        if (runContext) {
          const sessionContext = this.sessionContexts.get(input.sessionId);
          if (sessionContext) {
            sessionContext.runContext = undefined;
            sessionContext.runId = undefined;
          }
          try {
            await runContext.sandbox.destroy();
          } catch (cleanupError) {
            failures.push(cleanupError);
          }
        }
        try {
          await this.options.store.setSubmissionState({
            userId: input.userId,
            submissionId: submission.id,
            state: "needs_recovery",
          });
        } catch (stateError) {
          failures.push(stateError);
        }
        try {
          await this.options.store.releaseProjectWriter(lease);
        } catch (releaseError) {
          failures.push(releaseError);
        }
        if (failures.length > 1)
          throw new AggregateError(failures, "Run acceptance failed and recovery state could not be fully recorded");
        throw error;
      }
    });
  }

  async reconcileRun(input: {
    userId: string;
    runId: string;
    action: "discard" | "mark_failed";
  }): Promise<import("./types").CloudRun> {
    this.assertOpen();
    const run = await this.options.store.getOwnedRun(input.userId, input.runId);
    if (!run) throw new CloudAgentRuntimeError("RUN_NOT_FOUND", "Run does not exist");
    if (run.state === "needs_recovery") {
      const unresolved = run.result?.unresolvedInvocations ?? [];
      if (unresolved.length > 0) {
        let session = this.sessions.get(run.sessionId);
        if (!session) {
          const modelId = await this.options.store.getOwnedSessionModel(input.userId, run.sessionId)
            ?? this.options.catalog.defaultModelId;
          session = await this.openSdkSession(run.sessionId, modelId);
        }
        for (const invocationId of unresolved)
          await session.reconcile(invocationId, "failed", "用户确认该调用结果未知，不重放未知副作用。");
      }
    }
    return this.options.store.reconcileOwnedRun(input);
  }

  cancel(runId: string): void {
    this.assertOpen();
    const execution = this.activeRuns.get(runId);
    if (!execution)
      throw new CloudAgentRuntimeError("RUN_NOT_ACTIVE", "Run is not active in this Worker");
    execution.run.cancel("user_cancelled");
  }

  async cancelOwnedRuns(userId: string): Promise<number> {
    this.assertOpen();
    const executions = [...this.activeRuns.values()].filter((execution) => execution.userId === userId);
    for (const execution of executions) execution.run.cancel("account_deleted");
    await Promise.allSettled(executions.map((execution) => execution.completion));
    return executions.length;
  }

  async deleteOwnedSessions(input: { userId: string; sessionIds: readonly string[] }): Promise<number> {
    this.assertOpen();
    const ids = new Set(input.sessionIds);
    for (const [sessionId, session] of [...this.sessions.entries()]) {
      if (!ids.has(sessionId)) continue;
      try {
        await session.close();
      } catch {
        // Session cleanup continues so its journal data can still be removed.
      }
      this.sessions.delete(sessionId);
      this.sessionModels.delete(sessionId);
      this.sessionContexts.delete(sessionId);
    }
    return this.journal.deleteSessions(input.sessionIds);
  }

  observations(runId: string, afterCursor: number): RunObservationPage {
    this.assertOpen();
    const execution = this.activeRuns.get(runId);
    if (!execution)
      throw new CloudAgentRuntimeError("RUN_NOT_ACTIVE", "Run observations are no longer available");
    return execution.observations.read(afterCursor);
  }

  async sessionMessages(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<import("./types").CloudSessionMessage[]> {
    this.assertOpen();
    const owned = await this.options.store.getOwnedSession(input);
    if (!owned)
      throw new CloudAgentRuntimeError("SESSION_NOT_FOUND", "Agent Session does not exist");
    const events = await this.journal.read(input.sessionId);
    const messages: import("./types").CloudSessionMessage[] = [];
    for (const event of events) {
      if (event.type !== "message.committed") continue;
      const payload: unknown = event.payload;
      const message = payload && typeof payload === "object"
        ? (payload as { message?: unknown }).message
        : undefined;
      if (!message || typeof message !== "object") continue;
      const candidate = message as { id?: unknown; role?: unknown; content?: unknown };
      if (candidate.role !== "user" && candidate.role !== "assistant") continue;
      if (candidate.content === undefined) continue;
      messages.push({
        ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
        role: candidate.role,
        content: candidate.content as import("./types").CloudSessionMessage["content"],
      });
    }
    return messages;
  }

  async sessionJournal(input: {
    userId: string;
    projectId: string;
    sessionId: string;
  }): Promise<import("./types").CloudSessionJournalEvent[]> {
    this.assertOpen();
    const owned = await this.options.store.getOwnedSession(input);
    if (!owned)
      throw new CloudAgentRuntimeError("SESSION_NOT_FOUND", "Agent Session does not exist");
    return compactSessionJournal(await this.journal.read(input.sessionId));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const failures: unknown[] = [];
    for (const execution of this.activeRuns.values())
      execution.run.cancel("worker_shutdown");
    for (const execution of this.activeRuns.values()) {
      try {
        await execution.completion;
      } catch (error) {
        failures.push(error);
      }
    }
    for (const session of this.sessions.values()) {
      try {
        await session.close();
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      this.journal.dispose();
    } catch (error) {
      failures.push(error);
    }
    try {
      await this.options.sandboxRunner?.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Cloud Agent runtime shutdown failed");
  }

  private async resolveSession(input: {
    userId: string;
    projectId: string;
    sessionId: string;
    modelId: string;
  }): Promise<AgentSession> {
    const owned = await this.options.store.getOwnedSession({
      userId: input.userId,
      projectId: input.projectId,
      sessionId: input.sessionId,
    });
    if (!owned)
      throw new CloudAgentRuntimeError("SESSION_NOT_FOUND", "Agent Session does not exist");
    const existing = this.sessions.get(input.sessionId);
    if (existing) return existing;
    return this.openSdkSession(input.sessionId, input.modelId);
  }

  private async openSdkSession(
    sessionId: string,
    modelId: string = this.options.catalog.defaultModelId,
  ): Promise<AgentSession> {
    const existing = this.sessions.get(sessionId);
    if (existing && this.sessionModels.get(sessionId) === modelId) return existing;
    const model = this.options.catalog.resolve(modelId);
    if (!model)
      throw new CloudAgentRuntimeError("UNKNOWN_MODEL", "Selected model is not available");
    const sessionContext: {
      sessionId: string;
      runId: string | undefined;
      runContext: {
        workspace: CloudDraftWorkspace;
        sandbox: RunSandbox;
        observations: RunObservationLog;
      } | undefined;
    } = { sessionId, runId: undefined, runContext: undefined };
    const cloudTools = this.options.sandboxRunner && this.options.blobs
      ? this.createCloudTools(sessionId, sessionContext)
      : undefined;
    const sessionOptions: import("@flash/agent-loop").SessionOptions & {
      sessionId: string;
      journal: import("@flash/agent-loop").JournalStore;
    } = {
      sessionId,
      model: this.options.catalog.adapterFor(modelId),
      modelId: model.modelId,
      journal: this.journal,
      systemPrompt: cloudAgentSystemPrompt,
      limits: {
        ...this.options.limits,
        maxRunDurationMs: this.options.limits?.maxRunDurationMs ?? 600_000,
        modelRequestTimeoutMs: this.options.limits?.modelRequestTimeoutMs ?? 300_000,
        maxModelCalls: this.options.catalog.maxSteps,
        maxTotalAttempts: Math.max(24, this.options.catalog.maxSteps * 3),
        maxTotalTokens: this.options.catalog.maxTotalTokens,
        maxCostUsd: this.options.catalog.maxCostUsd,
        maxOutputTokens: this.options.limits?.maxOutputTokens ?? this.options.catalog.maxOutputTokens,
      },
      estimateCost: (usage) => {
        if (usage.inputTokens === undefined || usage.outputTokens === undefined)
          return undefined;
        return (
          usage.inputTokens * model.pricing.inputUsdPerMillion +
          usage.outputTokens * model.pricing.outputUsdPerMillion
        ) / 1_000_000;
      },
      ...(cloudTools === undefined
        ? {}
        : {
            tools: cloudTools,
            authorize: async (tool: AgentTool) => cloudTools.some(candidate => candidate.name === tool.name),
          }),
    };
    const history = await this.journal.read(sessionId);
    const session = history.length
      ? await openSdkSession(sessionOptions)
      : await createSdkSession(sessionOptions);
    this.sessions.set(sessionId, session);
    this.sessionModels.set(sessionId, modelId);
    this.sessionContexts.set(sessionId, sessionContext);
    return session;
  }

  private async restoreDuplicate(
    submission: CloudSubmission,
    userId: string,
  ): Promise<CloudRunExecution> {
    if (!submission.runId)
      throw new CloudAgentRuntimeError("SUBMISSION_RECOVERY_REQUIRED", "Accepted submission has no linked SDK Run");
    const active = this.activeRuns.get(submission.runId);
    if (active) {
      const ownedRun = await this.options.store.getOwnedRun(userId, submission.runId);
      if (!ownedRun || ownedRun.submissionId !== submission.id)
        throw new CloudAgentRuntimeError("RUN_NOT_FOUND", "Run does not exist");
      return {
        runId: submission.runId,
        submissionId: submission.id,
        duplicate: true,
        completion: active.completion,
      };
    }
    const run = await this.options.store.getOwnedRun(userId, submission.runId);
    if (!run || run.submissionId !== submission.id)
      throw new CloudAgentRuntimeError("RUN_NOT_FOUND", "Run does not exist");
    if (!run.result)
      throw new CloudAgentRuntimeError("RUN_RECOVERY_REQUIRED", "Run outcome requires reconciliation");
    return {
      runId: run.id,
      submissionId: run.submissionId,
      duplicate: true,
      completion: Promise.resolve(run.result),
    };
  }

  private trackRun(
    run: AgentRun,
    submission: CloudSubmission,
    initialLease: ProjectWriterLease,
    userId: string,
    duplicate: boolean,
    runContext?: {
      workspace: CloudDraftWorkspace;
      sandbox: RunSandbox;
      observations: RunObservationLog;
      runId?: string;
    },
  ): CloudRunExecution {
    const observations = runContext?.observations ?? new RunObservationLog();
    const observationTask = collectObservations(run, observations);
    this.activeSessionRuns.set(submission.sessionId, run.id);
    let lease = initialLease;
    let leaseFailure: unknown;
    const renewTimer = setInterval(() => {
      if (leaseFailure !== undefined) return;
      void this.options.store.renewProjectWriter(lease).then((renewed) => {
        lease = renewed;
      }, (error: unknown) => {
        leaseFailure = error;
        run.cancel("writer_lease_lost");
        this.backgroundError(error);
      });
    }, WRITER_RENEW_INTERVAL_MS);
    renewTimer.unref();

    const completion = run.result.then(async (result) => {
      clearInterval(renewTimer);
      let stateFailure: unknown;
      let finalState = leaseFailure !== undefined
        ? "needs_recovery" as const
        : runStateFor(result);
      if (runContext && finalState === "settled" && result.status === "completed") {
        try {
          await runContext.workspace.commit(run.id);
        } catch (error) {
          finalState = "needs_recovery";
          stateFailure = error;
        }
      }
      try {
        await observationTask;
        await this.options.store.setRunState({
          userId,
          runId: run.id,
          state: finalState,
          result,
        });
      } catch (error) {
        if (stateFailure === undefined) stateFailure = error;
        else stateFailure = new AggregateError([stateFailure, error], "Run draft commit and state settlement failed");
      }
      if (runContext) {
        try {
          await runContext.sandbox.destroy();
        } catch (error) {
          if (stateFailure === undefined) stateFailure = error;
          else stateFailure = new AggregateError([stateFailure, error], "Run settlement and sandbox cleanup failed");
        }
        const sessionContext = this.sessionContexts.get(submission.sessionId);
        if (sessionContext) {
          sessionContext.runContext = undefined;
          sessionContext.runId = undefined;
        }
      }
      try {
        await this.options.store.releaseProjectWriter(lease);
      } catch (error) {
        if (stateFailure === undefined) stateFailure = error;
        else stateFailure = new AggregateError([stateFailure, error], "Run settlement and lease release failed");
      }
      observations.finish();
      if (this.activeSessionRuns.get(submission.sessionId) === run.id)
        this.activeSessionRuns.delete(submission.sessionId);
      if (stateFailure !== undefined) throw stateFailure;
      return result;
    });
    const execution = { userId, run, completion, observations };
    this.activeRuns.set(run.id, execution);
    void completion.catch((error: unknown) => this.backgroundError(error));
    void observationTask.catch((error: unknown) => this.backgroundError(error));
    return {
      runId: run.id,
      submissionId: submission.id,
      duplicate,
      completion,
    };
  }

  private async withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionLocks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    this.sessionLocks.set(sessionId, queued);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.sessionLocks.get(sessionId) === queued)
        this.sessionLocks.delete(sessionId);
    }
  }

  private createCloudTools(
    sessionId: string,
    sessionContext: {
      runId: string | undefined;
      runContext: {
        workspace: CloudDraftWorkspace;
        sandbox: RunSandbox;
        observations: RunObservationLog;
      } | undefined;
    },
  ): AgentTool[] {
    const activeWorkspace = (): CloudDraftWorkspace => {
      const context = sessionContext.runContext;
      if (!context)
        throw new CloudAgentRuntimeError("SANDBOX_NOT_READY", "No active sandbox is attached to this Session");
      return context.workspace;
    };
    const workspace: Workspace = {
      listFiles: () => activeWorkspace().listFiles(),
      readFiles: paths => activeWorkspace().readFiles(paths),
      applyChanges: command => activeWorkspace().applyChanges(command),
      findOperation: operationId => activeWorkspace().findOperation(operationId),
    };
    const runtime = this;
    const commandTool = defineTool<{ operation: SandboxOperation; timeoutMs?: number }>({
      name: "run_command",
      description: "Run an approved check, build, or test operation in the isolated OpenSandbox workspace.",
      inputSchema: {
        type: "object",
        properties: {
          operation: { type: "string", enum: ["check", "build", "test"] },
          timeoutMs: { type: "integer", minimum: 1, maximum: 120_000 },
        },
        required: ["operation"],
        additionalProperties: false,
      },
      execution: "exclusive",
      effect: "external",
      timeoutMs: 120_000,
      cancellation: "managed",
      async execute(input, context) {
        return runtime.runInSandbox(sessionContext, input, context);
      },
    });
    return [...createWorkspaceTools(workspace), commandTool];
  }

  private async runInSandbox(
    sessionContext: { runContext: { sandbox: RunSandbox; observations: RunObservationLog } | undefined },
    input: { operation: SandboxOperation; timeoutMs?: number },
    context: ToolContext,
  ) {
    const runContext = sessionContext.runContext;
    if (!runContext)
      throw new CloudAgentRuntimeError("SANDBOX_NOT_READY", "No active sandbox is attached to this Session");
    const result = await runContext.sandbox.runCommand({
      operation: input.operation,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      signal: context.signal,
      onOutput: (stream, text) => {
        for (const chunk of splitObservationText(text))
          runContext.observations.append({ type: `sandbox.${stream}`, text: chunk });
      },
    });
    runContext.observations.append({
      type: "sandbox.command.completed",
      exitCode: result.exitCode,
      truncated: result.truncated,
    });
    return {
      outcome: result.exitCode === 0 ? "succeeded" as const : "failed" as const,
      content: JSON.stringify(result),
      data: {
        exitCode: result.exitCode,
        truncated: result.truncated,
      },
    };
  }

  private assertOpen(): void {
    if (this.closed)
      throw new CloudAgentRuntimeError("RUNTIME_CLOSED", "Cloud Agent runtime is closed");
  }
}

class RunObservationLog {
  private readonly events: RunObservation[] = [];
  private cursor = 0;
  private bytes = 0;
  private isTerminal = false;
  private droppedThrough = 0;
  private readonly maxEvents = 256;
  private readonly maxBytes = 512 * 1024;

  append(value: unknown): void {
    let event: Record<string, unknown>;
    try {
      const serialized = JSON.stringify(value);
      if (serialized === undefined)
        throw new Error("Observation is not JSON serializable");
      if (Buffer.byteLength(serialized, "utf8") > 48 * 1024)
        event = { type: "observation.omitted", reason: "event_too_large" };
      else {
        const parsed: unknown = JSON.parse(serialized);
        event = isRecord(parsed) ? parsed : { type: "observation.omitted", reason: "invalid_shape" };
      }
    } catch {
      event = { type: "observation.omitted", reason: "invalid_event" };
    }
    const entry: RunObservation = {
      cursor: ++this.cursor,
      observedAt: Date.now(),
      event,
    };
    const size = Buffer.byteLength(JSON.stringify(entry), "utf8");
    this.events.push(entry);
    this.bytes += size;
    while (this.events.length > this.maxEvents || this.bytes > this.maxBytes) {
      const removed = this.events.shift();
      if (!removed) break;
      this.bytes -= Buffer.byteLength(JSON.stringify(removed), "utf8");
      this.droppedThrough = removed.cursor;
    }
  }

  read(afterCursor: number): RunObservationPage {
    if (!Number.isSafeInteger(afterCursor) || afterCursor < 0 || afterCursor > this.cursor)
      throw new CloudAgentRuntimeError("INVALID_CURSOR", "Observation cursor is invalid");
    const first = this.events[0]?.cursor ?? this.cursor + 1;
    const events: RunObservation[] = [];
    let responseBytes = 256;
    for (const entry of this.events) {
      if (entry.cursor <= afterCursor) continue;
      const eventBytes = Buffer.byteLength(JSON.stringify(entry), "utf8");
      if (responseBytes + eventBytes > 48 * 1024) break;
      events.push(entry);
      responseBytes += eventBytes;
      if (events.length === 64) break;
    }
    return {
      cursor: this.cursor,
      gap: afterCursor < this.droppedThrough || (afterCursor > 0 && afterCursor < first - 1),
      terminal: this.isTerminal,
      events,
    };
  }

  finish(): void {
    this.isTerminal = true;
  }
}

async function collectObservations(run: AgentRun, log: RunObservationLog): Promise<void> {
  for await (const event of run.events)
    log.append(event);
}

function submissionInput(input: {
  text: string;
  modelId: string;
  images?: readonly { readonly blob: string; readonly contentType: string }[];
}) {
  return {
    text: input.text,
    modelId: input.modelId,
    ...(input.images && input.images.length ? { images: input.images } : {}),
  };
}

function leaseFor(submission: CloudSubmission): ProjectWriterLease {
  return {
    projectId: submission.projectId,
    sessionId: submission.sessionId,
    ownerId: "cloud-agent-worker",
    epoch: submission.writerEpoch,
    expiresAt: submission.leaseExpiresAt,
  };
}

function runStateFor(result: RunResult): "budget_exceeded" | "cancelled" | "failed" | "settled" | "needs_recovery" {
  if (result.reason === "recovery_required") return "needs_recovery";
  if (["budget_limit", "budget_unverifiable", "step_limit", "attempt_limit"].includes(result.reason))
    return "budget_exceeded";
  if (result.status === "cancelled") return "cancelled";
  if (result.status === "failed" || result.status === "interrupted") return "failed";
  return "settled";
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function splitObservationText(value: string): string[] {
  const chunks: string[] = [];
  let chunk = "";
  let bytes = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes + characterBytes > 16 * 1024) {
      chunks.push(chunk);
      chunk = "";
      bytes = 0;
    }
    chunk += character;
    bytes += characterBytes;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}


