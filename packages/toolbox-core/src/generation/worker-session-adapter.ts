import { invariant } from "@flash/toolbox-contracts";
import type { UserInput, SessionPort } from "@flash/agent-loop";
import { ToolboxDatabase } from "../persistence/database";
import { openProjectAgent } from "./project-agent";

// Decorate only the existing public Session boundary; reuse SDK RPC/observations.
export function bindProductWorkerSession(
  agent: Awaited<ReturnType<typeof openProjectAgent>>,
  db: ToolboxDatabase,
  dispose?: () => void | Promise<void>,
): SessionPort {
  const session = agent.session;
  async function storedInput(input: UserInput) {
    const id = input.clientRequestId;
    invariant(id, "INPUT_NOT_STORED", "发送前需要先保存输入。");
    const stored = await db.inputDrafts.get(id);
    invariant(
      stored &&
        stored.text === (input.text ?? "") &&
        !input.content &&
        !input.images?.length,
      "INPUT_NOT_STORED",
      "输入尚未保存或内容已改变。",
    );
    invariant(
      stored.providerId === agent.modelRef.providerId &&
        stored.modelId === agent.modelRef.modelId,
      "MODEL_CHANGED",
      "输入模型与当前会话不一致。",
    );
    return {
      clientRequestId: id,
      text: stored.text,
      attachments: stored.attachments,
    };
  }
  return {
    sessionId: session.sessionId,
    snapshot: () => session.snapshot(),
    observe: () => session.observe(),
    steer: (input) => session.steer(input),
    cancelActive: (reason) => session.cancelActive(reason),
    respond: (id, answer) => session.respond(id, answer),
    start: async (input) => agent.start(await storedInput(input)),
    enqueue: async (input) => agent.enqueue(await storedInput(input)),
    cancelInput: (queueId, requestId) => agent.cancelQueued(queueId, requestId),
    resumeQueue: () => agent.resumeQueue(),
    waitForIdle: () => agent.waitForIdle(),
    async close() {
      try {
        await agent.close();
      } finally {
        await dispose?.();
      }
    },
  };
}
