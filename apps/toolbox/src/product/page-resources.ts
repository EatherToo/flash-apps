const pending = new Set<Promise<unknown>>();
export function trackPageCleanup(operation: Promise<unknown>) {
  const cleanup = operation.finally(() => pending.delete(cleanup));
  pending.add(cleanup);
  return cleanup;
}
export async function settlePageResources() {
  while (pending.size) await Promise.all([...pending]);
}
