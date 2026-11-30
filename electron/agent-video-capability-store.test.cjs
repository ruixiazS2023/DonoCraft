const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { AgentVideoCapabilityStore, TTL } = require('./agent-video-capability-store.cjs');
const credentials = { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'gpt-6.1-sol', protocol: 'responses', apiKey: 'private-key-fixture' };
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-video-capability-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'capabilities.json');
  return { file, store: new AgentVideoCapabilityStore(file, options) };
}
test('视觉证明只用随机合成图片，读对后绑定配置并私密持久化；重启和重复发送复用', async t => {
  t.mock.method(crypto, 'randomInt', () => 654321);
  let calls = 0, closes = 0;
  const { file, store } = await fixture(t, { createAdapter: () => ({ specialize: async options => {
    calls++; assert.doesNotMatch(options.input + options.instructions, /654321|private-key/);
    assert.equal(options.images.length, 1); assert.match(options.images[0], /^data:image\/png;base64,/);
    assert.equal(options.schema.parse({ code: '654321' }).code, '654321');
    assert.ok(options.signal); return { code: '654321' };
  }, close: async () => { closes++; } }) });
  assert.equal(store.lookup(null).status, 'unknown');
  assert.equal(store.lookup(credentials).status, 'unknown');
  assert.equal((await store.resolve(credentials)).mode, 'frames');
  assert.equal((await store.resolve(credentials)).mode, 'frames');
  assert.equal(calls, 1); assert.equal(closes, 1);
  const saved = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(saved, /private-key|fixture.invalid|gpt-6.1|654321|base64/);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal(new AgentVideoCapabilityStore(file).lookup(credentials).mode, 'frames');
  for (const change of [{ model: 'text-model' }, { baseUrl: 'https://other.invalid/v1' }, { apiKey: 'other' }, { protocol: 'chat' }, { providerId: 'custom' }, { apiKey: '' }]) assert.equal(store.lookup({ ...credentials, ...change }).status, 'unknown');
});
test('24小时证明到期或未来/损坏记录重新验证，原生可信通路不额外请求', async t => {
  let now = 1000000000;
  const { file, store } = await fixture(t, { now: () => now }); store.verify = async () => true;
  await store.resolve(credentials); now += TTL;
  assert.equal(store.lookup(credentials).status, 'unknown');
  assert.equal(new AgentVideoCapabilityStore(file, { now: () => now }).lookup(credentials).status, 'unknown');
  assert.equal(new AgentVideoCapabilityStore(file, { now: () => 1 }).lookup(credentials).status, 'unknown');
  await fs.writeFile(file, '{invalid');
  assert.equal(new AgentVideoCapabilityStore(file).lookup(credentials).status, 'unknown');
  store.verify = async () => { throw new Error('native path must not probe'); };
  assert.equal((await store.resolve({ providerId: 'aliyun', model: 'qwen3-vl-plus', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'fixture' })).mode, 'native');
});
test('无密钥不请求，错误读数/接口异常保持未知且不保存；并发发送共用验证', async t => {
  let calls = 0;
  const { file, store } = await fixture(t, { createAdapter: () => ({ specialize: async () => { calls++; return { code: 'invalid' }; }, close: async () => {} }) });
  assert.equal((await store.resolve({ ...credentials, apiKey: '' })).status, 'unknown'); assert.equal(calls, 0);
  const results = await Promise.all([store.resolve(credentials), store.resolve(credentials)]);
  assert.ok(results.every(result => result.status === 'unknown')); assert.equal(calls, 1);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  store.createAdapter = () => { throw new Error('network'); };
  assert.equal((await store.resolve(credentials)).status, 'unknown');
});
