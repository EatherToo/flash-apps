/** Consent, composer flush and resource settlement precede a platform reload. */
import { invariant } from "@flash/toolbox-contracts";

export async function flushInputWriters(
  writers: Iterable<{ flush(): Promise<void> }>,
): Promise<void> {
  const results = await Promise.allSettled(
    [...writers].map((writer) => Promise.resolve().then(() => writer.flush())),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
}
/** Workbox owns installation/activation. This gate only controls this page's
 * consent to reload, including activations initiated by another tab. */
export function createPlatformUpdateGate(ports: {
  canReload(): Promise<boolean>;
  flushInputs(): Promise<void>;
  settleResources?(): Promise<void>;
  activate(): Promise<void>;
  reload(): void;
}) {
  let changed = false,
    requested = false,
    reloaded = false;
  let pending: Promise<void> | undefined;
  return {
    request(): Promise<void> {
      if (reloaded) return Promise.resolve();
      return (pending ??= (async () => {
        invariant(
          await ports.canReload(),
          "UPDATE_BUSY",
          "请先停止生成、保存输入并返回应用墙后更新。",
        );
        await ports.flushInputs();
        await ports.settleResources?.();
        invariant(
          await ports.canReload(),
          "UPDATE_BUSY",
          "页面状态已变化，请先停止生成并返回应用墙后更新。",
        );
        requested = true;
        if (changed) {
          reloaded = true;
          ports.reload();
        } else await ports.activate();
      })()
        .catch((error) => {
          requested = false;
          throw error;
        })
        .finally(() => {
          pending = undefined;
        }));
    },
    async controllerChanged() {
      changed = true;
      if (!requested || reloaded) return;
      if (!(await ports.canReload())) {
        requested = false;
        return;
      }
      await ports.flushInputs();
      await ports.settleResources?.();
      if (!(await ports.canReload())) {
        requested = false;
        return;
      }
      reloaded = true;
      ports.reload();
    },
  };
}
