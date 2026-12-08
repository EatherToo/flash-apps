import { describe, expect, it } from 'vitest';
import { groupMessages } from './context.js';
import { createSession, openSession } from './session.js';
import { createMemoryJournal } from './journal.js';
import { createScriptedModel, textResponse } from './testing.js';

describe('compaction and complete tool groups', () => {
  it('keeps assistant calls and tool results together and rejects orphaned results', () => {
    const groups = groupMessages([
      { role: 'user', content: 'goal' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read', arguments: { status: 'valid', value: {} } }] },
      { role: 'tool', toolCallId: 'a', content: 'result' },
      { role: 'assistant', content: 'done' }
    ]);
    expect(groups.map(g => g.length)).toEqual([1, 2, 1]);
    expect(() => groupMessages([{ role: 'tool', toolCallId: 'orphan', content: 'bad' }])).toThrow();
  });

  it('charges compaction and restores exactly the committed compacted context', async () => {
    const journal = createMemoryJournal();
    const session = await createSession({ sessionId: 'context', journal, modelId: 'm',
      model: createScriptedModel([textResponse('one'), textResponse('two'), textResponse('Goal: retain the CSV column order.')]) });
    await (await session.start({ text: 'keep column order' })).result;
    await (await session.start({ text: 'next' })).result;
    await session.compact({ keepRecentGroups: 2 });
    const snapshot = session.snapshot();
    expect(snapshot.messages[0]?.content).toContain('Goal: retain');
    expect(snapshot.usage.some(u => u.purpose === 'compaction')).toBe(true);
    await session.close();
    const restored = await openSession({ sessionId: 'context', journal, modelId: 'm', model: createScriptedModel([]) });
    expect(restored.snapshot().messages).toEqual(snapshot.messages);
    await restored.close();
  });
});
