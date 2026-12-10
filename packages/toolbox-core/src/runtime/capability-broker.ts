import { assertJson } from "@flash/agent-loop";
import {
  z,
  runtimeRequestSchema,
  ProductError,
  invariant,
  LIMITS,
} from "@flash/toolbox-contracts";
import type { Capability, RuntimeReply } from "@flash/toolbox-contracts";
import { AppDataService } from "./app-data";
import type { AppDataBinding } from "./app-data";
import { ToolboxDatabase } from "../persistence/database";

const key = z.string().min(1).max(200);
const getSchema = z.strictObject({ key });
const setSchema = z.strictObject({
  key,
  value: z.unknown(),
  expectedRevision: z.number().int().positive().nullable(),
  operationId: z.string().min(1).max(200),
});
const removeSchema = z.strictObject({
  key,
  expectedRevision: z.number().int().positive(),
  operationId: z.string().min(1).max(200),
});
const listSchema = z.strictObject({
  prefix: z.string().max(200).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100),
});
const methods: Record<Capability, readonly string[]> = {
  "appData.read": ["get", "list"],
  "appData.write": ["set", "remove"],
  "files.pick": ["pick", "read"],
  "files.download": ["createOutput", "download"],
  "compute.run": ["run"],
};
export interface BrokerOptions extends AppDataBinding {
  instanceId: string;
  maxRequestsPerMinute?: number;
  handlers?: Partial<
    Record<
      Capability,
      (
        method: string,
        payload: unknown,
        signal: AbortSignal,
      ) => Promise<unknown>
    >
  >;
}
export class CapabilityBroker {
  private controller = new AbortController();
  private windowStart = Date.now();
  private count = 0;
  private active = 0;
  private data: AppDataService;
  constructor(
    db: ToolboxDatabase,
    private binding: BrokerOptions,
  ) {
    this.data = new AppDataService(db, binding);
  }
  dispose() {
    this.controller.abort("instance_closed");
  }
  async handle(raw: unknown): Promise<RuntimeReply> {
    let requestId = "";
    if (
      raw &&
      typeof raw === "object" &&
      "requestId" in raw &&
      typeof raw.requestId === "string"
    )
      requestId = raw.requestId.slice(0, 100);
    try {
      invariant(
        !this.controller.signal.aborted,
        "INSTANCE_CLOSED",
        "应用运行实例已关闭。",
      );
      invariant(this.active < 4, "RATE_LIMIT", "并发请求过多。");
      if (Date.now() - this.windowStart > 60_000) {
        this.windowStart = Date.now();
        this.count = 0;
      }
      invariant(
        ++this.count <= (this.binding.maxRequestsPerMinute ?? 120),
        "RATE_LIMIT",
        "请求过于频繁。",
      );
      const parsed = runtimeRequestSchema.safeParse(raw);
      invariant(parsed.success, "INVALID_REQUEST", "消息格式无效。");
      const request = parsed.data;
      invariant(
        request.instanceId === this.binding.instanceId,
        "INSTANCE_MISMATCH",
        "消息不属于当前运行实例。",
      );
      invariant(
        this.binding.capabilities.includes(request.capability) &&
          methods[request.capability].includes(request.method),
        "CAPABILITY_DENIED",
        "应用未获准执行此操作。",
      );
      const parse = <T>(schema: z.ZodType<T>): T => {
        assertJson(request.payload, LIMITS.messageBytes);
        const result = schema.safeParse(request.payload);
        invariant(result.success, "INVALID_PAYLOAD", "能力请求的参数无效。");
        return result.data;
      };
      this.active++;
      try {
        let value: unknown;
        switch (`${request.capability}:${request.method}`) {
          case "appData.read:get":
            value = await this.data.get(parse(getSchema).key);
            break;
          case "appData.read:list": {
            const input = parse(listSchema);
            value = await this.data.list({
              limit: input.limit,
              ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
              ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
            });
            break;
          }
          case "appData.write:set":
            value = await this.data.set(parse(setSchema));
            break;
          case "appData.write:remove":
            await this.data.remove(parse(removeSchema));
            value = null;
            break;
          default: {
            const handler = this.binding.handlers?.[request.capability];
            invariant(
              handler,
              "CAPABILITY_UNAVAILABLE",
              "当前宿主未启用此能力。",
            );
            value = await handler(
              request.method,
              request.payload,
              this.controller.signal,
            );
          }
        }
        return { protocol: 1, requestId: request.requestId, ok: true, value };
      } finally {
        this.active--;
      }
    } catch (error) {
      return {
        protocol: 1,
        requestId,
        ok: false,
        error: {
          code: error instanceof ProductError ? error.code : "CAPABILITY_ERROR",
          message: error instanceof Error ? error.message : "操作失败。",
        },
      };
    }
  }
}
