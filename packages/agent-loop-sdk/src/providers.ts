import { SDKError } from './contracts.js';
import type { ModelAdapter, ModelEvent, ModelRequest, Message, JsonValue } from './contracts.js';
import { parseSSE } from './model.js';
import { contentParts, messageImages, messageText, normalizeMessageContent, validateImageMessages } from './images.js';
import type { ImagePart, MessageContent } from './images.js';

interface ProviderOptions {
  apiKey: () => string | Promise<string>;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  supportsImages?: boolean;
  contextWindowTokens?: number;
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
function openAIImage(image: ImagePart): unknown {
  return { type: 'image_url', image_url: {
    url: image.source.type === 'url' ? image.source.url : `data:${image.source.mediaType};base64,${image.source.data}`,
    ...(image.detail ? { detail: image.detail } : {})
  } };
}
function openAIContent(content: MessageContent): unknown {
  return typeof content === 'string' ? content : content.map(part => part.type === 'text' ? { type: 'text', text: part.text } : openAIImage(part));
}
function openAIMessage(message: Message): unknown {
  return {
    role: message.role, content: openAIContent(normalizeMessageContent(message.content, message.role)),
    ...(message.toolCalls?.length ? { tool_calls: message.toolCalls.map(c => ({
      id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments.status === 'valid' ? JSON.stringify(c.arguments.value) : '{}' }
    })) } : {}),
    ...(message.native && typeof message.native === 'object' && !Array.isArray(message.native) && message.native.reasoning_content
      ? { reasoning_content: message.native.reasoning_content } : {})
  };
}
function openAIMessages(messages: readonly Message[]): unknown[] {
  const output: unknown[] = [];
  let pendingImages: unknown[] = [];
  const flushImages = () => {
    if (pendingImages.length) output.push({ role: 'user', content: pendingImages });
    pendingImages = [];
  };
  for (const message of messages) {
    if (message.role !== 'tool') { flushImages(); output.push(openAIMessage(message)); continue; }
    const content = normalizeMessageContent(message.content, 'tool');
    const images = messageImages(content), text = messageText(content);
    output.push({
      role: 'tool', tool_call_id: message.toolCallId,
      content: text || (images.length ? `Tool returned ${images.length} image(s); see the following image content.` : '')
    });
    if (images.length) {
      pendingImages.push({ type: 'text', text: `Images returned by tool ${message.name ?? message.toolCallId ?? 'output'}:` }, ...images.map(openAIImage));
    }
  }
  flushImages();
  return output;
}
export function createOpenAIAdapter(options: ProviderOptions): ModelAdapter {
  return {
    id: 'openai',
    supportsImages: options.supportsImages ?? true,
    contextWindowTokens: options.contextWindowTokens,
    async *stream(request, signal) {
      validateImageMessages(request.messages, options.supportsImages);
      const key = await options.apiKey();
      const response = await requestStream(`${(options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`, { authorization: `Bearer ${key}` }, {
        model: request.model, messages: openAIMessages(request.messages), max_tokens: request.maxOutputTokens,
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
          inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens, contextTokens: data.usage.prompt_tokens,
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
function anthropicContent(content: MessageContent): unknown[] {
  return contentParts(content).map(part => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    return { type: 'image', source: part.source.type === 'url'
      ? { type: 'url', url: part.source.url }
      : { type: 'base64', media_type: part.source.mediaType, data: part.source.data } };
  });
}
function anthropicMessages(request: ModelRequest): unknown[] {
  const result: Array<{ role: string; content: unknown[] }> = [];
  for (const message of request.messages.filter(m => m.role !== 'system')) {
    const role = message.role === 'tool' ? 'user' : message.role;
    const normalized = normalizeMessageContent(message.content, message.role);
    const content: unknown[] = message.role === 'tool'
      ? [{ type: 'tool_result', tool_use_id: message.toolCallId, content: typeof normalized === 'string' ? normalized : anthropicContent(normalized) }]
      : [
          ...(message.native && typeof message.native === 'object' && !Array.isArray(message.native) && Array.isArray(message.native.thinking) ? message.native.thinking : []),
          ...anthropicContent(normalized),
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
    supportsImages: options.supportsImages ?? true,
    contextWindowTokens: options.contextWindowTokens,
    async *stream(request, signal): AsyncGenerator<ModelEvent> {
      validateImageMessages(request.messages, options.supportsImages);
      const key = await options.apiKey();
      const response = await requestStream(`${(options.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`, {
        'x-api-key': key, 'anthropic-version': '2023-06-01'
      }, {
        model: request.model, max_tokens: request.maxOutputTokens, stream: true,
        system: request.messages.filter(m => m.role === 'system').map(m => messageText(normalizeMessageContent(m.content, 'system'))).join('\n\n'),
        messages: anthropicMessages(request),
        ...(request.tools.length ? { tools: request.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) } : {})
      }, signal, options.fetch ?? globalThis.fetch);
      const calls = new Map<number, string>();
      const thinking = new Map<number, Record<string, string>>();
      let reason: string | undefined, stopped = false, cacheRead = 0, cacheWrite = 0;
      for await (const frame of parseSSE(response.body!, signal)) {
        const data = JSON.parse(frame.data);
        if (data.type === 'error') throw new SDKError('PROVIDER_ERROR', String(data.error?.message ?? 'Provider error'), data.error?.type === 'overloaded_error');
        if (data.type === 'message_start' && data.message?.usage) {
          cacheRead = data.message.usage.cache_read_input_tokens ?? 0;
          cacheWrite = data.message.usage.cache_creation_input_tokens ?? 0;
          yield { type: 'usage', usage: {
            inputTokens: data.message.usage.input_tokens, outputTokens: data.message.usage.output_tokens,
            cacheReadTokens: data.message.usage.cache_read_input_tokens, cacheWriteTokens: data.message.usage.cache_creation_input_tokens,
            contextTokens: (data.message.usage.input_tokens ?? 0) + cacheRead + cacheWrite
          } };
        }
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
          if (data.usage) yield { type: 'usage', usage: {
            inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens,
            ...(data.usage.input_tokens !== undefined ? { contextTokens: data.usage.input_tokens + cacheRead + cacheWrite } : {})
          } };
        }
        if (data.type === 'message_stop') stopped = true;
      }
      if (!stopped || !reason) throw new SDKError('INCOMPLETE_STREAM', 'Anthropic stream ended without terminal message', true);
      if (thinking.size) yield { type: 'native', value: { thinking: [...thinking.values()] } as JsonValue };
      yield { type: 'finish', reason: finishReason(reason) };
    }
  };
}
