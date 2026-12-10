import { z } from "zod";
export const capabilitySchema = z.enum([
  "appData.read",
  "appData.write",
  "files.pick",
  "files.download",
  "compute.run",
]);
export const manifestSchema = z.strictObject({
  formatVersion: z.literal(1),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000),
  entry: z.literal("index.html"),
  script: z.literal("main.js"),
  stylesheet: z.literal("style.css"),
  runtimeProtocolVersion: z.literal(2),
  capabilities: z
    .array(capabilitySchema)
    .max(5)
    .refine(
      (values) => new Set(values).size === values.length,
      "Duplicate capability",
    ),
  dataSchemaVersion: z.number().int().min(1).max(1),
});
export type AppManifest = z.infer<typeof manifestSchema>;
export type Capability = z.infer<typeof capabilitySchema>;
export const libraryLockSchema = z.strictObject({
  alias: z.string().min(1).max(100),
  packageName: z.string().min(1).max(100),
  version: z.string().min(1).max(40),
  artifactHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type LibraryLock = z.infer<typeof libraryLockSchema>;
