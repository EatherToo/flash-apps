import { createBrowserHost, installWorkerHost } from '@flash/agent-loop/browser';
import type { MessageEndpoint } from '@flash/agent-loop/browser';
import { createScriptedModel, textResponse } from '@flash/agent-loop/testing';

installWorkerHost({
  endpoint: globalThis as unknown as MessageEndpoint,
  async factory(config) {
    const databaseName = config && typeof config === 'object' && !Array.isArray(config) && typeof config.databaseName === 'string'
      ? config.databaseName : 'flash-worker';
    const host = await createBrowserHost({ databaseName });
    const session = await host.createSession({ model: createScriptedModel([textResponse('worker demo completed')]), modelId: 'scripted' });
    const close = session.close.bind(session);
    session.close = async () => { await close(); await host.close(); };
    return session;
  }
});
