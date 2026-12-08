import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import * as sdk from './index.js';
import * as browser from './browser.js';
import * as node from './node.js';

describe('public package boundaries', () => {
  it('exports usable root, browser, Node and test factories', () => {
    expect(sdk.createSession).toBeTypeOf('function');
    expect(browser.createBrowserHost).toBeTypeOf('function');
    expect(browser.createSandboxRuntime).toBeTypeOf('function');
    expect(browser.installWorkerHost).toBeTypeOf('function');
    expect(node.createNodeHost).toBeTypeOf('function');
    expect(node.createNodeMcpConnector).toBeTypeOf('function');
  });

  it('bundles Browser + Skills + MCP without Node shims, SQLite or stdio', async () => {
    const result = await build({
      entryPoints: [fileURLToPath(new URL('./browser.ts', import.meta.url))],
      bundle: true, platform: 'browser', format: 'esm', write: false, metafile: true,
      logLevel: 'silent'
    });
    const inputs = Object.keys(result.metafile!.inputs);
    expect(inputs.some(path => /shimsNode|\/node\/|\/stdio[./]|node:/.test(path))).toBe(false);
    expect(result.outputFiles[0]!.text).not.toContain('node:sqlite');
    expect(result.outputFiles[0]!.text).not.toContain('node:child_process');
  });
});
