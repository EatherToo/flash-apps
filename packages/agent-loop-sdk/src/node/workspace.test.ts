import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NodeWorkspace, createNodeSkillSource } from './workspace.js';

describe('Node workspace and skill source', () => {
  it('checks revisions, persists idempotent receipts and rejects symlink escapes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-files-'));
    const root = join(directory, 'project'), state = join(directory, 'state');
    const workspace = await NodeWorkspace.create(root, state);
    try {
      const initial = await workspace.listFiles();
      const command = { operationId: 'op', expectedRevision: initial.revision, files: [{ path: 'main.js', content: 'export const x = 1;' }] };
      const result = await workspace.applyChanges(command);
      expect(await readFile(join(root, 'main.js'), 'utf8')).toContain('x = 1');
      expect(await workspace.applyChanges(command)).toMatchObject({ revision: result.revision, duplicate: true });
      await writeFile(join(root, 'main.js'), 'external edit');
      await expect(workspace.applyChanges({ ...command, operationId: 'op2', expectedRevision: result.revision })).rejects.toThrow(/revision|conflict/i);
      await writeFile(join(directory, 'secret'), 'not readable');
      await symlink(join(directory, 'secret'), join(root, 'escape'));
      await expect(workspace.readFiles(['escape'])).rejects.toThrow();
      await expect(workspace.readFiles(['../secret'])).rejects.toThrow();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('discovers configured skills and snapshots resource files without following external links', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-node-skills-'));
    const workspace = await NodeWorkspace.create(join(directory, 'skills'), join(directory, 'state'));
    try {
      const initial = await workspace.listFiles();
      await workspace.applyChanges({ operationId: 'seed', expectedRevision: initial.revision, files: [
        { path: 'csv/SKILL.md', content: '---\nname: csv\ndescription: CSV processing\n---\nUse the CSV rules.' },
        { path: 'csv/references/rules.md', content: 'keep blanks' }
      ] });
      const source = createNodeSkillSource('local', join(directory, 'skills'));
      expect((await source.discover())[0]?.id).toBe('local/csv');
      expect((await source.snapshot('local/csv')).files['csv/references/rules.md']).toBeUndefined();
      expect((await source.snapshot('local/csv')).files['references/rules.md']).toBe('keep blanks');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
