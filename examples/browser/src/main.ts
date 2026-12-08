import * as sdk from '@flash/agent-loop/browser';
import { createScriptedModel, textResponse } from '@flash/agent-loop/testing';

declare global { interface Window { flash: typeof sdk } }
window.flash = sdk;
const result = document.querySelector<HTMLPreElement>('#result')!;
const button = (id: string, action: () => Promise<void>) => {
  document.querySelector<HTMLButtonElement>(id)!.onclick = () => {
    result.textContent = 'Running…';
    void action().catch(error => { result.textContent = error instanceof Error ? error.message : String(error); });
  };
};
const databaseName = 'flash-browser-example';
button('#run', async () => {
  const host = await sdk.createBrowserHost({ databaseName, runtimeBridge: sdk.createSandboxRuntime() });
  try {
    const session = await host.createSession({
      model: createScriptedModel([textResponse('Demo completed')]), modelId: 'scripted'
    });
    localStorage.setItem('flash-example-session', session.sessionId);
    const run = await session.start({ text: 'Run the local demo' });
    const outcome = await run.result;
    result.textContent = `${outcome.status}\n${session.snapshot().messages.at(-1)?.content}`;
  } finally { await host.close(); }
});
button('#restore', async () => {
  const sessionId = localStorage.getItem('flash-example-session');
  if (!sessionId) throw new Error('Run the demo first.');
  const host = await sdk.createBrowserHost({ databaseName });
  try {
    const session = await host.openSession({ sessionId, model: createScriptedModel([]), modelId: 'scripted' });
    result.textContent = session.snapshot().messages.map(m => `${m.role}: ${m.content}`).join('\n');
  } finally { await host.close(); }
});
button('#worker', async () => {
  const worker = new Worker(new URL('./agent-worker.ts', import.meta.url), { type: 'module' });
  const client = sdk.createWorkerClient(worker);
  try {
    const session = await client.createSession({ databaseName: `${databaseName}-worker` });
    const run = await session.start({ text: 'Run in Dedicated Worker' });
    const outcome = await run.result;
    const snapshot = await session.getSnapshot();
    result.textContent = `${outcome.status}\n${snapshot.messages.at(-1)?.content}`;
    await session.close();
  } finally { client.close(); worker.terminate(); }
});
