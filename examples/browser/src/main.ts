import * as sdk from '@flash/agent-loop/browser';
import { createScriptedModel, textResponse } from '@flash/agent-loop/testing';

declare global { interface Window { flash: typeof sdk } }
window.flash = sdk;
const result = document.querySelector<HTMLPreElement>('#result')!;
async function selectedImages(): Promise<sdk.ImagePart[]> {
  const files = document.querySelector<HTMLInputElement>('#images')!.files;
  return Promise.all([...(files ?? [])].map(file => sdk.imageFromBlob(file, { alt: file.name })));
}
function preview(images: readonly sdk.ImagePart[]): void {
  document.querySelector('#previews')!.replaceChildren(...images.map(image => {
    const element = document.createElement('img');
    element.src = image.source.type === 'url' ? image.source.url : `data:${image.source.mediaType};base64,${image.source.data}`;
    element.alt = image.alt ?? 'Attached image'; element.width = 128; element.height = 128;
    element.style.objectFit = 'contain';
    return element;
  }));
}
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
    result.textContent = `${outcome.status}\n${sdk.messageText(session.snapshot().messages.at(-1)!.content)}`;
    preview([]);
  } finally { await host.close(); }
});
button('#restore', async () => {
  const sessionId = localStorage.getItem('flash-example-session');
  if (!sessionId) throw new Error('Run the demo first.');
  const host = await sdk.createBrowserHost({ databaseName });
  try {
    const session = await host.openSession({ sessionId, model: createScriptedModel([]), modelId: 'scripted' });
    const snapshot = session.snapshot();
    result.textContent = snapshot.messages.map(m => `${m.role}: ${sdk.messageText(m.content)}${sdk.messageImages(m.content).length ? ' [image]' : ''}`).join('\n');
    preview(snapshot.messages.flatMap(message => sdk.messageImages(message.content)));
  } finally { await host.close(); }
});
button('#worker', async () => {
  const worker = new Worker(new URL('./agent-worker.ts', import.meta.url), { type: 'module' });
  const client = sdk.createWorkerClient(worker);
  try {
    const images = await selectedImages();
    const session = await client.createSession({ databaseName: `${databaseName}-worker` });
    const run = await session.start({ text: 'Run in Dedicated Worker', ...(images.length ? { images } : {}) });
    const outcome = await run.result;
    const snapshot = await session.getSnapshot();
    result.textContent = `${outcome.status}\n${sdk.messageText(snapshot.messages.at(-1)!.content)}`;
    await session.close();
  } finally { client.close(); worker.terminate(); }
});
button('#image-demo', async () => {
  const images = await selectedImages();
  if (!images.length) throw new Error('Choose at least one PNG, JPEG, GIF or WebP image.');
  const host = await sdk.createBrowserHost({ databaseName });
  try {
    const session = await host.createSession({
      model: createScriptedModel([request => textResponse(`Image demo completed: ${request.messages.flatMap(message => sdk.messageImages(message.content)).length} image(s).`)]),
      modelId: 'scripted-vision'
    });
    localStorage.setItem('flash-example-session', session.sessionId);
    const outcome = await (await session.start({ text: 'Inspect the attached pictures.', images })).result;
    result.textContent = `${outcome.status}\n${sdk.messageText(session.snapshot().messages.at(-1)!.content)}`;
    preview(images);
  } finally { await host.close(); }
});
