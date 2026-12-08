import { describe, expect, it } from 'vitest';
import { createMemoryJournal, projectSession } from './journal.js';

describe('journal commit and recovery', () => {
  it('enforces one writer, sequence, immutable data and command idempotency', async () => {
    const store = createMemoryJournal();
    const writer = await store.openWriter('s');
    await expect(store.openWriter('s')).rejects.toThrow();
    const command = { commandId: 'c', expectedSequence: 0, events: [{ type: 'run.started', runId: 'r', payload: {} }] };
    const receipt = await writer.commit(command);
    expect(receipt.lastSequence).toBe(1);
    expect(await writer.commit(command)).toEqual(receipt);
    await expect(writer.commit({ ...command, events: [] })).rejects.toThrow();
    await expect(writer.commit({ ...command, commandId: 'd' })).rejects.toThrow();
    const history = await store.read('s');
    history[0]!.payload = { changed: true };
    expect((await store.read('s'))[0]!.payload).toEqual({});
    await writer.close();
    const replacement = await store.openWriter('s');
    expect(replacement.epoch).toBeGreaterThan(writer.epoch);
    await expect(writer.commit({ ...command, commandId: 'late', expectedSequence: 1 })).rejects.toThrow();
    await replacement.close();
  });

  it('recovers unknown effects without executing them or losing completed results', () => {
    const events = [
      { sequence: 1, type: 'run.started', runId: 'r', payload: {} },
      { sequence: 2, type: 'tool.started', runId: 'r', payload: { invocationId: 'a' } },
      { sequence: 3, type: 'tool.settled', runId: 'r', payload: { invocationId: 'a', outcome: 'succeeded' } },
      { sequence: 4, type: 'tool.started', runId: 'r', payload: { invocationId: 'b' } }
    ];
    const projection = projectSession(events);
    expect(projection.interruptedRuns).toEqual(['r']);
    expect(projection.unresolvedInvocations).toEqual(['b']);
    expect(() => projectSession([{ ...events[0]!, sequence: 2 }])).toThrow();
  });
});
