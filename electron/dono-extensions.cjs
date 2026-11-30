const { z } = require('zod');
const POINTS = ['context', 'beforeTool', 'afterTool', 'turnEnd'];
const events = Object.fromEntries(POINTS.map(point => [point, Symbol(`dono/${point}`)]));
const text = z.string().trim().min(1).max(2000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/);
const contribution = z.object({ text }).strict();
const decision = z.object({ allow: z.literal(false), reason: text.max(240) }).strict();
const extensionError = code => Object.assign(new Error('Dono 受信扩展未能完成检查，本次操作未继续'), { code, setup: true });
function readonly(value) {
  const copy = structuredClone(value);
  function freeze(item) { if (item && typeof item === 'object') { for (const child of Object.values(item)) freeze(child); Object.freeze(item); } }
  freeze(copy); return copy;
}
async function bounded(invoke, signal) {
  signal.throwIfAborted();
  let abort;
  const cancelled = new Promise((_, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); });
  try { return await Promise.race([Promise.resolve().then(() => { signal.throwIfAborted(); return invoke(); }), cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}
function createDonoExtensions(ctx, { timeoutMs = 2000 } = {}) {
  const lifetime = new AbortController(), registrations = new Map();
  ctx.effect(() => () => lifetime.abort(extensionError('extension_unloaded')));
  async function dispatch(point, event, { signal, record = () => {} } = {}) {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(extensionError('extension_timeout')), timeoutMs);
    const combined = AbortSignal.any([lifetime.signal, deadline.signal, ...(signal ? [signal] : [])]);
    const results = [];
    try {
      combined.throwIfAborted();
      for (const callback of ctx.events.dispatch('serial', [ctx, events[point]])) {
        try {
          const value = await callback(event, combined);
          combined.throwIfAborted();
          if (value.result !== undefined) results.push(value);
          if (point === 'beforeTool' && value.result !== undefined) break;
          if (point === 'context' && JSON.stringify(results).length > 8192) throw extensionError('extension_context_limit');
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          try { record({ point, extension: error.extension || 'unknown', code: ['extension_timeout','extension_unloaded','extension_invalid','extension_context_limit'].includes(error.code) ? error.code : 'extension_failed' }); } catch { /* Diagnostics cannot change committed results. */ }
          if (['context', 'beforeTool'].includes(point)) throw extensionError('dono_extension_failed');
          if (combined.aborted) break;
        }
      }
      return results;
    } catch (error) {
      if (['context', 'beforeTool'].includes(point)) throw error;
      return results;
    } finally { clearTimeout(timer); }
  }
  return {
    register(owner, spec) {
      if (lifetime.signal.aborted) throw extensionError('extension_unloaded');
      if (!spec || typeof spec.id !== 'string' || !/^[a-z][a-z0-9.-]{0,79}$/.test(spec.id) || registrations.has(spec.id) || registrations.size >= 16
        || Object.keys(spec).some(key => key !== 'id' && !POINTS.includes(key))
        || !POINTS.some(point => typeof spec[point] === 'function')
        || POINTS.some(point => spec[point] !== undefined && typeof spec[point] !== 'function')) throw new Error('Dono 扩展注册无效或重复');
      const controller = new AbortController(), registrationId = spec.id;
      const removers = [];
      let disposeOwner;
      try {
        registrations.set(registrationId, controller);
        disposeOwner = owner.effect(() => () => { registrations.delete(registrationId); controller.abort(extensionError('extension_unloaded')); });
        for (const point of POINTS) if (spec[point]) {
          const handler = spec[point], id = spec.id;
          removers.push(owner.on(events[point], async (event, dispatchSignal) => {
            const signal = AbortSignal.any([dispatchSignal, controller.signal]);
            try {
              const result = await bounded(() => handler(readonly(event), Object.freeze({ signal })), signal);
              signal.throwIfAborted();
              let parsed;
              if (result !== undefined) {
                if (point === 'context') parsed = contribution.parse(result);
                else if (point === 'beforeTool') parsed = decision.parse(result);
                else throw extensionError('extension_invalid');
              }
              return { id, result: parsed };
            } catch (error) { throw Object.assign(extensionError(error instanceof z.ZodError ? 'extension_invalid' : error?.code || 'extension_failed'), { extension: id }); }
          }));
        }
      } catch (error) { for (const remove of removers) remove(); disposeOwner?.(); registrations.delete(registrationId); controller.abort(extensionError('extension_unloaded')); throw error; }
      return () => { for (const remove of removers) remove(); disposeOwner(); };
    },
    async context(event, options) { return (await dispatch('context', event, options)).map(({ id, result }) => ({ extension: id, text: result.text })); },
    async beforeTool(event, options) { return (await dispatch('beforeTool', event, options))[0]?.result; },
    async afterTool(event, options) { await dispatch('afterTool', event, options); },
    async turnEnd(event, options) { await dispatch('turnEnd', event, options); },
  };
}
function registerDonoExtension(ctx, spec) { return ctx.donoExtensions.register(ctx, spec); }
module.exports = { createDonoExtensions, registerDonoExtension };
