import { aggregateUsage, assertJson, errorMessage, jsonData, newId, resolveLimits, SDKError } from './contracts.js';
import type { AgentTool, JsonValue, Limits, Message, ModelAdapter, Observation, RunResult, ToolCall, UserInput } from './contracts.js';
import { createMemoryJournal, eventObject, projectSession } from './journal.js';
import type { JournalEvent, JournalStore, JournalWriter, PendingEvent } from './journal.js';
import { ObservationHub, raceSignal, timedSignal } from './lifecycle.js';
import { runModelStep } from './model.js';
import { executeTools } from './tools.js';

export interface SessionServices {
  commit(events: PendingEvent[]): Promise<void>;
  history(): readonly JournalEvent[];
  interact(kind: string, payload: JsonValue, signal: AbortSignal, sensitive?: boolean): Promise<JsonValue>;
}
export interface SessionExtension {
  setup?(services: SessionServices): Promise<void>;
  prepareStep?(signal: AbortSignal): Promise<{ tools?: readonly AgentTool[]; messages?: readonly Message[] }>;
  close?(): Promise<void>;
}
export interface SessionOptions {
  sessionId?: string;
  model: ModelAdapter;
  modelId: string;
  tools?: readonly AgentTool[];
  journal?: JournalStore;
  limits?: Partial<Limits>;
  systemPrompt?: string;
  authorize?: 'ask' | ((tool: AgentTool, input: JsonValue, id: string, signal: AbortSignal) => Promise<boolean>);
  extensions?: readonly SessionExtension[];
}
export interface AgentRun {
  readonly id: string;
  readonly events: AsyncIterable<Observation>;
  readonly result: Promise<RunResult>;
  cancel(reason?: string): void;
}
interface ActiveRun extends AgentRun {
  controller: AbortController;
  hub: ObservationHub;
  resolve(result: RunResult): void;
}
interface Interaction { id: string; kind: string; payload: JsonValue; sensitive: boolean; resolve(answer: JsonValue): void }
interface QueuedInput { id: string; input: UserInput; delivery: 'queued' | 'steering'; runId?: string }

export class AgentSession {
  readonly sessionId: string;
  private events: JournalEvent[];
  private sequence: number;
  private commitTail = Promise.resolve();
  private active: ActiveRun | undefined;
  private closing?: Promise<void>;
  private closed = false;
  private storageFault = false;
  private paused = false;
  private queue: QueuedInput[] = [];
  private interactions = new Map<string, Interaction>();
  private interactionWaiters: Array<() => void> = [];
  private hub = new ObservationHub();
  private readonly limits: Readonly<Limits>;
  private readonly extensions: readonly SessionExtension[];
  private constructor(private options: SessionOptions, private writer: JournalWriter, history: JournalEvent[]) {
    this.sessionId = options.sessionId ?? newId();
    this.events = history;
    this.sequence = projectSession(history).lastSequence;
    this.limits = resolveLimits(options.limits);
    this.extensions = options.extensions ?? [];
    const pending = new Map<string, QueuedInput>();
    for (const event of history) {
      const p = eventObject(event.payload);
      if (event.type === 'input.enqueued') pending.set(String(p.id), { id: String(p.id), input: p.input as unknown as UserInput, delivery: p.delivery as 'queued' | 'steering', ...(event.runId ? { runId: event.runId } : {}) });
      if (event.type === 'input.claimed' || event.type === 'input.cancelled') pending.delete(String(p.id));
    }
    this.queue = [...pending.values()].filter(i => i.delivery === 'queued');
    this.paused = this.queue.length > 0; // Opening a stored queue never silently restarts work.
  }
  static async create(options: SessionOptions, resume = false): Promise<AgentSession> {
    resolveLimits(options.limits);
    const sessionId = options.sessionId ?? newId();
    const store = options.journal ?? createMemoryJournal();
    const writer = await store.openWriter(sessionId);
    let session: AgentSession | undefined;
    try {
      const history = await store.read(sessionId);
      if (!resume && history.length) throw new SDKError('SESSION_EXISTS', 'Use openSession to resume existing history');
      if (resume && !history.length) throw new SDKError('SESSION_NOT_FOUND', 'Stored session does not exist');
      session = new AgentSession({ ...options, sessionId }, writer, history);
      if (!history.length) await session.commit([{ type: 'session.created', payload: { protocolVersion: 1 } }]);
      if (resume) {
        const projection = projectSession(history);
        const repaired: PendingEvent[] = projection.interruptedRuns.map(runId => ({
          type: 'run.settled', runId, payload: { recovered: true, reason: 'interrupted' }
        }));
        for (const invocationId of projection.unresolvedInvocations) repaired.push({ type: 'tool.settled', payload: { invocationId, outcome: 'unknown', content: 'Execution outcome unknown; reconcile before repeating side effects.' } });
        if (repaired.length) await session.commit(repaired);
      }
      for (const extension of session.extensions) await extension.setup?.({
        commit: events => session!.commit(events),
        history: () => structuredClone(session!.events),
        interact: (kind, payload, signal, sensitive) => session!.interact(kind, payload, signal, sensitive)
      });
      return session;
    } catch (error) {
      if (session) for (const extension of [...session.extensions].reverse()) await extension.close?.().catch(() => {});
      await writer.close();
      throw error;
    }
  }
  private commit(events: PendingEvent[]): Promise<void> {
    const operation = this.commitTail.then(async () => {
      if (this.storageFault) throw new SDKError('STORAGE_ERROR', 'Session requires storage recovery');
      try {
        const receipt = await this.writer.commit({ commandId: newId(), expectedSequence: this.sequence, events: jsonData(events) as unknown as PendingEvent[] });
        this.events.push(...receipt.events);
        this.sequence = receipt.lastSequence;
        projectSession(this.events);
        this.publish({ type: 'committed', sequence: this.sequence });
      } catch (error) { this.storageFault = true; this.active?.controller.abort(error); throw error; }
    });
    this.commitTail = operation.catch(() => {});
    return operation;
  }
  private publish(event: Observation): void { this.hub.publish(event); this.active?.hub.publish(event); }
  snapshot() {
    return structuredClone({
      ...projectSession(this.events),
      sessionId: this.sessionId,
      status: this.closed ? 'closed' : this.closing ? 'closing' : this.storageFault ? 'recovery_required' : this.active ? 'running' : 'ready',
      activeRunId: this.active?.id,
      inbox: this.queue,
      interactions: [...this.interactions.values()].map(({ id, kind, payload }) => ({ id, kind, payload }))
    });
  }
  observe(): AsyncIterable<Observation> { return this.hub.observe(); }
  private assertReady(): void {
    if (this.closed || this.closing) throw new SDKError('SESSION_CLOSED', 'Session is closed');
    if (this.storageFault) throw new SDKError('STORAGE_ERROR', 'Session requires recovery');
  }
  async start(input: UserInput): Promise<AgentRun> { return this.startInput(input); }
  private async startInput(input: UserInput, queuedId?: string): Promise<AgentRun> {
    this.assertReady();
    assertJson(input);
    if (!input.text.trim()) throw new SDKError('INVALID_INPUT', 'Input is empty');
    if (this.active) throw new SDKError('BUSY', 'Session already has an active run');
    if (projectSession(this.events).unresolvedInvocations.length) throw new SDKError('RECONCILIATION_REQUIRED', 'Unknown tool outcomes require reconciliation');
    const hub = new ObservationHub();
    const controller = new AbortController();
    let resolve!: (result: RunResult) => void;
    const result = new Promise<RunResult>(r => { resolve = r; });
    const run: ActiveRun = {
      id: newId(), hub, controller, resolve, result, events: hub.observe(),
      cancel: reason => { this.paused = true; controller.abort(reason ?? 'user_cancelled'); }
    };
    this.active = run;
    try {
      await this.commit([
        { type: 'run.started', runId: run.id, payload: jsonData({ limits: this.limits }) },
        ...(queuedId ? [{ type: 'input.claimed', runId: run.id, payload: { id: queuedId } }] : []),
        { type: 'message.committed', runId: run.id, payload: jsonData({ message: { id: newId(), role: 'user', content: input.text } }) }
      ]);
    } catch (error) { this.active = undefined; hub.close(); throw error; }
    void this.execute(run);
    return run;
  }
  private async execute(run: ActiveRun): Promise<void> {
    const timeout = timedSignal(run.controller.signal, this.limits.maxRunDurationMs);
    const signal = timeout.signal;
    let status: RunResult['status'] = 'completed', reason = 'model_stop', failure: string | undefined;
    let usedTools = 0, attempts = 0;
    const startUsage = projectSession(this.events).usage.length;
    const append = (event: PendingEvent) => this.commit([{ ...event, runId: run.id }]);
    try {
      for (let step = 0; ; step++) {
        signal.throwIfAborted();
        if (step >= this.limits.maxModelCalls) { status = 'stopped'; reason = 'step_limit'; break; }
        if (attempts >= this.limits.maxTotalAttempts) { status = 'stopped'; reason = 'attempt_limit'; break; }
        const usage = aggregateUsage(projectSession(this.events).usage.slice(startUsage));
        if (usage.knownCostUsd + usage.estimatedCostUsd >= this.limits.maxCostUsd) { status = 'stopped'; reason = 'budget_limit'; break; }
        const steering = this.queue.find(i => i.delivery === 'steering' && i.runId === run.id);
        if (steering) {
          await this.commit([
            { type: 'input.claimed', runId: run.id, payload: { id: steering.id } },
            { type: 'message.committed', runId: run.id, payload: { message: { id: newId(), role: 'user', content: steering.input.text } } }
          ]);
          this.queue = this.queue.filter(i => i !== steering);
        }
        const extraMessages: Message[] = [];
        const tools = [...(this.options.tools ?? [])];
        for (const extension of this.extensions) {
          const prepared = await extension.prepareStep?.(signal);
          if (prepared?.tools) tools.push(...prepared.tools);
          if (prepared?.messages) extraMessages.push(...prepared.messages);
        }
        if (new Set(tools.map(t => t.name)).size !== tools.length) throw new SDKError('DUPLICATE_TOOL', 'Duplicate model tool names');
        const messages: Message[] = [
          ...(this.options.systemPrompt ? [{ role: 'system' as const, content: this.options.systemPrompt }] : []),
          ...extraMessages, ...projectSession(this.events).messages
        ];
        const request = { model: this.options.modelId, messages, tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), maxOutputTokens: this.limits.maxOutputTokens };
        await append({ type: 'step.started', payload: jsonData({ step, request }) });
        const deadline = timedSignal(signal, this.limits.modelRequestTimeoutMs);
        let response;
        try {
          ({ response } = await runModelStep(this.options.model, request, {
            signal: deadline.signal,
            maxAttempts: Math.min(this.limits.maxAttemptsPerStep, this.limits.maxTotalAttempts - attempts),
            onAttemptStart: async attemptId => { attempts++; await append({ type: 'attempt.started', payload: { attemptId, step } }); },
            onAttempt: async attempt => { await append({ type: 'attempt.settled', payload: jsonData(attempt) }); },
            onObservation: event => this.publish({ ...event, runId: run.id })
          }));
        } finally { deadline.dispose(); }
        const assistant: Message = { id: newId(), role: 'assistant', content: response.text, toolCalls: response.toolCalls, ...(response.native ? { native: response.native } : {}) };
        await append({ type: 'message.committed', payload: jsonData({ message: assistant }) });
        if (response.finish === 'length' || response.finish === 'content_filter') { status = 'stopped'; reason = response.finish === 'length' ? 'output_limit' : 'content_filter'; break; }
        if (!response.toolCalls.length) {
          await append({ type: 'step.settled', payload: { step } });
          if (this.queue.some(i => i.delivery === 'steering' && i.runId === run.id)) continue;
          break;
        }
        const calls: ToolCall[] = response.toolCalls.map(c => ({ ...c, id: `inv_${newId().replaceAll('-', '')}` }));
        const byId = new Map(calls.map((c, i) => [c.id, response.toolCalls[i]!]));
        await executeTools(calls, tools, {
          signal, runId: run.id, maxParallel: this.limits.maxParallelTools,
          timeoutMs: this.limits.toolTimeoutMs, maxCalls: Math.max(0, this.limits.maxToolCalls - usedTools),
          authorize: async (tool, input, id, toolSignal) => {
            if (this.options.authorize === 'ask') {
              const answer = await this.interact('tool_permission', jsonData({ tool: tool.name, input, invocationId: id }), toolSignal);
              return answer === true || Boolean(answer && typeof answer === 'object' && !Array.isArray(answer) && answer.decision === 'allow');
            }
            return this.options.authorize ? this.options.authorize(tool, input, id, toolSignal) : tool.effect === 'read';
          },
          commit: async event => {
            const events = [{ ...event, runId: run.id }];
            if (event.type === 'tool.settled') {
              const p = eventObject(event.payload);
              const original = byId.get(String(p.invocationId))!;
              events.push({ type: 'message.committed', runId: run.id, payload: jsonData({ message: { id: newId(), role: 'tool', content: String(p.content), toolCallId: original.id, name: original.name } }) });
            }
            await this.commit(events);
          },
          onProgress: (id, value) => this.publish({ type: 'tool.progress', runId: run.id, invocationId: id, value })
        });
        usedTools += calls.length;
        await append({ type: 'step.settled', payload: { step } });
        if (usedTools >= this.limits.maxToolCalls) { status = 'stopped'; reason = 'tool_limit'; break; }
      }
    } catch (error) {
      failure = errorMessage(error);
      if (this.storageFault) { status = 'failed'; reason = 'storage_error'; }
      else if (signal.aborted) { status = run.controller.signal.aborted ? 'cancelled' : 'stopped'; reason = run.controller.signal.aborted ? 'user_cancelled' : 'time_limit'; }
      else { status = 'failed'; reason = 'model_error'; }
    }
    timeout.dispose();
    const projection = projectSession(this.events);
    const result: RunResult = {
      runId: run.id, status, reason, usage: aggregateUsage(projection.usage.slice(startUsage)),
      unresolvedInvocations: projection.unresolvedInvocations, durability: this.storageFault ? 'uncertain' : 'committed',
      cleanup: 'complete', ...(failure ? { error: failure } : {})
    };
    try {
      if (!this.storageFault) { await append({ type: 'run.settled', payload: jsonData({ result }) }); await this.writer.flush(); }
    } catch (error) { result.status = 'failed'; result.reason = 'storage_error'; result.durability = 'uncertain'; result.error = errorMessage(error); }
    this.queue = this.queue.filter(i => !(i.delivery === 'steering' && i.runId === run.id));
    this.active = undefined;
    run.hub.close(); run.resolve(result);
    this.publish({ type: 'run.terminal', result });
    if (!this.paused && !this.closing) void this.pump();
  }
  async steer(input: UserInput): Promise<string> {
    this.assertReady();
    if (!this.active) throw new SDKError('NO_ACTIVE_RUN', 'No active run to steer');
    return this.addInput(input, 'steering', this.active.id);
  }
  async enqueue(input: UserInput): Promise<string> {
    this.assertReady();
    const id = await this.addInput(input, 'queued');
    if (!this.active && !this.paused) void this.pump();
    return id;
  }
  private async addInput(input: UserInput, delivery: QueuedInput['delivery'], runId?: string): Promise<string> {
    assertJson(input);
    const id = newId();
    await this.commit([{ type: 'input.enqueued', runId, payload: jsonData({ id, input, delivery }) }]);
    this.queue.push({ id, input: structuredClone(input), delivery, ...(runId ? { runId } : {}) });
    return id;
  }
  async cancelInput(id: string): Promise<void> {
    this.assertReady();
    await this.commit([{ type: 'input.cancelled', payload: { id } }]);
    this.queue = this.queue.filter(i => i.id !== id);
  }
  async resumeQueue(): Promise<void> { this.assertReady(); this.paused = false; await this.pump(); }
  private async pump(): Promise<void> {
    if (this.active || this.paused || this.closing || this.storageFault) return;
    const next = this.queue.find(i => i.delivery === 'queued');
    if (!next) return;
    this.queue = this.queue.filter(i => i !== next);
    try { await this.startInput(next.input, next.id); }
    catch { this.queue.unshift(next); this.paused = true; }
  }
  async interact(kind: string, payload: JsonValue, signal: AbortSignal, sensitive = false): Promise<JsonValue> {
    signal.throwIfAborted();
    const id = newId();
    let resolve!: (value: JsonValue) => void;
    const promise = new Promise<JsonValue>(r => { resolve = r; });
    await this.commit([{ type: 'interaction.requested', runId: this.active?.id, payload: jsonData({ id, kind, ...(sensitive ? { sensitive: true } : { payload }) }) }]);
    this.interactions.set(id, { id, kind, payload, sensitive, resolve });
    for (const notify of this.interactionWaiters.splice(0)) notify();
    this.publish({ type: 'interaction.requested', id, kind, payload });
    try { return await raceSignal(promise, signal); }
    finally { this.interactions.delete(id); this.publish({ type: 'interaction.changed' }); }
  }
  async respond(id: string, answer: JsonValue): Promise<void> {
    this.assertReady(); assertJson(answer);
    const pending = this.interactions.get(id);
    if (!pending) throw new SDKError('INTERACTION_EXPIRED', 'Interaction no longer exists');
    await this.commit([{ type: 'interaction.resolved', payload: jsonData({ id, ...(pending.sensitive ? { sensitive: true } : { answer }) }) }]);
    this.interactions.delete(id);
    pending.resolve(answer);
  }
  whenInteraction(): Promise<void> {
    return this.interactions.size ? Promise.resolve() : new Promise(resolve => this.interactionWaiters.push(resolve));
  }
  async waitForIdle(): Promise<void> { while (this.active) await this.active.result; }
  async reconcile(invocationId: string, outcome: 'succeeded' | 'failed', content: string): Promise<void> {
    this.assertReady();
    if (this.active) throw new SDKError('BUSY', 'Cannot reconcile during a run');
    if (!projectSession(this.events).unresolvedInvocations.includes(invocationId)) throw new SDKError('INVALID_RECONCILIATION', 'Invocation is not unresolved');
    await this.commit([{ type: 'tool.settled', payload: { invocationId, outcome, content, reconciled: true } }]);
  }
  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      this.paused = true; this.active?.controller.abort('closed');
      await this.waitForIdle();
      const failures: unknown[] = [];
      for (const extension of [...this.extensions].reverse()) try { await extension.close?.(); } catch (error) { failures.push(error); }
      try { await this.writer.flush(); } catch (error) { failures.push(error); }
      finally { await this.writer.close(); this.closed = true; this.hub.close(); }
      if (failures.length) throw new AggregateError(failures, 'Session cleanup failed');
    });
    return this.closing;
  }
}

export function createSession(options: SessionOptions): Promise<AgentSession> { return AgentSession.create(options); }
export function openSession(options: SessionOptions & { sessionId: string; journal: JournalStore }): Promise<AgentSession> { return AgentSession.create(options, true); }
