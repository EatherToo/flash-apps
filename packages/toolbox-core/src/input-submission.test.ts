import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToolboxDatabase } from "./persistence/database";
import {
  prepareInputSubmission,
  acknowledgeInputSubmission,
} from "./inputs/input-submission";

let db: ToolboxDatabase;
beforeEach(() => {
  db = new ToolboxDatabase(`input-submission-${crypto.randomUUID()}`);
});
afterEach(async () => {
  await db.delete();
});
const value = {
  text: "make a counter",
  attachments: [],
  providerId: "provider",
  modelId: "model",
};
it("reuses an unacknowledged request across retries, concurrent clicks and reopened connections", async () => {
  const [first, second] = await Promise.all([
    prepareInputSubmission(db, "new", value),
    prepareInputSubmission(db, "new", value),
  ]);
  expect(second.id).toBe(first.id);
  db.close();
  db = new ToolboxDatabase(db.name);
  expect((await prepareInputSubmission(db, "new", value)).id).toBe(first.id);
  expect(await db.inputDrafts.count()).toBe(1);
});
it("creates a new intent after edits or successful acknowledgement", async () => {
  const first = await prepareInputSubmission(db, "composer:project", value);
  const changed = await prepareInputSubmission(db, "composer:project", {
    ...value,
    text: "make a timer",
  });
  expect(changed.id).not.toBe(first.id);
  await acknowledgeInputSubmission(db, "composer:project", first.id);
  expect(
    (
      await prepareInputSubmission(db, "composer:project", {
        ...value,
        text: "make a timer",
      })
    ).id,
  ).toBe(changed.id);
  await acknowledgeInputSubmission(db, "composer:project", changed.id);
  expect(
    (
      await prepareInputSubmission(db, "composer:project", {
        ...value,
        text: "make a timer",
      })
    ).id,
  ).not.toBe(changed.id);
});
it("binds an intent to the project, provider, model and attachment references", async () => {
  const first = await prepareInputSubmission(db, "composer:one", {
    ...value,
    projectId: "one",
  });
  for (const change of [
    { projectId: "two" },
    { providerId: "other" },
    { modelId: "other" },
  ]) {
    expect(
      (
        await prepareInputSubmission(db, "composer:one", {
          ...value,
          projectId: "one",
          ...change,
        })
      ).id,
    ).not.toBe(first.id);
  }
  await expect(
    prepareInputSubmission(db, "new", {
      ...value,
      attachments: [
        {
          id: "image",
          name: "missing.png",
          mime: "image/png",
          blobId: "missing",
          bytes: 1,
        },
      ],
    }),
  ).rejects.toThrow();
  expect(await db.settings.get("input-submission:new")).toBeUndefined();
});
it("rejects a changed stored payload instead of dispatching it under an old identity", async () => {
  const input = await prepareInputSubmission(db, "new", value);
  await db.inputDrafts.update(input.id, { text: "different content" });
  await expect(prepareInputSubmission(db, "new", value)).rejects.toMatchObject({
    code: "INPUT_CONFLICT",
  });
});
