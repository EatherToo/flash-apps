import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolboxDatabase } from "./database";
import { createProject } from "./storage";
import { CapabilityBroker } from "./broker";

let db: ToolboxDatabase, projectId: string, instanceId: string;
beforeEach(async () => {
  db = new ToolboxDatabase(`broker-${crypto.randomUUID()}`);
  projectId = (await createProject(db, { name: "Broker app" })).id;
  instanceId = crypto.randomUUID();
});
afterEach(async () => {
  await db.delete();
});
function broker(
  capabilities: ("appData.read" | "appData.write")[] = [
    "appData.read",
    "appData.write",
  ],
) {
  return new CapabilityBroker(db, {
    instanceId,
    projectId,
    namespace: `published:${projectId}:schema:1`,
    capabilities,
  });
}
const request = (
  method: string,
  payload: unknown,
  capability = "appData.read",
) => ({
  protocol: 1,
  instanceId,
  requestId: crypto.randomUUID(),
  capability,
  method,
  payload,
});
describe("untrusted app capability broker", () => {
  it("dispatches only declared operations against host-bound data", async () => {
    const b = broker();
    expect(
      await b.handle(
        request(
          "set",
          { key: "x", value: 5, expectedRevision: null, operationId: "save" },
          "appData.write",
        ),
      ),
    ).toMatchObject({ ok: true, value: { revision: 1 } });
    expect(await b.handle(request("get", { key: "x" }))).toMatchObject({
      ok: true,
      value: { value: 5, revision: 1 },
    });
  });
  it("rejects forged identity and foreign namespace fields", async () => {
    const b = broker();
    expect(
      await b.handle({
        ...request("get", { key: "x" }),
        instanceId: crypto.randomUUID(),
      }),
    ).toMatchObject({ ok: false, error: { code: "INSTANCE_MISMATCH" } });
    expect(
      await b.handle(request("get", { key: "x", namespace: "foreign" })),
    ).toMatchObject({ ok: false, error: { code: "INVALID_PAYLOAD" } });
    expect(
      await b.handle({ ...request("get", { key: "x" }), projectId: "foreign" }),
    ).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
  });
  it("never treats a read capability as write permission", async () => {
    expect(
      await broker().handle(
        request("set", {
          key: "x",
          value: 1,
          expectedRevision: null,
          operationId: "bad",
        }),
      ),
    ).toMatchObject({ ok: false, error: { code: "CAPABILITY_DENIED" } });
    expect(
      await broker(["appData.read"]).handle(
        request(
          "set",
          { key: "x", value: 1, expectedRevision: null, operationId: "bad" },
          "appData.write",
        ),
      ),
    ).toMatchObject({ ok: false, error: { code: "CAPABILITY_DENIED" } });
    expect(await db.appRecords.count()).toBe(0);
  });
  it("revokes stale channels and bounds message traffic", async () => {
    const b = broker();
    b.dispose();
    expect(await b.handle(request("get", { key: "x" }))).toMatchObject({
      ok: false,
      error: { code: "INSTANCE_CLOSED" },
    });
    const limited = new CapabilityBroker(db, {
      instanceId,
      projectId,
      namespace: `published:${projectId}:schema:1`,
      capabilities: ["appData.read"],
      maxRequestsPerMinute: 2,
    });
    await limited.handle(request("get", { key: "x" }));
    await limited.handle(request("get", { key: "x" }));
    expect(await limited.handle(request("get", { key: "x" }))).toMatchObject({
      ok: false,
      error: { code: "RATE_LIMIT" },
    });
  });
  it("does not expose unimplemented file or compute capabilities", async () => {
    expect(
      await broker().handle(request("pick", {}, "files.pick")),
    ).toMatchObject({ ok: false, error: { code: "CAPABILITY_DENIED" } });
  });
});
