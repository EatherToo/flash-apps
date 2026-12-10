import { z } from "zod";
const bounded = z.number().finite().min(0).max(1_000_000);
export const editorSelectionSchema = z.strictObject({
  protocol: z.literal(2), type: z.literal("editor.selection"),
  instanceId: z.string().uuid(), nonce: z.string().uuid(),
  payload: z.strictObject({
    viewport: z.strictObject({ width: bounded, height: bounded }),
    target: z.strictObject({ tag: z.string().regex(/^[a-z0-9-]{1,40}$/), role: z.string().max(80), label: z.string().max(160) }),
    bounds: z.strictObject({ x: bounded, y: bounded, width: bounded, height: bounded }),
  }),
});
export type SelectionContext = z.infer<typeof editorSelectionSchema>["payload"] & {
  artifactId: string;
  sourceHash: string;
};
