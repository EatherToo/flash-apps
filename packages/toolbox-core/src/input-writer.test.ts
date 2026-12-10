import { expect, it, vi } from "vitest";
import { createInputWriter } from "./inputs/input-writer";
it("flushes the most recent input immediately and serializes a later flush", async () => {
  const values: string[] = [];
  let release!: () => void;
  const writer = createInputWriter(async (value: string) => {
    if (value === "latest")
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    values.push(value);
  }, 60_000);
  writer.schedule("old");
  writer.schedule("latest");
  const first = writer.flush();
  await Promise.resolve();
  await Promise.resolve();
  writer.schedule("newer");
  const second = writer.flush();
  release();
  await Promise.all([first, second]);
  expect(values).toEqual(["latest", "newer"]);
});
it("reports write failure and permits explicit retry", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("quota"))
    .mockResolvedValue(undefined);
  const writer = createInputWriter(save, 60_000);
  writer.schedule("draft");
  await expect(writer.flush()).rejects.toThrow("quota");
  await writer.flush();
  expect(save).toHaveBeenCalledTimes(2);
});
it("never resurrects an older failed snapshot after a newer flush was queued", async () => {
  let reject!: (error: Error) => void;
  const saved: string[] = [];
  const writer = createInputWriter(async (value: string) => {
    if (value === "old")
      await new Promise<void>((_, fail) => {
        reject = fail;
      });
    saved.push(value);
  }, 60_000);
  writer.schedule("old");
  const first = writer.flush();
  await Promise.resolve();
  await Promise.resolve();
  writer.schedule("new");
  const second = writer.flush();
  reject(new Error("quota"));
  await expect(first).rejects.toThrow();
  await second;
  await writer.flush();
  expect(saved).toEqual(["new"]);
});
