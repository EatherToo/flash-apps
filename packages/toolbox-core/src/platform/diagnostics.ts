import { z } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
const eventSchema = z.strictObject({
  event: z.enum([
    "runtime_failed",
    "runtime_loaded",
    "generation_failed",
    "publish_failed",
    "storage_failed",
    "backup_failed",
  ]),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/),
  projectId: z.string().uuid().optional(),
  durationMs: z.number().finite().nonnegative().optional(),
});
export type Diagnostic = z.infer<typeof eventSchema>;
export async function recordDiagnostic(db: ToolboxDatabase, value: Diagnostic) {
  const event = eventSchema.parse(value);
  await db.transaction("rw", db.settings, async () => {
    const previous = await db.settings.get("local-diagnostics");
    const events = Array.isArray(previous?.value) ? previous.value : [];
    await db.settings.put({
      id: "local-diagnostics",
      value: [...events.slice(-199), { ...event, at: Date.now() }],
    });
  });
}
export async function exportDiagnostics(db: ToolboxDatabase): Promise<Blob> {
  const stored = await db.settings.get("local-diagnostics");
  const schema = eventSchema.extend({ at: z.number().finite() });
  const events = z
    .array(schema)
    .max(200)
    .parse(stored?.value ?? []);
  return new Blob(
    [
      JSON.stringify(
        {
          format: "flash-local-diagnostics",
          version: 1,
          schemaVersion: 4,
          runtimeProtocolVersion: 1,
          events,
        },
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
}
