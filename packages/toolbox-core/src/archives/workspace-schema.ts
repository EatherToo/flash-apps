import { z } from "@flash/toolbox-contracts";

export const archiveSchema = z.strictObject({
  projectId: z.string().max(200),
  createdAt: z.number().finite().nonnegative(),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(["user", "assistant"]),
        content: z
          .array(
            z.discriminatedUnion("type", [
              z.strictObject({
                type: z.literal("text"),
                text: z.string().max(1_000_000),
              }),
              z.strictObject({
                type: z.literal("image"),
                source: z.strictObject({
                  type: z.literal("base64"),
                  mediaType: z.enum([
                    "image/png",
                    "image/jpeg",
                    "image/webp",
                    "image/gif",
                  ]),
                  data: z.string().max(12_000_000),
                }),
              }),
            ]),
          )
          .max(100),
      }),
    )
    .max(10000),
});
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const attachment = z.strictObject({
  id: z.string().min(1).max(200),
  name: z.string().max(200),
  mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  blobId: hash,
  bytes: z.number().int().nonnegative(),
  originalBlobId: hash.optional(),
  originalBytes: z.number().int().nonnegative().optional(),
});
export const workspaceSchema = z.strictObject({
  format: z.literal("flash-workspace"),
  version: z.literal(1),
  projects: z
    .array(z.strictObject({ id: z.string().max(200), entry: z.string(), hash }))
    .max(200),
  inputs: z
    .array(
      z.strictObject({
        projectId: z.string().max(200).optional(),
        text: z.string().max(100_000),
        attachments: z.array(attachment).max(20),
      }),
    )
    .max(1000),
  conversations: z.array(archiveSchema).max(1000).optional(),
});
