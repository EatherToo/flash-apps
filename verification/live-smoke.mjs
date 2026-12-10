/**
 * Opt-in live checks. Credentials are read only from the process environment.
 * Usage: FLASH_LIVE_API_KEY=... FLASH_LIVE_MODEL=... node verification/live-smoke.mjs tool,vision,context
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import {
  OpenAIChatProvider, createSession, openSession, createMemoryJournal,
  imageFromBytes, jsonData, messageText
} from '../packages/agent-loop-sdk/dist/index.js';

const apiKey = process.env.FLASH_LIVE_API_KEY;
const modelId = process.env.FLASH_LIVE_MODEL;
const baseUrl = process.env.FLASH_LIVE_BASE_URL ?? 'https://cubapi.codemao.cn/v1';
if (!apiKey || !modelId) throw new Error('Set FLASH_LIVE_API_KEY and FLASH_LIVE_MODEL before explicitly running live tests.');
const selected = (process.argv[2] ?? 'text,tool,vision,context').split(',');
if (selected.some(name => !['text', 'tool', 'vision', 'context'].includes(name))) throw new Error('Unknown live test case');
const redact = value => JSON.stringify(value).replaceAll(apiKey, '[REDACTED]');
const reports = [];
let currentWire = [], currentResult, currentResponse;

function createModel() {
  const wire = [];
  currentWire = wire;
  return {
    wire,
    adapter: new OpenAIChatProvider({
      apiKey: () => apiKey, baseUrl,
      fetch: async (url, options) => {
        const started = Date.now();
        const response = await fetch(url, options);
        const entry = { status: response.status, durationMs: Date.now() - started };
        if (!response.ok) entry.error = (await response.clone().text()).replaceAll(apiKey, '[REDACTED]').slice(0, 1500);
        wire.push(entry);
        return response;
      }
    })
  };
}
const limits = {
  maxOutputTokens: 1024, maxAttemptsPerStep: 1, maxModelCalls: 2, maxTotalAttempts: 2,
  maxAuxiliaryCalls: 1, modelRequestTimeoutMs: 45000, maxRunDurationMs: 100000
};
function answer(session) {
  const message = session.snapshot().messages.findLast(value => value.role === 'assistant');
  currentResponse = message ? messageText(message.content).trim() : null;
  return currentResponse;
}
function passed(result) {
  currentResult = result;
  assert.equal(result.status, 'completed', `Run failed: ${result.reason}: ${result.error ?? ''}`);
  assert.equal(result.unresolvedInvocations.length, 0);
}
async function withSession(options, body) {
  const session = await createSession(options);
  try { return await body(session); } finally { await session.close(); }
}

function testPng() {
  const width = 256, height = 128;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * (1 + width * 3) + 1 + x * 3;
    const rgb = x < width / 2 ? [0, 0, 255] : [255, 255, 0];
    rows.set(rgb, offset);
  }
  const crc32 = bytes => {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (name, data) => {
    const type = Buffer.from(name), length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
    return Buffer.concat([length, type, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return imageFromBytes(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))
  ]));
}

const cases = {
  async text() {
    const { adapter, wire } = createModel();
    return withSession({ model: adapter, modelId, limits: { ...limits, maxModelCalls: 1, maxTotalAttempts: 1 } }, async session => {
      const result = await (await session.start({ text: 'Reply exactly LIVE_TEXT_OK. No other words.' })).result;
      passed(result); assert.equal(answer(session), 'LIVE_TEXT_OK');
      return { result, response: answer(session), wire };
    });
  },
  async tool() {
    const { adapter, wire } = createModel();
    const proof = `TOOL_${randomBytes(5).toString('hex')}`;
    const executed = [];
    const tool = {
      name: 'verify_sum', description: 'Add a and b, and return a proof string available only from this local tool.',
      inputSchema: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'], additionalProperties: false },
      effect: 'read', execution: 'exclusive',
      async execute(input) {
        executed.push(input);
        return { outcome: 'succeeded', content: JSON.stringify({ value: input.a + input.b, proof }) };
      }
    };
    return withSession({ model: adapter, modelId, tools: [tool], limits }, async session => {
      const result = await (await session.start({ text: 'You must call verify_sum with a=19 and b=23. After reading its result, reply only "<value> <proof>". Do not invent the proof.' })).result;
      passed(result); assert.deepEqual(executed, [{ a: 19, b: 23 }]);
      assert.equal(answer(session), `42 ${proof}`);
      return { result, response: answer(session), toolExecutions: executed.length, wire };
    });
  },
  async vision() {
    const { adapter, wire } = createModel();
    return withSession({ model: adapter, modelId, limits: { ...limits, maxModelCalls: 1, maxTotalAttempts: 1 } }, async session => {
      const result = await (await session.start({
        text: 'Name the dominant solid color of the LEFT half and the RIGHT half of the attached image. Reply only LEFT_COLOR,RIGHT_COLOR using uppercase English color names. Do not guess if no image is present.',
        images: [testPng()]
      })).result;
      passed(result); assert.equal(answer(session)?.replace(/\s+/g, '').toUpperCase(), 'BLUE,YELLOW');
      return { result, response: answer(session), image: 'locally-generated 256x128 RGB PNG', wire };
    });
  },
  async context() {
    const { adapter, wire } = createModel();
    const journal = createMemoryJournal(), sessionId = 'live-context';
    const writer = await journal.openWriter(sessionId);
    await writer.commit({ commandId: 'seed', expectedSequence: 0, events: [
      { type: 'message.committed', payload: jsonData({ message: {
        id: 'old-goal', role: 'user', content: 'We agreed that the exact export filename is account-final.csv and empty cells must be preserved.'
      } }) },
      { type: 'message.committed', payload: jsonData({ message: {
        id: 'old-work', role: 'assistant', content: 'Reviewed CSV formatting and column mappings. '.repeat(150)
      } }) }
    ] });
    await writer.close();
    const session = await openSession({
      sessionId, journal, model: adapter, modelId,
      limits: { ...limits, maxModelCalls: 1 },
      // Deliberately low test thresholds to exercise compaction, not a claim about the server's actual window.
      context: {
        contextWindowTokens: 8192, safetyMarginTokens: 0, triggerRatio: 0.25, targetRatio: 0.20,
        keepRecentGroups: 1, summaryMaxOutputTokens: 1024
      }
    });
    try {
      const result = await (await session.start({ text: 'What exact export filename did we agree on? Reply only that filename.' })).result;
      passed(result); assert.equal(answer(session), 'account-final.csv');
      const events = await journal.read(sessionId);
      const replacements = events.filter(event => event.type === 'context.compacted');
      assert.equal(replacements.length, 1);
      const purposes = session.snapshot().usage.map(usage => usage.purpose);
      assert.deepEqual(purposes, ['compaction', 'main']);
      return { result, response: answer(session), purposes, compactions: replacements.length, wire };
    } finally { await session.close(); }
  }
};

for (const name of selected) {
  const started = Date.now();
  currentWire = []; currentResult = undefined; currentResponse = undefined;
  try {
    const detail = await cases[name]();
    const report = { case: name, status: 'passed', model: modelId, durationMs: Date.now() - started, ...detail };
    reports.push(report); console.log(redact(report));
  } catch (error) {
    const report = { case: name, status: 'failed', model: modelId, durationMs: Date.now() - started, error: error instanceof Error ? error.message : String(error), result: currentResult, response: currentResponse, wire: currentWire };
    reports.push(report); console.log(redact(report));
    process.exitCode = 1;
    // A service outage should not fan out into more paid requests.
    if (/HTTP (401|403|429)|quota|rate.limit/i.test(report.error)) break;
  }
}
console.log(redact({ completed: reports.length, passed: reports.filter(report => report.status === 'passed').length, failed: reports.filter(report => report.status === 'failed').length }));
