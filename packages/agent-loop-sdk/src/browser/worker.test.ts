import { describe, expect, it } from 'vitest';
import { createWorkerClient, installWorkerHost } from './worker.js';
import { createSession } from '../session.js';
import type { ModelAdapter } from '../contracts.js';

describe('data-only Worker RPC', () => {
  it('creates sessions, runs models and reads snapshots through a real MessageChannel', async () => {
    const channel = new MessageChannel();
    const model: ModelAdapter = { id: 'test', async *stream() { yield { type: 'text', delta: 'worker result' }; yield { type: 'finish', reason: 'stop' }; } };
    const server = installWorkerHost({ endpoint: channel.port2, factory: async () => createSession({ model, modelId: 'm' }) });
    const client = createWorkerClient(channel.port1);
    try {
      const session = await client.createSession({});
      const run = await session.start({ text: 'hello' });
      expect((await run.result).status).toBe('completed');
      expect((await session.getSnapshot()).messages.at(-1)?.content).toBe('worker result');
      await session.close();
      await expect(session.start({ text: 'late' })).rejects.toThrow();
    } finally { client.close(); await server.close(); channel.port1.close(); channel.port2.close(); }
  });

  it('supports remote cancellation without serializing functions or AbortSignals', async () => {
    const channel = new MessageChannel();
    const model: ModelAdapter = { id: 'test', async *stream(_request, signal) {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      signal.throwIfAborted();
    } };
    const server = installWorkerHost({ endpoint: channel.port2, factory: async () => createSession({ model, modelId: 'm' }) });
    const client = createWorkerClient(channel.port1);
    try {
      const session = await client.createSession({});
      const run = await session.start({ text: 'wait' });
      await run.cancel();
      expect((await run.result).status).toBe('cancelled');
    } finally { client.close(); await server.close(); channel.port1.close(); channel.port2.close(); }
  });
});
