import 'fake-indexeddb/auto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMemoryJournal } from './journal.js';
import { createSQLiteJournal } from './node/sqlite.js';
import { createIndexedDBJournal, createMemoryOwnership } from './browser/storage.js';
import { createSession, openSession } from './session.js';
import { createWorkerClient, installWorkerHost } from './browser/worker.js';
import { imageFromBytes, messageImages } from './images.js';
import { PNG_BYTES } from './testing-images.js';
import type { ModelAdapter } from './contracts.js';
import type { JournalStore } from './journal.js';

function largeImage() {
  const bytes = new Uint8Array(900_000);
  bytes.set(PNG_BYTES);
  return imageFromBytes(bytes);
}
const factories: Array<{ name: string; open(): Promise<{ store: JournalStore; close(): Promise<void> }> }> = [
  { name: 'memory', async open() { return { store: createMemoryJournal(), async close() {} }; } },
  { name: 'SQLite', async open() {
    const directory = await mkdtemp(join(tmpdir(), 'flash-vision-'));
    const store = createSQLiteJournal(join(directory, 'sessions.sqlite'));
    return { store, async close() { store.dispose(); await rm(directory, { recursive: true, force: true }); } };
  } },
  { name: 'IndexedDB', async open() {
    const store = await createIndexedDBJournal({ databaseName: crypto.randomUUID(), ownership: createMemoryOwnership() });
    return { store, close: () => store.dispose() };
  } }
];

describe('image storage and Worker conformance', () => {
  for (const factory of factories) it(`preserves large image bytes and native model parts in ${factory.name}`, async () => {
    const { store, close } = await factory.open();
    const image = largeImage();
    const seen: number[] = [];
    const model: ModelAdapter = { id: 'vision', supportsImages: true, async *stream(request) {
      const stored = messageImages(request.messages[0]!.content)[0]!;
      seen.push(stored.source.type === 'base64' ? stored.source.data.length : -1);
      yield { type: 'finish', reason: 'stop' };
    } };
    let session = await createSession({ sessionId: 'photo', journal: store, model, modelId: 'vision' });
    try {
      expect((await (await session.start({ images: [image] })).result).status).toBe('completed');
      await session.close();
      session = await openSession({ sessionId: 'photo', journal: store, model, modelId: 'vision' });
      await (await session.start({ text: 'look again' })).result;
      expect(seen).toEqual([1_200_000, 1_200_000]);
      expect(messageImages(session.snapshot().messages[0]!.content)[0]).toEqual(image);
    } finally { await session.close(); await close(); }
  });

  it('passes images larger than 1 MiB through the data-only Worker protocol', async () => {
    const channel = new MessageChannel();
    let imageLength = 0;
    const model: ModelAdapter = { id: 'vision', async *stream(request) {
      const image = messageImages(request.messages[0]!.content)[0]!;
      imageLength = image.source.type === 'base64' ? image.source.data.length : 0;
      yield { type: 'finish', reason: 'stop' };
    } };
    const server = installWorkerHost({ endpoint: channel.port2, factory: async () => createSession({ model, modelId: 'vision' }) });
    const client = createWorkerClient(channel.port1);
    try {
      const session = await client.createSession({});
      const run = await session.start({ images: [largeImage()] });
      expect((await run.result).status).toBe('completed');
      expect(imageLength).toBe(1_200_000);
      expect(messageImages((await session.getSnapshot()).messages[0]!.content)).toHaveLength(1);
      await session.close();
    } finally { client.close(); await server.close(); channel.port1.close(); channel.port2.close(); }
  });
});
