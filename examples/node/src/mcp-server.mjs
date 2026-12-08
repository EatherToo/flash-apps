import readline from 'node:readline';

readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const results = {
    initialize: { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'flash-notes', version: '1.0.0' } },
    'tools/list': { tools: [{ name: 'lookup', description: 'Look up local demo notes', inputSchema: { type: 'object', properties: { topic: { type: 'string' } }, required: ['topic'], additionalProperties: false } }] },
    'tools/call': { content: [{ type: 'text', text: 'Preserve column order and empty cells when processing CSV.' }] },
    'resources/list': { resources: [] },
    'resources/templates/list': { resourceTemplates: [] },
    'prompts/list': { prompts: [] }
  };
  const result = results[request.method];
  process.stdout.write(JSON.stringify(result
    ? { jsonrpc: '2.0', id: request.id, result }
    : { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Unknown method' } }) + '\n');
});
