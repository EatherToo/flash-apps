import { createSandboxRuntime } from "@flash/agent-loop/browser";
import { assertJson } from "@flash/agent-loop";
import {
  z,
  invariant,
  sha256,
  textBytes,
  LIMITS,
} from "@flash/toolbox-contracts";
import type { RuntimeMountOptions } from "./types";

export class ComputationSession {
  private readonly runtime: ReturnType<typeof createSandboxRuntime>;
  private readonly operations = new Map<
    string,
    { fingerprint: string; result: Promise<unknown> }
  >();
  private active = 0;
  private controller = new AbortController();
  constructor(
    private options: RuntimeMountOptions,
    private instanceId: string,
    url: URL,
  ) {
    this.runtime = createSandboxRuntime({
      url: new URL("compute.html", url).href,
      timeoutMs: options.computeTimeoutMs ?? 10000,
    });
  }
  async handle(_method: string, payload: unknown, signal: AbortSignal) {
    const parsed = z
      .strictObject({
        entry: z.string().max(200),
        args: z.unknown(),
        operationId: z.string().min(1).max(200),
      })
      .safeParse(payload);
    invariant(parsed.success, "INVALID_PAYLOAD", "计算参数无效。");
    const input = parsed.data;
    assertJson(input.args, LIMITS.messageBytes);
    const code = this.options.artifact.computeModules?.[input.entry];
    invariant(
      code && Object.hasOwn(this.options.artifact.computeModules!, input.entry),
      "COMPUTE_ENTRY",
      "此产物没有该计算模块。",
    );
    invariant(
      textBytes(code) <= 1024 * 1024,
      "COMPUTE_LIMIT",
      "计算模块超过 1MiB。",
    );
    const fingerprint = await sha256(JSON.stringify(input)),
      previous = this.operations.get(input.operationId);
    if (previous) {
      invariant(
        previous.fingerprint === fingerprint,
        "OPERATION_CONFLICT",
        "相同计算 ID 的参数不同。",
      );
      return previous.result;
    }
    invariant(this.active === 0, "COMPUTE_BUSY", "当前已有计算任务。");
    this.active++;
    const computeSignal = AbortSignal.any([signal, this.controller.signal]);
    this.options.onEvent?.({
      type: "compute-started",
      instanceId: this.instanceId,
    });
    const operation = (async () => {
      try {
        const source = `${code}\nexport function run(args){return __flashCompute.run(JSON.parse(args[0]));}`;
        const result = await this.runtime.runScript(
          {
            files: { "compute.js": source },
            entry: "compute.js",
            args: [JSON.stringify(input.args)],
            invocationId: input.operationId,
          },
          {
            invocationId: input.operationId,
            runId: this.instanceId,
            signal: computeSignal,
            emitProgress: (value) =>
              this.options.onEvent?.({
                type: "log",
                instanceId: this.instanceId,
                message: JSON.stringify(value).slice(0, 2000),
              }),
          },
        );
        invariant(
          result.outcome === "succeeded",
          result.outcome === "cancelled"
            ? "COMPUTE_CANCELLED"
            : "COMPUTE_FAILED",
          result.content,
        );
        return { value: result.data ?? null, outputHandles: [] };
      } finally {
        this.active--;
        this.options.onEvent?.({
          type: "compute-ended",
          instanceId: this.instanceId,
        });
      }
    })();
    this.operations.set(input.operationId, { fingerprint, result: operation });
    if (this.operations.size > 32)
      this.operations.delete(this.operations.keys().next().value!);
    return operation;
  }
  cancel() {
    this.controller.abort("user_cancelled");
    this.controller = new AbortController();
  }
  clear() {
    this.operations.clear();
  }
}
