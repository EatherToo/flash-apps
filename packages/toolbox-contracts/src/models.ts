import { z } from "zod";
export interface ProviderConfig {
  id: string;
  name: string;
  protocol: "openai-responses" | "openai" | "anthropic";
  baseUrl: string;
  models: ModelDescriptor[];
  /** Optional picker exclusions. Omitted or empty means show the full catalog. */
  hiddenModelIds?: string[];
  updatedAt: number;
}
export interface ModelDescriptor {
  id: string;
  name: string;
  images: boolean;
  tools: boolean;
  contextWindowTokens: number;
  maxOutputTokens: number;
}
export const providerConfigSchema = z.strictObject({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(100),
  protocol: z.enum(["openai-responses", "openai", "anthropic"]),
  baseUrl: z.string().url().max(2000),
  models: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(200),
        name: z.string().min(1).max(200),
        images: z.boolean(),
        tools: z.boolean(),
        contextWindowTokens: z.number().int().min(1024).max(4_000_000),
        maxOutputTokens: z.number().int().min(128).max(128_000),
      }),
    )
    .min(1)
    .max(1000),
  updatedAt: z.number(),
  hiddenModelIds: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
});
