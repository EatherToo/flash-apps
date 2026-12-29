import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OpenSandboxRunner,
  createOpenSandboxControlPlane,
  readOpenSandboxConfig,
} from "./opensandbox-runner";
import type {
  OpenSandboxControlPlane,
  OpenSandboxConfig,
  RemoteSandbox,
} from "./opensandbox-runner";
import { ProductStoreSqlite } from "./product-store-sqlite";
import type { CloudSubmission } from "./types";

const digestImage = `registry.example/flash/runtime@sha256:${"a".repeat(64)}`;

describe("OpenSandboxRunner", () => {
  it("requires a digest-pinned image and a secure control plane endpoint", () => {
    expect(readOpenSandboxConfig({
      CLOUD_OPENSANDBOX_URL: "https://sandbox.example",
      CLOUD_OPENSANDBOX_API_KEY: "secret",
      CLOUD_OPENSANDBOX_IMAGE: digestImage,
    })).toMatchObject({
      baseUrl: "https://sandbox.example/",
      image: digestImage,
    });
    expect(() => readOpenSandboxConfig({
      CLOUD_OPENSANDBOX_URL: "https://sandbox.example",
      CLOUD_OPENSANDBOX_API_KEY: "secret",
      CLOUD_OPENSANDBOX_IMAGE: "registry.example/flash/runtime:stable",
    })).toThrow(/digest/);
    expect(() => readOpenSandboxConfig({
      CLOUD_OPENSANDBOX_URL: "http://sandbox.example",
      CLOUD_OPENSANDBOX_API_KEY: "secret",
      CLOUD_OPENSANDBOX_IMAGE: digestImage,
    })).toThrow(/HTTPS/);
  });

  describe("run sandbox lifecycle", () => {
    let directory: string;
    let store: ProductStoreSqlite;
    let runner: OpenSandboxRunner;
    let controlPlane: OpenSandboxControlPlane;
    let submission: CloudSubmission;
    let sandbox: FakeSandbox;

    afterEach(async () => {
      await runner.close();
      store.dispose();
      await rm(directory, { recursive: true, force: true });
    });

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), "flash-osb-test-"));
      store = new ProductStoreSqlite(join(directory, "product.sqlite"));
      const project = await store.createProject({ ownerUserId: "user-a", name: "Alpha" });
      await store.createSession({ userId: "user-a", projectId: project.id, sessionId: "session-a" });
      submission = await store.createSubmission({
        userId: "user-a",
        projectId: project.id,
        sessionId: "session-a",
        ownerId: "worker-a",
        clientRequestId: "request-a",
        input: { text: "Build a page" },
      });
      const run = await store.attachRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: "00000000-0000-4000-8000-000000000001",
      });
      submission = { ...submission, runId: run.id, state: "running" };
      sandbox = new FakeSandbox();
      controlPlane = {
        create: vi.fn(async options => {
          sandbox.metadata = options.metadata;
          return sandbox;
        }),
        findByAttemptId: vi.fn(async () => []),
        close: vi.fn(async () => {}),
      };
      runner = new OpenSandboxRunner(store, controlPlane, config);
    });

    it("persists attempt intent and enforces pinned image and deny-by-default egress", async () => {
      const handle = await runner.createForRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: submission.runId!,
      });

      expect(controlPlane.create).toHaveBeenCalledWith(expect.objectContaining({
        image: digestImage,
        metadata: expect.objectContaining({ flash_attempt_id: expect.any(String) }),
        networkPolicy: { defaultAction: "deny", egress: [] },
      }));
      expect(await store.getSandboxAttempt("user-a", submission.id)).toMatchObject({
        state: "ready",
        sandboxId: "sandbox-a",
        runId: submission.runId,
      });
      await handle.destroy();
      expect(sandbox.destroy).toHaveBeenCalledOnce();
      expect(await store.getSandboxAttempt("user-a", submission.id)).toMatchObject({ state: "stopped" });
    });

    it("marks ambiguous external creation as unknown and does not retry blindly", async () => {
      vi.mocked(controlPlane.create).mockRejectedValueOnce(new Error("connection lost"));

      await expect(runner.createForRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: submission.runId!,
      })).rejects.toThrow("connection lost");
      await expect(store.getSandboxAttempt("user-a", submission.id)).resolves.toMatchObject({
        state: "create_unknown",
      });
      await expect(runner.createForRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: submission.runId!,
      })).rejects.toMatchObject({ code: "SANDBOX_ATTEMPT_UNKNOWN" });
      expect(controlPlane.create).toHaveBeenCalledOnce();
    });

    it("reconciles a lost create acknowledgement by its durable attempt metadata", async () => {
      vi.mocked(controlPlane.create).mockImplementationOnce(async options => {
        sandbox.metadata = options.metadata;
        throw new Error("create response lost");
      });
      vi.mocked(controlPlane.findByAttemptId).mockResolvedValueOnce([sandbox]);

      const handle = await runner.createForRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: submission.runId!,
      });

      expect(controlPlane.findByAttemptId).toHaveBeenCalledWith(
        expect.any(String),
      );
      await expect(store.getSandboxAttempt("user-a", submission.id)).resolves.toMatchObject({
        state: "ready",
        sandboxId: "sandbox-a",
      });
      await handle.destroy();
    });

    it("streams only bounded output and requires a terminal command result", async () => {
      const handle = await runner.createForRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: submission.runId!,
      });
      sandbox.command = async (_command, options) => {
        options.onStdout("x".repeat(300_000));
        return { complete: true, exitCode: 0 };
      };
      const result = await handle.runCommand({
        operation: "test",
        signal: new AbortController().signal,
        onOutput: vi.fn(),
      });
      expect(sandbox.commands).toEqual([["npm", "test"]]);
      expect(result.stdout.length).toBeLessThanOrEqual(256 * 1024);
      expect(result.truncated).toBe(true);

      sandbox.command = async () => ({ complete: false, exitCode: null });
      await expect(handle.runCommand({
        operation: "test",
        signal: new AbortController().signal,
        onOutput: vi.fn(),
      })).rejects.toMatchObject({ code: "COMMAND_STREAM_INCOMPLETE" });
      await handle.destroy();
    });

    it.each([
      ["check", ["npm", "run", "check"]],
      ["build", ["npm", "run", "build"]],
    ] as const)("maps the %s operation to fixed arguments", async (operation, command) => {
      const handle = await runner.createForRun({
        userId: "user-a",
        submissionId: submission.id,
        runId: submission.runId!,
      });
      await handle.runCommand({
        operation,
        signal: new AbortController().signal,
        onOutput: vi.fn(),
      });
      expect(sandbox.commands).toEqual([command]);
      await handle.destroy();
    });

    it.skipIf(process.env.CLOUD_OPENSANDBOX_E2E !== "1")(
      "writes files and runs an approved command through the real OpenSandbox data plane",
      async () => {
        const liveConfig = readOpenSandboxConfig(process.env);
        if (!liveConfig)
          throw new Error("OpenSandbox E2E requires CLOUD_OPENSANDBOX_URL, API_KEY, and IMAGE");
        runner = new OpenSandboxRunner(
          store,
          createOpenSandboxControlPlane(liveConfig),
          liveConfig,
        );
        const handle = await runner.createForRun({
          userId: "user-a",
          submissionId: submission.id,
          runId: submission.runId!,
        });
        try {
          await handle.writeFiles([{
            path: "/workspace/package.json",
            data: new TextEncoder().encode(JSON.stringify({
              scripts: { test: `node -e "console.log('sandbox-e2e-ok')"` },
            })),
          }]);
          const output: string[] = [];
          const result = await handle.runCommand({
            operation: "test",
            signal: new AbortController().signal,
            onOutput: (_stream, text) => output.push(text),
          });
          expect(result.exitCode).toBe(0);
          expect(output.join("")).toContain("sandbox-e2e-ok");
        } finally {
          await handle.destroy();
        }
      },
      120_000,
    );
  });
});

const config: OpenSandboxConfig = {
  baseUrl: "https://sandbox.example/",
  apiKey: "test-key",
  image: digestImage,
};

class FakeSandbox implements RemoteSandbox {
  readonly id = "sandbox-a";
  readonly destroy = vi.fn(async () => {});
  metadata: Record<string, string> = {};
  commands: readonly string[][] = [];
  command: RemoteSandbox["runCommand"] = async () => ({ complete: true, exitCode: 0 });

  async verify(): Promise<{ image: string; metadata: Record<string, string>; networkPolicy: unknown }> {
    return {
      image: digestImage,
      metadata: this.metadata,
      networkPolicy: { defaultAction: "deny", egress: [] },
    };
  }

  runCommand(
    command: readonly string[],
    options: Parameters<RemoteSandbox["runCommand"]>[1],
  ): Promise<{ complete: boolean; exitCode: number | null }> {
    this.commands = [...this.commands, [...command]];
    return this.command(command, options);
  }

  async writeFiles(): Promise<void> {}
}
