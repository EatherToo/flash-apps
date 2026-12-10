import { expect, test } from '@playwright/test';
import { PNG_BASE64 } from '../packages/agent-loop-sdk/src/testing-images.js';

test('image upload is preserved across refresh and reaches the actual Dedicated Worker', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Images')).toBeVisible({ timeout: 1000 });
  await page.getByLabel('Images').setInputFiles({
    name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from(PNG_BASE64, 'base64')
  });
  await page.getByRole('button', { name: 'Run image demo' }).click();
  await expect(page.getByTestId('result')).toContainText('Image demo completed: 1 image(s)');
  await expect(page.locator('#previews img')).toHaveCount(1);
  await expect(page.locator('#previews img')).toHaveJSProperty('naturalWidth', 1);
  await expect(page.locator('#previews img')).toHaveJSProperty('naturalHeight', 1);
  await page.getByRole('button', { name: 'Run Worker demo' }).click();
  await expect(page.getByTestId('result')).toContainText('worker demo completed: 1 image(s)');
  await page.reload();
  await page.getByRole('button', { name: 'Restore session' }).click();
  await expect(page.getByTestId('result')).toContainText('Image demo completed: 1 image(s)');
  await expect(page.locator('#previews img')).toHaveCount(1);
});

test('real browser automatically summarizes image history using native OpenAI vision blocks', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async png => {
    const sdk = (window as any).flash;
    const databaseName = `auto-vision-${crypto.randomUUID()}`;
    const journal = await sdk.createIndexedDBJournal({ databaseName });
    const writer = await journal.openWriter('auto');
    const image = sdk.imageFromBase64(png, 'image/png');
    await writer.commit({ commandId: 'seed', expectedSequence: 0, events: [
      { type: 'message.committed', payload: { message: { id: 'old-image', role: 'user', content: [image] } } },
      { type: 'message.committed', payload: { message: { id: 'old-work', role: 'assistant', content: 'x'.repeat(1500) } } }
    ] });
    await writer.close();
    const bodies: any[] = [];
    const model = new sdk.OpenAIChatProvider({
      contextWindowTokens: 2000, apiKey: () => 'fake-key',
      fetch: async (_url: unknown, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        const text = bodies.length === 1 ? 'Earlier image: small PNG.' : 'done';
        return new Response([
          { choices: [{ delta: { content: text }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } }
        ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n');
      }
    });
    const host = await sdk.createBrowserHost({ databaseName });
    try {
      const session = await host.openSession({
        sessionId: 'auto', model, modelId: 'vision', limits: { maxOutputTokens: 100 },
        context: {
          safetyMarginTokens: 0, triggerRatio: 0.8, targetRatio: 0.5, keepRecentGroups: 1, summaryMaxOutputTokens: 100,
          estimateTokens: (request: any) => request.messages.reduce((n: number, message: any) => n + sdk.messageText(message.content).length + sdk.messageImages(message.content).length * 100, 0)
        }
      });
      const outcome = await (await session.start({ text: 'current user goal' })).result;
      const events = await journal.read('auto');
      return { outcome, bodies, replacements: events.filter((event: any) => event.type === 'context.compacted').length };
    } finally { await host.close(); await journal.dispose(); }
  }, PNG_BASE64);
  expect(result.outcome.status).toBe('completed');
  expect(result.replacements).toBe(1);
  expect(result.bodies).toHaveLength(2);
  expect(result.bodies[0].messages.some((message: any) => Array.isArray(message.content) && message.content.some((part: any) => part.type === 'image_url'))).toBe(true);
  expect(result.bodies[1].messages.some((message: any) => message.content === 'current user goal')).toBe(true);
  expect(result.outcome.usage.attempts).toBe(2);
});

test('browser host persists real IndexedDB history across a page reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run local demo' }).click();
  await expect(page.getByTestId('result')).toContainText('completed');
  await page.reload();
  await page.getByRole('button', { name: 'Restore session' }).click();
  await expect(page.getByTestId('result')).toContainText('Demo completed');
});

test('sandboxed browser skills execute JS but cannot access platform storage', async ({ page }) => {
  page.on('console', message => { if (message.type() === 'error') console.error(`Browser: ${message.text()}`); });
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const sdk = (window as any).flash;
    const runtime = sdk.createSandboxRuntime({ timeoutMs: 5000 });
    const controller = new AbortController();
    const ctx = { invocationId: 'i', runId: 'r', signal: controller.signal, emitProgress() {} };
    const normal = await runtime.runScript({ entry: 'scripts/run.js', files: { 'scripts/run.js': 'export function run(args){return {answer: Number(args[0]) * 2}}' }, args: ['21'], invocationId: 'i' }, ctx);
    const isolation = await runtime.runScript({ entry: 'scripts/run.js', files: { 'scripts/run.js': 'export async function run(){try { await indexedDB.databases(); return "LEAK"; } catch { return "isolated"; }}' }, args: [], invocationId: 'j' }, { ...ctx, invocationId: 'j' });
    return { normal, isolation, frames: document.querySelectorAll('iframe').length };
  });
  expect(result.normal).toMatchObject({ outcome: 'succeeded', content: '{"answer":42}' });
  expect(result.isolation.content).toBe('"isolated"');
  expect(result.frames).toBe(0);
});

test('actual Dedicated Worker runs the same session API', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Run Worker demo' }).click();
  await expect(page.getByTestId('result')).toContainText('worker demo completed');
});

test('browser MCP HTTP tools run through the same permission and result pipeline', async ({ page }) => {
  const methods: string[] = [];
  await page.route('https://mcp.fixture.test/mcp', async route => {
    const request = route.request();
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,authorization,mcp-protocol-version,mcp-session-id,mcp-method,mcp-name'
    };
    if (request.method() !== 'POST') { await route.fulfill({ status: request.method() === 'OPTIONS' ? 204 : 405, headers }); return; }
    const body = request.postDataJSON();
    methods.push(body.method);
    if (body.id === undefined) { await route.fulfill({ status: 202, headers }); return; }
    const results: Record<string, unknown> = {
      initialize: { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'browser-fixture', version: '1' } },
      'tools/list': { tools: [{ name: 'lookup', description: 'lookup', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false } }] },
      'tools/call': { content: [{ type: 'text', text: 'Browser MCP result' }] },
      'resources/list': { resources: [] }, 'resources/templates/list': { resourceTemplates: [] }, 'prompts/list': { prompts: [] }
    };
    await route.fulfill({ status: 200, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: results[body.method] ?? {} }) });
  });
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const sdk = (window as any).flash;
    const host = await sdk.createBrowserHost({
      databaseName: `mcp-${crypto.randomUUID()}`,
      mcp: { servers: [{ id: 'docs', transport: 'streamable-http', url: 'https://mcp.fixture.test/mcp', token: async () => 'test-secret' }] }
    });
    let count = 0;
    try {
      const model = { id: 'test', async *stream(request: any) {
        if (count++ === 0) {
          const tool = request.tools.find((t: any) => t.name.startsWith('mcp_docs_lookup_'));
          yield { type: 'tool.start', id: 'lookup', name: tool.name };
          yield { type: 'tool.delta', id: 'lookup', delta: '{"q":"csv"}' };
          yield { type: 'finish', reason: 'tool_calls' };
        } else { yield { type: 'text', delta: 'done' }; yield { type: 'finish', reason: 'stop' }; }
      } };
      const session = await host.createSession({ model, modelId: 'test', authorize: async () => true });
      const outcome = await (await session.start({ text: 'lookup docs' })).result;
      return { outcome, messages: session.snapshot().messages };
    } finally { await host.close(); }
  });
  expect(result.outcome.status).toBe('completed');
  expect(result.messages.some((message: any) => message.role === 'tool' && message.content === 'Browser MCP result')).toBe(true);
  expect(JSON.stringify(result)).not.toContain('test-secret');
  expect(methods).toContain('tools/call');
});
