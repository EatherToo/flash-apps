import { SDKError } from './contracts.js';
import type { ModelAdapter, ModelEvent, ModelRequest, Message, JsonValue } from './contracts.js';
import { parseSSE } from './model.js';

interface ProviderOptions {
  apiKey: () => string | Promise<string>;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}
async function requestStream(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal, fetcher: typeof fetch): Promise<Response> {
  let response: Response;
  try { response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal }); }
  catch (error) { if (signal.aborted) throw error; throw new SDKError('NETWORK', 'Model network request failed', true); }
  if (!response.ok) {
    await response.body?.cancel();
    const delay = response.headers.get('retry-after');
    throw new SDKError(`HTTP_${response.status}`, `Model API HTTP ${response.status}`, [429, 500, 502, 503, 529].includes(response.status), delay ? { retryAfter: delay } : undefined);
  }
  if (!response.body) throw new SDKError('INCOMPLETE_STREAM', 'Empty model response body', true);
  return response;
}
function finishReason(reason: string): 'stop' | 'tool_calls' | 'length' | 'content_filter' {
  if (['end_turn', 'stop', 'stop_sequence'].includes(reason)) return 'stop';
  if (['tool_use', 'tool_calls', 'function_call'].includes(reason)) return 'tool_calls';
  if (['max_tokens', 'length'].includes(reason)) return 'length';
  if (['content_filter', 'refusal'].includes(reason)) return 'content_filter';
  throw new SDKError('UNKNOWN_FINISH', `Unsupported finish reason: ${reason}`);
}
function openAIMessage(message: Message): unknown {
  if (message.role === 'tool') return { role: 'tool', content: message.content, tool_call_id: message.toolCallId };
  return {
    role: message.role, content: message.content,
    ...(message.toolCalls?.length ? { tool_calls: message.toolCalls.map(c => ({
      id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments.status === 'valid' ? JSON.stringify(c.arguments.value) : '{}' }
    })) } : {}),
    ...(message.native && typeof message.native === 'object' && !Array.isArray(message.native) && message.native.reasoning_content
      ? { reasoning_content: message.native.reasoning_content } : {})
  };
}
export function createOpenAIAdapter(options: ProviderOptions): ModelAdapter {
  return {
    id: 'openai',
    async *stream(request, signal) {
      const key = await options.apiKey();
      const response = await requestStream(`${(options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`, { authorization: `Bearer ${key}` }, {
        model: request.model, messages: request.messages.map(openAIMessage), max_tokens: request.maxOutputTokens,
        ...(request.tools.length ? { tools: request.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {}),
        stream: true, stream_options: { include_usage: true }
      }, signal, options.fetch ?? globalThis.fetch);
      const calls = new Map<number, { id: string; name: string; started: boolean; pending: string }>();
      let reason: string | undefined, reasoning = '';
      for await (const frame of parseSSE(response.body!, signal)) {
        if (frame.data === '[DONE]') break;
        const data = JSON.parse(frame.data);
        if (data.error) throw new SDKError('PROVIDER_ERROR', String(data.error.message ?? 'Provider stream error'), false);
        if (data.usage) yield { type: 'usage', usage: {
          inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens,
          cacheReadTokens: data.usage.prompt_tokens_details?.cached_tokens, reasoningTokens: data.usage.completion_tokens_details?.reasoning_tokens
        } };
        for (const choice of data.choices ?? []) {
          if (choice.index !== undefined && choice.index !== 0) continue;
          const delta = choice.delta ?? {};
          if (delta.content) yield { type: 'text', delta: delta.content };
          if (delta.reasoning_content) reasoning += delta.reasoning_content;
          for (const raw of delta.tool_calls ?? []) {
            const call = calls.get(raw.index) ?? { id: '', name: '', started: false, pending: '' };
            if (raw.id) call.id = raw.id;
            if (raw.function?.name) call.name += raw.function.name;
            if (raw.function?.arguments) call.pending += raw.function.arguments;
            calls.set(raw.index, call);
            if (!call.started && call.id && call.name) { yield { type: 'tool.start', id: call.id, name: call.name }; call.started = true; }
            if (call.started && call.pending) { yield { type: 'tool.delta', id: call.id, delta: call.pending }; call.pending = ''; }
          }
          if (choice.finish_reason) reason = choice.finish_reason;
        }
      }
      if (reasoning) yield { type: 'native', value: { reasoning_content: reasoning } };
      if (!reason) throw new SDKError('INCOMPLETE_STREAM', 'OpenAI stream ended without finish_reason', true);
      yield { type: 'finish', reason: finishReason(reason) };
    }
  };
}
function anthropicMessages(request: ModelRequest): unknown[] {
  const result: Array<{ role: string; content: unknown[] }> = [];
  for (const message of request.messages.filter(m => m.role !== 'system')) {
    const role = message.role === 'tool' ? 'user' : message.role;
    const content: unknown[] = message.role === 'tool'
      ? [{ type: 'tool_result', tool_use_id: message.toolCallId, content: message.content }]
      : [
          ...(message.native && typeof message.native === 'object' && !Array.isArray(message.native) && Array.isArray(message.native.thinking) ? message.native.thinking : []),
          ...(message.content ? [{ type: 'text', text: message.content }] : []),
          ...(message.toolCalls ?? []).map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments.status === 'valid' ? c.arguments.value : {} }))
        ];
    const previous = result.at(-1);
    if (previous?.role === role) previous.content.push(...content);
    else result.push({ role, content });
  }
  return result;
}
export function createAnthropicAdapter(options: ProviderOptions): ModelAdapter {
  return {
    id: 'anthropic',
    async *stream(request, signal): AsyncGenerator<ModelEvent> {
      const key = await options.apiKey();
      const response = await requestStream(`${(options.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`, {
        'x-api-key': key, 'anthropic-version': '2023-06-01'
      }, {
        model: request.model, max_tokens: request.maxOutputTokens, stream: true,
        system: request.messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n'),
        messages: anthropicMessages(request),
        ...(request.tools.length ? { tools: request.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) } : {})
      }, signal, options.fetch ?? globalThis.fetch);
      const calls = new Map<number, string>();
      const thinking = new Map<number, Record<string, string>>();
      let reason: string | undefined, stopped = false;
      for await (const frame of parseSSE(response.body!, signal)) {
        const data = JSON.parse(frame.data);
        if (data.type === 'error') throw new SDKError('PROVIDER_ERROR', String(data.error?.message ?? 'Provider error'), data.error?.type === 'overloaded_error');
        if (data.type === 'message_start' && data.message?.usage) yield { type: 'usage', usage: {
          inputTokens: data.message.usage.input_tokens, outputTokens: data.message.usage.output_tokens,
          cacheReadTokens: data.message.usage.cache_read_input_tokens, cacheWriteTokens: data.message.usage.cache_creation_input_tokens
        } };
        if (data.type === 'content_block_start') {
          const block = data.content_block;
          if (block.type === 'tool_use') { calls.set(data.index, block.id); yield { type: 'tool.start', id: block.id, name: block.name }; }
          if (block.type === 'thinking') thinking.set(data.index, { type: 'thinking', thinking: block.thinking ?? '', signature: block.signature ?? '' });
          if (block.type === 'redacted_thinking') thinking.set(data.index, { type: 'redacted_thinking', data: block.data });
        }
        if (data.type === 'content_block_delta') {
          if (data.delta.type === 'text_delta') yield { type: 'text', delta: data.delta.text };
          if (data.delta.type === 'input_json_delta') {
            const id = calls.get(data.index);
            if (!id) throw new SDKError('INVALID_STREAM', 'Unknown Anthropic tool index');
            yield { type: 'tool.delta', id, delta: data.delta.partial_json };
          }
          const block = thinking.get(data.index);
          if (block && data.delta.type === 'thinking_delta') block.thinking = (block.thinking ?? '') + data.delta.thinking;
          if (block && data.delta.type === 'signature_delta') block.signature = (block.signature ?? '') + data.delta.signature;
        }
        if (data.type === 'message_delta') {
          reason = data.delta?.stop_reason ?? reason;
          if (data.usage) yield { type: 'usage', usage: { inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens } };
        }
        if (data.type === 'message_stop') stopped = true;
      }
      if (!stopped || !reason) throw new SDKError('INCOMPLETE_STREAM', 'Anthropic stream ended without terminal message', true);
      if (thinking.size) yield { type: 'native', value: { thinking: [...thinking.values()] } as JsonValue };
      yield { type: 'finish', reason: finishReason(reason) };
    }
  };
}
