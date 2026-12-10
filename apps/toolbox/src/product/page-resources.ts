const pending = new Set<Promise<unknown>>();
export function trackPageCleanup(operation: Promise<unknown>) {
  const cleanup = operation.finally(() => pending.delete(cleanup));
  pending.add(cleanup);
  return cleanup;
}
export async function settlePageResources() {
  const errors: unknown[] = [];
  while (pending.size) {
    const results = await Promise.allSettled([...pending]);
    for (const result of results) if (result.status === "rejected") errors.push(result.reason);
  }
  if (errors.length) throw new AggregateError(errors, "页面资源未能完整清理。");
}
