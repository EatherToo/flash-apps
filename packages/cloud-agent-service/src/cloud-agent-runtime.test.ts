import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScriptedModel, textResponse, toolResponse } from "@flash/agent-loop/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalBlobStore } from "./local-blob-store";
import {
  OpenSandboxRunner,
  createOpenSandboxControlPlane,
  readOpenSandboxConfig,
} from "./opensandbox-runner";
import type {
  OpenSandboxConfig,
  OpenSandboxControlPlane,
  RemoteSandbox,
} from "./opensandbox-runner";
import { ProductStoreSqlite } from "./product-store-sqlite";
import { CloudAgentRuntime } from "./cloud-agent-runtime";
import { createModelCatalog } from "./model-catalog";

describe("CloudAgentRuntime", () => {
  let directory: string;
  let store: ProductStoreSqlite;
  let runtime: CloudAgentRuntime;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "flash-cloud-runtime-"));
    store = new ProductStoreSqlite(join(directory, "product.sqlite"));
  });

  afterEach(async () => {
    await runtime?.close();
    store?.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it("runs through the SDK Session, persists the terminal result, and enforces the cumulative token budget", async () => {
    runtime = new CloudAgentRuntime({
      store,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: testCatalog(
        createScriptedModel([textResponse("done", { inputTokens: 40, outputTokens: 20 })]),
        { maxModelCalls: 4, maxTotalTokens: 50 },
      ),
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });

    const accepted = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-1",
      text: "Say hello",
      modelId: "scripted",
    });
    const result = await accepted.completion;

    expect(result.reason).toBe("budget_limit");
    await expect(store.getOwnedRun("user-a", accepted.runId)).resolves.toMatchObject({
      state: "budget_exceeded",
      result: { runId: accepted.runId, reason: "budget_limit" },
    });
    await expect(store.getOwnedRun("user-b", accepted.runId)).resolves.toBeNull();
  });

  it("returns the original accepted Run when the same submission is retried", async () => {
    runtime = new CloudAgentRuntime({
      store,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: testCatalog(createScriptedModel([textResponse("done")]), { maxModelCalls: 2, maxTotalTokens: 1000 }),
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const command = {
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-1",
      text: "Say hello",
      modelId: "scripted",
    };

    const first = await runtime.submit(command);
    const retry = await runtime.submit(command);

    expect(retry).toMatchObject({ runId: first.runId, duplicate: true });
    await expect(retry.completion).resolves.toMatchObject({ runId: first.runId });
  });

  it("runs SDK tools in OpenSandbox and publishes command output only to observations", async () => {
    const blobs = new LocalBlobStore(join(directory, "blobs"), { maxBlobBytes: 1024 * 1024 });
    const remote = new FakeRemoteSandbox();
    const controlPlane: OpenSandboxControlPlane = {
      async create(options) {
        remote.metadata = options.metadata;
        return remote;
      },
      async findByAttemptId() {
        return [];
      },
      async close() {},
    };
    const sandboxRunner = new OpenSandboxRunner(store, controlPlane, openSandboxConfig);
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sourceRevision = project.draftRevision;
    const model = createScriptedModel([
      toolResponse("run_command", { operation: "test" }),
      toolResponse("write_files", {
        expectedRevision: sourceRevision,
        files: [{ path: "index.html", content: "<h1>Tested</h1>" }],
      }),
      textResponse("Tests passed"),
    ]);
    runtime = new CloudAgentRuntime({
      store,
      blobs,
      sandboxRunner,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: testCatalog(model, { maxModelCalls: 4, maxTotalTokens: 50_000 }),
    });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const accepted = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-sandbox",
      text: "Run the tests",
      modelId: "scripted",
    });

    const result = await accepted.completion;
    expect(result.reason).toBe("model_stop");
    expect(model.requests[0]?.tools.map(tool => tool.name)).toContain("run_command");
    const commandTool = model.requests[0]?.tools.find(tool => tool.name === "run_command");
    expect(commandTool?.inputSchema).toMatchObject({
      properties: { operation: { enum: ["check", "build", "test"] } },
      required: ["operation"],
    });
    expect(remote.runCommandCount).toBe(1);
    expect(remote.destroyed).toBe(true);
    expect(runtime.observations(accepted.runId, 0).events.map(event => event.event))
      .toContainEqual(expect.objectContaining({ type: "sandbox.stdout", text: "test output\n" }));
    await expect(store.getSandboxAttempt("user-a", accepted.submissionId))
      .resolves.toMatchObject({ state: "stopped" });
    const updatedProject = await store.getOwnedProject("user-a", project.id);
    expect(updatedProject?.draftRevision).not.toBe(sourceRevision);
    const files = await store.getRevisionFiles(project.id, updatedProject!.draftRevision);
    expect(files).not.toBeNull();
    const [file] = files!;
    const saved = await blobs.get(file!.blob);
    expect(new TextDecoder().decode(saved?.bytes)).toBe("<h1>Tested</h1>");
    await expect(store.getWorkspaceOperations({
      userId: "user-a",
      submissionId: accepted.submissionId,
    })).resolves.toMatchObject([{ state: "applied", changes: [{ path: "index.html" }] }]);
  });

  it("rejects image input for a text-only model without leaving a submission or writer lease behind", async () => {
    runtime = new CloudAgentRuntime({
      store,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: createModelCatalog({
        defaultModelId: "text-only",
        maxCostUsd: 10,
        maxSteps: 2,
        maxTotalTokens: 1000,
        models: [{
          id: "text-only",
          displayName: "Text only",
          provider: "openai-responses",
          modelId: "text-only",
          endpoint: "https://api.example.com/v1",
          apiKey: "test-only-key",
          adapter: createScriptedModel([textResponse("done")]),
          capabilities: { tools: true, images: false },
          pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1 },
        }],
      }),
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const command = {
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "image-request",
      text: "Use this screenshot",
      modelId: "text-only",
    };

    await expect(runtime.submit({
      ...command,
      images: [{ blob: "a".repeat(64), contentType: "image/png" }],
    })).rejects.toMatchObject({ code: "INVALID_MODEL_CAPABILITY" });

    const accepted = await runtime.submit(command);
    expect(accepted.duplicate).toBe(false);
    await accepted.completion;
  });

  it("refuses a model switch while a Run is active and does not consume the retried request ID", async () => {
    const slow = createGatedModel();
    const fast = createScriptedModel([textResponse("fast answer")]);
    runtime = new CloudAgentRuntime({
      store,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: createModelCatalog({
        defaultModelId: "slow",
        maxCostUsd: 10,
        maxSteps: 2,
        maxTotalTokens: 1000,
        models: [
          catalogEntry("slow", slow.adapter),
          catalogEntry("fast", fast),
        ],
      }),
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const first = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "first-request",
      text: "Start a slow Run",
      modelId: "slow",
    });
    await slow.started;

    await expect(runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "switch-request",
      text: "Switch while running",
      modelId: "fast",
    })).rejects.toMatchObject({ code: "MODEL_SWITCH_BUSY" });
    await expect(runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "same-model-request",
      text: "Queue on the same model",
      modelId: "slow",
    })).rejects.toMatchObject({ code: "SESSION_BUSY" });

    slow.release();
    await first.completion;

    const switched = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "switch-request",
      text: "Switch while running",
      modelId: "fast",
    });
    expect(switched.duplicate).toBe(false);
    await expect(switched.completion).resolves.toMatchObject({ status: "completed" });
    await expect(store.getOwnedSessionModel("user-a", sessionId)).resolves.toBe("fast");
    expect(fast.requests).toHaveLength(1);
  });

  it("restores a persisted Session with the newly selected model after a worker restart", async () => {
    const alpha = createScriptedModel([textResponse("alpha answer")]);
    const beta = createScriptedModel([textResponse("beta answer")]);
    const catalog = () => createModelCatalog({
      defaultModelId: "alpha",
      maxCostUsd: 10,
      maxSteps: 2,
      maxTotalTokens: 1000,
      models: [
        catalogEntry("alpha", alpha),
        catalogEntry("beta", beta),
      ],
    });
    runtime = new CloudAgentRuntime({
      store,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: catalog(),
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const first = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-1",
      text: "Answer with alpha",
      modelId: "alpha",
    });
    await first.completion;
    await expect(store.getOwnedSessionModel("user-a", sessionId)).resolves.toBe("alpha");
    await runtime.close();

    runtime = new CloudAgentRuntime({
      store,
      journalPath: join(directory, "sessions.sqlite"),
      catalog: catalog(),
    });
    const restored = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-2",
      text: "Continue with beta",
      modelId: "beta",
    });
    await expect(restored.completion).resolves.toMatchObject({ status: "completed" });
    expect(beta.requests).toHaveLength(1);
    await expect(store.getOwnedSessionModel("user-a", sessionId)).resolves.toBe("beta");
    await expect(runtime.submit({
      userId: "user-b",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-3",
      text: "Hijack the Session",
      modelId: "beta",
    })).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it.skipIf(process.env.CLOUD_OPENSANDBOX_E2E !== "1")(
    "runs an SDK Run against a real OpenSandbox server",
    async () => {
      const config = readOpenSandboxConfig(process.env);
      if (!config)
        throw new Error("OpenSandbox E2E requires CLOUD_OPENSANDBOX_URL, API_KEY, and IMAGE");
      const blobs = new LocalBlobStore(join(directory, "blobs"), { maxBlobBytes: 1024 * 1024 });
      const sandboxRunner = new OpenSandboxRunner(
        store,
        createOpenSandboxControlPlane(config),
        config,
      );
      const project = await store.createProject({ ownerUserId: "user-a", name: "Live sandbox" });
      const sourceRevision = project.draftRevision;
      const packageJson = JSON.stringify({
        scripts: { test: `node -e "console.log('sandbox-e2e-ok')"` },
      });
      const model = createScriptedModel([
        toolResponse("write_files", {
          expectedRevision: sourceRevision,
          files: [{ path: "package.json", content: packageJson }],
        }),
        toolResponse("run_command", { operation: "test" }),
        textResponse("Sandbox test completed"),
      ]);
      runtime = new CloudAgentRuntime({
        store,
        blobs,
        sandboxRunner,
        journalPath: join(directory, "sessions.sqlite"),
        catalog: testCatalog(model, { maxModelCalls: 4, maxTotalTokens: 50_000 }),
      });
      const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
      const accepted = await runtime.submit({
        userId: "user-a",
        projectId: project.id,
        sessionId,
        clientRequestId: "request-live-sandbox",
        text: "Write a minimal npm test and run it",
        modelId: "scripted",
      });

      const result = await accepted.completion;
      expect(
        result.reason,
        JSON.stringify({
          result,
          observations: runtime.observations(accepted.runId, 0).events.map(event => event.event),
        }),
      ).toBe("model_stop");
      expect(runtime.observations(accepted.runId, 0).events.map(event => event.event))
        .toContainEqual(expect.objectContaining({ type: "sandbox.stdout", text: expect.stringContaining("sandbox-e2e-ok") }));
      await expect(store.getOwnedRun("user-a", accepted.runId))
        .resolves.toMatchObject({ state: "settled" });
      await expect(store.getSandboxAttempt("user-a", accepted.submissionId))
        .resolves.toMatchObject({ state: "stopped" });
      const updatedProject = await store.getOwnedProject("user-a", project.id);
      expect(updatedProject?.draftRevision).not.toBe(sourceRevision);
      const [file] = await store.getRevisionFiles(project.id, updatedProject!.draftRevision) ?? [];
      expect(new TextDecoder().decode((await blobs.get(file!.blob))?.bytes)).toBe(packageJson);
    },
    120_000,
  );
});

function testCatalog(model: import("@flash/agent-loop").ModelAdapter, limits: { maxModelCalls: number; maxTotalTokens: number }) {
  return createModelCatalog({
    defaultModelId: "scripted",
    maxCostUsd: 10,
    maxSteps: limits.maxModelCalls,
    maxTotalTokens: limits.maxTotalTokens,
    models: [catalogEntry("scripted", model, { tools: true, images: false })],
  });
}

function catalogEntry(
  id: string,
  model: import("@flash/agent-loop").ModelAdapter,
  capabilities: { tools: boolean; images: boolean } = { tools: true, images: false },
) {
  return {
    id,
    displayName: id,
    provider: "openai-responses" as const,
    modelId: id,
    endpoint: "https://api.example.com/v1",
    apiKey: "test-only-key",
    adapter: model,
    capabilities,
    pricing: { inputUsdPerMillion: 0.5, outputUsdPerMillion: 1 },
  };
}

function createGatedModel() {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const adapter: import("@flash/agent-loop").ModelAdapter = {
    id: "gated",
    async *stream(_request, signal) {
      started();
      await gate;
      signal.throwIfAborted();
      for (const event of textResponse("slow answer")) yield event;
    },
  };
  return { adapter, release, started: startedPromise };
}

const openSandboxConfig: OpenSandboxConfig = {
  baseUrl: "https://sandbox.example/",
  apiKey: "test-key",
  image: `registry.example/flash/runtime@sha256:${"a".repeat(64)}`,
};

class FakeRemoteSandbox implements RemoteSandbox {
  readonly id = "sandbox-runtime";
  metadata: Record<string, string> = {};
  runCommandCount = 0;
  destroyed = false;

  async verify() {
    return {
      image: openSandboxConfig.image,
      metadata: this.metadata,
      networkPolicy: { defaultAction: "deny", egress: [] },
    };
  }

  async runCommand(
    _command: readonly string[],
    options: Parameters<RemoteSandbox["runCommand"]>[1],
  ) {
    this.runCommandCount++;
    options.onStdout("test output\n");
    return { complete: true, exitCode: 0 };
  }

  async writeFiles() {}

  async destroy() {
    this.destroyed = true;
  }
}
