/** Composer persistence: debounce while preserving write order and retrying failed snapshots. */
export function createInputWriter<T>(
  save: (value: T) => Promise<unknown>,
  delay = 400,
  onError: (error: unknown) => void = () => {},
) {
  let version = 0;
  let pending: { value: T; version: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const next = pending;
    pending = undefined;
    const result = chain
      .catch(() => {})
      .then(async () => {
        if (!next) return;
        try {
          await save(next.value);
        } catch (error) {
          if (version === next.version) pending ??= next;
          throw error;
        }
      });
    chain = result;
    return result;
  };
  return {
    flush,
    schedule(value: T) {
      pending = { value, version: ++version };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void flush().catch(onError);
      }, delay);
    },
  };
}
