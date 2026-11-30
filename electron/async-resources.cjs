// Retain actual operation promises so stopping a service can await its final writes and cleanup.
function trackAsync(resource, methods) {
  const pending = new Set();
  for (const name of methods) {
    const original = resource[name];
    if (typeof original !== 'function') throw new Error(`异步资源方法不存在：${name}`);
    resource[name] = function (...args) {
      const result = original.apply(this, args);
      if (result && typeof result.then === 'function') {
        pending.add(result);
        const done = () => pending.delete(result);
        result.then(done, done);
      }
      return result;
    };
  }
  return async () => { while (pending.size) await Promise.allSettled([...pending]); };
}
module.exports = { trackAsync };
