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
      model: createScriptedModel([textResponse("done", { inputTokens: 40, outputTokens: 20 })]),
      modelId: "scripted",
      limits: { maxModelCalls: 4, maxTotalTokens: 50 },
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });

    const accepted = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-1",
      text: "Say hello",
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
      model: createScriptedModel([textResponse("done")]),
      modelId: "scripted",
      limits: { maxModelCalls: 2, maxTotalTokens: 1000 },
    });
    const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const command = {
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-1",
      text: "Say hello",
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
      model,
      modelId: "scripted",
      limits: { maxModelCalls: 4, maxTotalTokens: 50_000 },
    });
    const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
    const accepted = await runtime.submit({
      userId: "user-a",
      projectId: project.id,
      sessionId,
      clientRequestId: "request-sandbox",
      text: "Run the tests",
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
        model,
        modelId: "scripted",
        limits: { maxModelCalls: 4, maxTotalTokens: 50_000 },
      });
      const sessionId = await runtime.createSession({ userId: "user-a", projectId: project.id });
      const accepted = await runtime.submit({
        userId: "user-a",
        projectId: project.id,
        sessionId,
        clientRequestId: "request-live-sandbox",
        text: "Write a minimal npm test and run it",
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
