// Only serializes when flushing. A failed write keeps the latest draft pending.
export function createBufferedDraft<T>(write: (value: T) => void, report: (ok: boolean) => void, delay = 300) {
  let pending: { value: T } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer); timer = undefined;
    if (!pending) return true;
    try { write(pending.value); pending = undefined; report(true); return true; }
    catch { report(false); return false; }
  };
  return {
    flush,
    save(value: T, deferred = false) {
      pending = { value };
      if (!deferred) return flush();
      // Fixed window also bounds the loss window during continuous typing.
      timer ??= setTimeout(flush, delay);
      return true;
    },
  };
}
