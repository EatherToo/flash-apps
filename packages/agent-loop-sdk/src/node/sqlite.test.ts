import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSQLiteJournal } from './sqlite.js';

describe('SQLite journal', () => {
  it('rejects an oversized serialized event without advancing the journal sequence', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-sqlite-limit-'));
    const journal = createSQLiteJournal(join(directory, 'session.sqlite'), { maxEventBytes: 128 });
    try {
      const writer = await journal.openWriter('s');
      await expect(writer.commit({
        commandId: 'oversized',
        expectedSequence: 0,
        events: [{ type: 'run.started', runId: 'r', payload: { text: 'x'.repeat(256) } }],
      })).rejects.toMatchObject({ code: 'EVENT_TOO_LARGE' });
      expect(await journal.read('s')).toEqual([]);
      await writer.close();
    } finally { journal.dispose(); await rm(directory, { recursive: true, force: true }); }
  });

  it('persists commits, fences writers across store instances and checks command identity', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-sqlite-'));
    const file = join(directory, 'session.sqlite');
    const a = createSQLiteJournal(file);
    const b = createSQLiteJournal(file);
    try {
      const writer = await a.openWriter('s');
      await expect(b.openWriter('s')).rejects.toThrow(/writer|owned|busy/i);
      const command = { commandId: 'c', expectedSequence: 0, events: [{ type: 'run.started', runId: 'r', payload: {} }] };
      const receipt = await writer.commit(command);
      expect(await writer.commit(command)).toEqual(receipt);
      await expect(writer.commit({ ...command, events: [] })).rejects.toThrow();
      await writer.close();
      const replacement = await b.openWriter('s');
      expect(replacement.epoch).toBeGreaterThan(writer.epoch);
      await expect(writer.commit({ ...command, commandId: 'late' })).rejects.toThrow();
      expect((await b.read('s'))[0]).toMatchObject({ sequence: 1, type: 'run.started' });
      await replacement.close();
    } finally { a.dispose(); b.dispose(); await rm(directory, { recursive: true, force: true }); }
  });
});
