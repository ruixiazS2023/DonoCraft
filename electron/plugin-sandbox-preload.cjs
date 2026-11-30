// Trusted preload: expose contribution registration and a narrow request API, never raw IPC.
// The host binds identity to this WebContents; the page cannot choose a project/session.
const { contextBridge, ipcRenderer } = require('electron');

const handlers = new Map();
const commands = new Map();
const drivers = new Map();
const requests = new Map();
let sequence = 0;
let active = false;
ipcRenderer.on('plugin:response', (_event, response) => {
  const pending = requests.get(response?.id);
  if (!pending) return;
  requests.delete(response.id);
  if (response.ok) pending.resolve(response.data); else pending.reject(new Error(response.error));
});

contextBridge.exposeInMainWorld('donocraft', Object.freeze({
  request(method, args = {}) {
    if (!active || typeof method !== 'string') return Promise.reject(new Error('插件宿主调用不可用'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      requests.set(id, { resolve, reject });
      ipcRenderer.send('plugin:request', { id, method, args });
    });
  },
  tool(name, handler) {
    if (typeof name !== 'string' || typeof handler !== 'function') throw new TypeError('donocraft.tool 需要工具名和处理函数');
    if (handlers.has(name)) throw new Error(`${name} 已经注册过了`);
    handlers.set(name, handler);
  },
  driver(name, handler) {
    if (typeof name !== 'string' || typeof handler !== 'function' || drivers.has(name)) throw new TypeError('Driver 注册无效');
    drivers.set(name, handler);
  },
  command(name, handler) {
    if (typeof name !== 'string' || typeof handler !== 'function') throw new TypeError('donocraft.command 需要命令名和处理函数');
    if (commands.has(name)) throw new Error(`${name} 已经注册过了`);
    commands.set(name, handler);
  },
}));

const clip = (value) => String(value || '插件执行失败').replace(/\s+/g, ' ').slice(0, 300);

ipcRenderer.once('plugin:call', async (_event, call) => {
  let registrationFailed = false;
  try {
    if (call.registrations) {
      const valid = (expected, actual) => expected.length === actual.size && expected.every(name => actual.has(name));
      if (!valid(call.registrations.tools, handlers) || !valid(call.registrations.commands, commands) || !valid(call.registrations.drivers || [], drivers)) {
        registrationFailed = true;
        throw new Error('插件注册失败：处理函数必须与贡献清单完全一致');
      }
    }
    active = true;
    const isCommand = call?.kind === 'command' || call?.kind === 'driver';
    const name = call?.name || call?.tool;
    const handler = (call?.kind === 'driver' ? drivers : isCommand ? commands : handlers).get(name);
    if (!handler) throw new Error(`插件没有注册 ${name}`);
    const output = isCommand ? await handler(call.input, { project: call.project, canvas: call.canvas }) : await handler(call.input, call.project);
    const text = JSON.stringify(output);
    if (text === undefined) throw new Error('插件没有返回结果');
    active = false;
    ipcRenderer.send('plugin:result', { ok: true, output: text });
  } catch (error) {
    active = false;
    ipcRenderer.send('plugin:result', { ok: false, registrationFailed, error: clip(error && error.message ? error.message : error) });
  }
});
