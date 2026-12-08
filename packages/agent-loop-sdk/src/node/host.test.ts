import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNodeHost } from './host.js';
import type { ModelAdapter } from '../contracts.js';
import { createWorkspaceTools } from '../workspace-tools.js';

describe('Node host composition', () => {
  it('provides exact-match editing, glob and literal grep against the same workspace', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-toolset-'));
    const host = await createNodeHost({ projectRoot: join(directory, 'p'), stateDirectory: join(directory, 's'), persistence: 'memory' });
    const ctx = { invocationId: 'seed', runId: 'r', signal: new AbortController().signal, emitProgress() {} };
    try {
      const tools = createWorkspaceTools(host.workspace);
      const run = (name: string, input: unknown) => tools.find(t => t.name === name)!.execute(input as never, ctx);
      const revision = (await host.workspace.listFiles()).revision;
      await run('write_files', { expectedRevision: revision, files: [{ path: 'src/a.js', content: 'const a = 1;' }] });
      expect((await run('glob', { pattern: '**/*.js' })).content).toContain('src/a.js');
      expect((await run('grep', { query: 'const a', include: '**/*.js' })).content).toContain('const a = 1;');
      const [file] = await host.workspace.readFiles(['src/a.js']);
      ctx.invocationId = 'edit';
      await run('edit_file', { path: 'src/a.js', expectedHash: file!.hash, oldText: 'a = 1', newText: 'a = 2' });
      expect((await host.workspace.readFiles(['src/a.js']))[0]!.content).toContain('a = 2');
    } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
  });
  it('creates a local file through the model loop and resumes persisted history', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-host-'));
    const host = await createNodeHost({ projectRoot: join(directory, 'project'), stateDirectory: join(directory, 'state'), persistence: 'sqlite' });
    let step = 0;
    const revision = (await host.workspace.listFiles()).revision;
    const model: ModelAdapter = { id: 'test', async *stream() {
      if (step++ === 0) {
        yield { type: 'tool.start', id: 'w', name: 'write_files' };
        yield { type: 'tool.delta', id: 'w', delta: JSON.stringify({ expectedRevision: revision, files: [{ path: 'main.js', content: 'console.log("hello")' }] }) };
        yield { type: 'finish', reason: 'tool_calls' };
      } else { yield { type: 'text', delta: 'done' }; yield { type: 'finish', reason: 'stop' }; }
    } };
    try {
      const session = await host.createSession({ sessionId: 'local', model, modelId: 'm', authorize: async () => true });
      expect((await (await session.start({ text: 'write a file' })).result).status).toBe('completed');
      expect(await readFile(join(directory, 'project/main.js'), 'utf8')).toContain('hello');
      await session.close();
      const reopened = await host.openSession({ sessionId: 'local', model, modelId: 'm' });
      expect(reopened.snapshot().messages.at(-1)?.content).toBe('done');
    } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
  });

  it('exposes no shell tool by default and keeps session resources isolated', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-host-'));
    const host = await createNodeHost({ projectRoot: join(directory, 'p'), stateDirectory: join(directory, 's'), persistence: 'memory' });
    const names: string[][] = [];
    const model: ModelAdapter = { id: 'test', async *stream(request) { names.push(request.tools.map(t => t.name)); yield { type: 'finish', reason: 'stop' }; } };
    try {
      const a = await host.createSession({ model, modelId: 'm' });
      const b = await host.createSession({ model, modelId: 'm' });
      await a.close();
      await (await b.start({ text: 'inspect' })).result;
      expect(names[0]).toContain('read_files');
      expect(names[0]).not.toContain('run_shell');
      expect(names[0]).not.toContain('run_command');
    } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
