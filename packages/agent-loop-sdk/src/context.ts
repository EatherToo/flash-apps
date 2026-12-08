import { SDKError } from './contracts.js';
import type { Message } from './contracts.js';

/** Complete, canonically ordered assistant/tool groups are the only legal truncation boundary. */
export function groupMessages(messages: readonly Message[]): Message[][] {
  const groups: Message[][] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === 'tool') throw new SDKError('CORRUPT_CONTEXT', 'Orphaned tool result in model history');
    if (message.role !== 'assistant' || !message.toolCalls?.length) { groups.push([message]); continue; }
    const results = new Map<string, Message>();
    while (messages[i + 1]?.role === 'tool') {
      const next = messages[++i]!;
      if (!next.toolCallId || results.has(next.toolCallId)) throw new SDKError('CORRUPT_CONTEXT', 'Duplicate or unidentified tool result');
      results.set(next.toolCallId, next);
    }
    if (results.size !== message.toolCalls.length || message.toolCalls.some(c => !results.has(c.id))) throw new SDKError('CORRUPT_CONTEXT', 'Incomplete tool group');
    groups.push([message, ...message.toolCalls.map(call => results.get(call.id)!)]);
  }
  return groups;
}

export function planCompaction(messages: readonly Message[], keepRecentGroups: number): { head: Message[]; tail: Message[] } | undefined {
  if (!Number.isSafeInteger(keepRecentGroups) || keepRecentGroups < 1) throw new SDKError('INVALID_LIMIT', 'Keep at least one complete message group');
  const groups = groupMessages(messages);
  if (groups.length <= keepRecentGroups) return;
  return { head: groups.slice(0, -keepRecentGroups).flat(), tail: groups.slice(-keepRecentGroups).flat() };
}
