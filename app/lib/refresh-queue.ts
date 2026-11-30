// One reader per project generation, with a trailing read when a mutation lands
// during an in-flight snapshot. All callers await that trailing read as well.
export function createRefreshQueue<K>(read: () => Promise<void>, key: () => K) {
  const pending = new Map<K, { again: boolean; promise: Promise<void> }>();
  return () => {
    const id = key();
    const existing = pending.get(id);
    if (existing) { existing.again = true; return existing.promise; }
    const entry = { again: false, promise: Promise.resolve() };
    entry.promise = Promise.resolve().then(async () => {
      try {
        do { entry.again = false; await read(); } while (entry.again && key() === id);
      } finally { pending.delete(id); }
    });
    pending.set(id, entry);
    return entry.promise;
  };
}
export function workspacePollDelay(active: boolean, hidden: boolean) {
  return hidden ? 15000 : active ? 1800 : 6000;
}
