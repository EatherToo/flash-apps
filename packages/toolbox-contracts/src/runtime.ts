import { z } from "zod";
import { capabilitySchema } from "./manifest";
export const runtimeRequestSchema = z.strictObject({
  protocol: z.literal(2),
  instanceId: z.string().uuid(),
  requestId: z.string().min(1).max(100),
  capability: capabilitySchema,
  method: z.enum([
    "get",
    "set",
    "remove",
    "list",
    "pick",
    "read",
    "createOutput",
    "download",
    "run",
  ]),
  payload: z.unknown(),
});
export type RuntimeRequest = z.infer<typeof runtimeRequestSchema>;
export interface RuntimeReply {
  protocol: 2;
  requestId: string;
  ok: boolean;
  value?: unknown;
  error?: { code: string; message: string };
}
