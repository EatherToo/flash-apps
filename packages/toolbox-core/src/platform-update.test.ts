import { expect, it, vi } from "vitest";
import { createPlatformUpdateGate, flushInputWriters } from "./platform/platform-update";

it("never reloads on another tab's activation and waits for explicit local confirmation", async () => {
  const trace: string[] = [];
  const gate = createPlatformUpdateGate({
    canReload: async () => true,
    flushInputs: async () => {
      trace.push("flush");
    },
    activate: async () => {
      trace.push("activate");
    },
    reload: () => {
      trace.push("reload");
    },
  });
  await gate.controllerChanged();
  expect(trace).toEqual([]);
  await gate.request();
  expect(trace).toEqual(["flush", "reload"]);
});
it("flushes before activation and checks safety again when the new worker takes control", async () => {
  const trace: string[] = [];
  let safe = true;
  const gate = createPlatformUpdateGate({
    canReload: async () => safe,
    flushInputs: async () => {
      trace.push("flush");
    },
    activate: async () => {
      trace.push("activate");
    },
    reload: () => {
      trace.push("reload");
    },
  });
  await gate.request();
  expect(trace).toEqual(["flush", "activate"]);
  safe = false;
  await gate.controllerChanged();
  expect(trace).not.toContain("reload");
  safe = true;
  await gate.request();
  expect(trace.at(-1)).toBe("reload");
  await gate.controllerChanged();
  expect(trace.filter((value) => value === "reload")).toHaveLength(1);
});
it("does not activate or reload after a failed save or when generation is active", async () => {
  const activate = vi.fn(async () => {}),
    reload = vi.fn();
  const failed = createPlatformUpdateGate({
    canReload: async () => true,
    flushInputs: async () => {
      throw new Error("quota");
    },
    activate,
    reload,
  });
  await expect(failed.request()).rejects.toThrow("quota");
  await failed.controllerChanged();
  const busy = createPlatformUpdateGate({
    canReload: async () => false,
    flushInputs: async () => {},
    activate,
    reload,
  });
  await expect(busy.request()).rejects.toMatchObject({ code: "UPDATE_BUSY" });
  expect(activate).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});
it("coalesces concurrent confirmation while the input transaction is pending", async () => {
  let finish!: () => void;
  const activate = vi.fn(async () => {});
  const gate = createPlatformUpdateGate({
    canReload: async () => true,
    flushInputs: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    activate,
    reload: vi.fn(),
  });
  const first = gate.request(),
    second = gate.request();
  await Promise.resolve();
  await Promise.resolve();
  finish();
  await Promise.all([first, second]);
  expect(activate).toHaveBeenCalledTimes(1);
});
it("waits for every composer write even if one fails, preserving the failed update boundary", async () => {
  let finish!: () => void,
    settled = false;
  const result = flushInputWriters([
    {
      flush: async () => {
        throw new Error("quota");
      },
    },
    {
      flush: () =>
        new Promise<void>((resolve) => {
          finish = () => {
            settled = true;
            resolve();
          };
        }),
    },
  ]);
  await Promise.resolve();
  expect(settled).toBe(false);
  finish();
  await expect(result).rejects.toThrow("quota");
  expect(settled).toBe(true);
});
it("waits for page-owned session cleanup before activating the update", async () => {
  let finish!: () => void;
  const activate = vi.fn(async () => {});
  const settleResources = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const gate = createPlatformUpdateGate({
    canReload: async () => true,
    flushInputs: async () => {},
    settleResources,
    activate,
    reload: vi.fn(),
  });
  const request = gate.request();
  await vi.waitFor(() => expect(settleResources).toHaveBeenCalled(), {
    timeout: 100,
  });
  expect(activate).not.toHaveBeenCalled();
  finish();
  await request;
  expect(activate).toHaveBeenCalledTimes(1);
});
