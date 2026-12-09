import { expose } from "comlink";
import * as esbuild from "esbuild-wasm";
import wasmUrl from "esbuild-wasm/esbuild.wasm?url";
import {
  ToolboxDatabase,
  prepareDraftArtifact,
  assertLease,
} from "@flash/toolbox-core";
import type { EditorLease } from "@flash/toolbox-core";
import { invariant } from "@flash/toolbox-contracts";
import type { LeaseRef } from "../infrastructure/worker-contracts";

let initialized: Promise<void> | undefined;
const jobs = new Map<string, AbortController>();
const api = {
  async prepare(databaseName: string, ref: LeaseRef, jobId: string) {
    const db = new ToolboxDatabase(databaseName),
      controller = new AbortController();
    jobs.set(jobId, controller);
    const lease: EditorLease = {
      ...ref,
      assert() {
        controller.signal.throwIfAborted();
      },
      async release() {},
    };
    try {
      await assertLease(db, lease);
      await (initialized ??= esbuild.initialize({
        wasmURL: wasmUrl,
        worker: false,
      }));
      const compiler = {
        async build(options: esbuild.BuildOptions) {
          const context = await esbuild.context(options);
          const cancel = () => {
            void context.cancel();
          };
          controller.signal.addEventListener("abort", cancel, { once: true });
          try {
            controller.signal.throwIfAborted();
            return await context.rebuild();
          } finally {
            controller.signal.removeEventListener("abort", cancel);
            await context.dispose();
          }
        },
      };
      const result = await prepareDraftArtifact(
        db,
        lease,
        compiler,
        controller.signal,
      );
      invariant(
        !controller.signal.aborted,
        "BUILD_CANCELLED",
        "产物准备已取消。",
      );
      return result.artifact;
    } finally {
      jobs.delete(jobId);
      db.close();
    }
  },
  cancel(id: string) {
    jobs.get(id)?.abort();
  },
};
export type ArtifactWorker = typeof api;
expose(api);
