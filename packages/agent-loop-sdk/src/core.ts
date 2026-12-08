import { aggregateUsage, jsonData, newId, SDKError } from './contracts.js';
import type { AgentTool, Limits, Message, ModelAdapter, Observation, ToolCall, UsageRecord } from './contracts.js';
import type { PendingEvent } from './journal.js';
import { eventObject } from './journal.js';
import { timedSignal } from './lifecycle.js';
import { runModelStep } from './model.js';
import { executeTools } from './tools.js';
import type { ToolExecutionOptions } from './tools.js';
import { normalizeImageArray } from './images.js';

export interface LoopDependencies {
  runId: string;
  model: ModelAdapter;
  modelId: string;
  limits: Readonly<Limits>;
  signal: AbortSignal;
  messages(): readonly Message[];
  prepareStep(signal: AbortSignal): Promise<{ tools: readonly AgentTool[]; messages: readonly Message[] }>;
  commit(events: PendingEvent[]): Promise<void>;
  authorize?: ToolExecutionOptions['authorize'];
  estimateCost?: ((usage: UsageRecord) => number | undefined) | undefined;
  shouldContinue?: () => boolean;
  observe?: (event: Observation) => void;
}
export interface LoopOutcome { status: 'completed' | 'stopped'; reason: string; usage: UsageRecord[] }

/** Portable driver. Persistence, input scheduling and capabilities are injected by its owner. */
export async function runLoop(ctx: LoopDependencies): Promise<LoopOutcome> {
  const pricedBudget = ctx.limits.maxCostUsd > 0 && ctx.limits.maxCostUsd < Number.MAX_VALUE;
  if (pricedBudget && !ctx.estimateCost) throw new SDKError('COST_ESTIMATOR_REQUIRED', 'A USD budget requires a cost estimator/pricing policy');
  const usage: UsageRecord[] = [];
  let usedTools = 0, attempts = 0;
  const commit = (events: PendingEvent[]) => ctx.commit(events.map(event => ({ ...event, runId: ctx.runId })));
  const stop = (reason: string): LoopOutcome => ({ status: 'stopped', reason, usage });
  for (let step = 0; ; step++) {
    ctx.signal.throwIfAborted();
    if (step >= ctx.limits.maxModelCalls) return stop('step_limit');
    if (attempts >= ctx.limits.maxTotalAttempts) return stop('attempt_limit');
    const total = aggregateUsage(usage);
    if (total.knownCostUsd + total.estimatedCostUsd >= ctx.limits.maxCostUsd) return stop('budget_limit');
    const prepared = await ctx.prepareStep(ctx.signal);
    const tools = [...prepared.tools];
    if (new Set(tools.map(t => t.name)).size !== tools.length) throw new SDKError('DUPLICATE_TOOL', 'Duplicate model tool names');
    const request = {
      model: ctx.modelId, messages: [...prepared.messages, ...ctx.messages()],
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      maxOutputTokens: ctx.limits.maxOutputTokens
    };
    await commit([{ type: 'step.started', payload: jsonData({ step, request }) }]);
    const deadline = timedSignal(ctx.signal, ctx.limits.modelRequestTimeoutMs);
    let response;
    try {
      ({ response } = await runModelStep(ctx.model, request, {
        signal: deadline.signal,
        maxAttempts: Math.min(ctx.limits.maxAttemptsPerStep, ctx.limits.maxTotalAttempts - attempts, pricedBudget ? 1 : Infinity),
        estimateCost: ctx.estimateCost,
        onAttemptStart: async attemptId => { attempts++; await commit([{ type: 'attempt.started', payload: { attemptId, step } }]); },
        onAttempt: async attempt => {
          usage.push(attempt.usage);
          await commit([{ type: 'attempt.settled', payload: jsonData(attempt) }]);
        },
        onObservation: event => ctx.observe?.({ ...event, runId: ctx.runId })
      }));
    } finally { deadline.dispose(); }
    const assistant: Message = { id: newId(), role: 'assistant', content: response.text, toolCalls: response.toolCalls, ...(response.native ? { native: response.native } : {}) };
    await commit([{ type: 'message.committed', payload: jsonData({ message: assistant }) }]);
    const cost = aggregateUsage(usage);
    const budgetReason = pricedBudget && usage.some(record => !record.cost) ? 'budget_unverifiable'
      : cost.knownCostUsd + cost.estimatedCostUsd >= ctx.limits.maxCostUsd ? 'budget_limit' : undefined;
    if (budgetReason) {
      await commit(response.toolCalls.map(call => ({
        type: 'message.committed', payload: jsonData({ message: { id: newId(), role: 'tool', toolCallId: call.id, name: call.name, content: `Not dispatched: ${budgetReason}` } })
      })));
      return stop(budgetReason);
    }
    if (response.finish === 'length' || response.finish === 'content_filter') {
      // Keep replay protocol-valid without ever executing truncated calls.
      await commit(response.toolCalls.map(call => ({
        type: 'message.committed', payload: jsonData({ message: { id: newId(), role: 'tool', toolCallId: call.id, name: call.name, content: 'Not executed: the model reply was truncated or filtered.' } })
      })));
      return stop(response.finish === 'length' ? 'output_limit' : 'content_filter');
    }
    if (!response.toolCalls.length) {
      await commit([{ type: 'step.settled', payload: { step } }]);
      if (ctx.shouldContinue?.()) continue;
      return { status: 'completed', reason: 'model_stop', usage };
    }
    const calls: ToolCall[] = response.toolCalls.map(call => ({ ...call, id: `inv_${newId().replaceAll('-', '')}` }));
    const originals = new Map(calls.map((call, i) => [call.id, response.toolCalls[i]!]));
    const results = await executeTools(calls, tools, {
      signal: ctx.signal, runId: ctx.runId, maxParallel: ctx.limits.maxParallelTools,
      timeoutMs: ctx.limits.toolTimeoutMs, maxCalls: Math.max(0, ctx.limits.maxToolCalls - usedTools),
      ...(ctx.authorize ? { authorize: ctx.authorize } : {}),
      commit: async event => {
        const started = event.type === 'tool.started' ? eventObject(event.payload) : undefined;
        const events = [{
          ...event,
          ...(started ? { payload: jsonData({ ...started, providerCallId: originals.get(String(started.invocationId))?.id }) } : {})
        }];
        if (event.type === 'tool.settled') {
          const p = eventObject(event.payload), original = originals.get(String(p.invocationId))!;
          const images = p.images !== undefined ? normalizeImageArray(p.images) : [];
          const content = images.length ? [...(p.content ? [{ type: 'text', text: String(p.content) }] : []), ...images] : String(p.content);
          events.push({
            type: 'message.committed',
            payload: jsonData({ message: { id: newId(), role: 'tool', content, toolCallId: original.id, name: original.name } })
          });
        }
        await commit(events);
      },
      onProgress: (id, value) => ctx.observe?.({ type: 'tool.progress', runId: ctx.runId, invocationId: id, value })
    });
    usedTools += calls.length;
    await commit([{ type: 'step.settled', payload: { step } }]);
    ctx.signal.throwIfAborted();
    if (results.some(result => result.outcome === 'unknown')) return stop('recovery_required');
    if (usedTools >= ctx.limits.maxToolCalls) return stop('tool_limit');
  }
}

export * from './contracts.js';
export { ResponseAccumulator, parseSSE, runModelStep } from './model.js';
export { executeTools, defineTool } from './tools.js';
export { RunScope } from './lifecycle.js';
export * from './images.js';
