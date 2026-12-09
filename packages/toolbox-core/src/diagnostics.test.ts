import "fake-indexeddb/auto";
import { afterEach, expect, it } from "vitest";
import { ToolboxDatabase } from "./database";
import { recordDiagnostic, exportDiagnostics } from "./diagnostics";
const db = new ToolboxDatabase(`diagnostics-${crypto.randomUUID()}`);
afterEach(async () => {
  await db.delete();
});
it("exports bounded local metadata and rejects accidental private payloads", async () => {
  await expect(
    recordDiagnostic(db, {
      event: "runtime_failed",
      code: "RUNTIME_TIMEOUT",
      apiKey: "secret",
    } as never),
  ).rejects.toThrow();
  for (let i = 0; i < 205; i++)
    await recordDiagnostic(db, {
      event: "runtime_failed",
      code: "RUNTIME_TIMEOUT",
      durationMs: i,
    });
  const result = JSON.parse(await (await exportDiagnostics(db)).text());
  expect(result.events).toHaveLength(200);
  expect(result.events[0].durationMs).toBe(5);
  expect(JSON.stringify(result)).not.toContain("secret");
});
