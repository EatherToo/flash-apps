import { describe, expect, it } from 'vitest';
import { createSandboxRuntime } from './runtime.js';

describe('browser runtime boundary', () => {
  it('does not silently execute browser scripts on a Node host without DOM isolation', async () => {
    const runtime = createSandboxRuntime();
    await expect(runtime.runScript({ entry: 'scripts/a.js', files: { 'scripts/a.js': 'export function run(){return 1}' }, args: [], invocationId: 'i' }, {
      signal: new AbortController().signal, invocationId: 'i', runId: 'r', emitProgress() {}
    })).rejects.toThrow(/browser|DOM/i);
  });
});
