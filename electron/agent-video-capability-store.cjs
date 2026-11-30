const { writeAtomic } = require('./atomic-file.cjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createHash, randomUUID } = crypto;
const sharp = require('sharp');
const { z } = require('zod');
const { AGENT_PROVIDERS } = require('../shared/agent-providers.cjs');
const { agentVideoCapability } = require('../shared/agent-video-capabilities.cjs');
const TTL = 24 * 60 * 60 * 1000;

// The proof binds the actual connection, model, protocol and key. No credential or endpoint is persisted.
function capabilityKey(credentials) {
  return createHash('sha256').update(JSON.stringify([credentials.providerId, credentials.baseUrl, credentials.model,
    credentials.protocol || AGENT_PROVIDERS[credentials.providerId]?.protocol, credentials.apiKey])).digest('hex');
}
class AgentVideoCapabilityStore {
  constructor(filePath, { createAdapter = require('./agent-model.cjs').createAgentModelAdapter, now = Date.now } = {}) {
    this.filePath = filePath; this.createAdapter = createAdapter; this.now = now; this.pending = new Map(); this.records = {};
    try {
      const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (saved.version === 1 && saved.records && typeof saved.records === 'object') {
        for (const [key, value] of Object.entries(saved.records)) if (/^[a-f0-9]{64}$/.test(key) && Number.isFinite(value?.checkedAt) && value.checkedAt <= now() && now() - value.checkedAt < TTL) this.records[key] = { checkedAt: value.checkedAt };
      }
    } catch { /* A missing/invalid proof must be checked again, never guessed. */ }
  }
  lookup(credentials = {}) {
    credentials ||= {};
    const native = agentVideoCapability(credentials);
    if (native.status === 'supported') return native;
    const saved = this.records[capabilityKey(credentials)];
    if (credentials.apiKey && saved && saved.checkedAt <= this.now() && this.now() - saved.checkedAt < TTL) return { status: 'supported', model: credentials.model, mode: 'frames', maxBytes: 200 * 1024 * 1024 };
    return native;
  }
  async verify(credentials) {
    let adapter;
    try {
      adapter = this.createAdapter(credentials);
      if (typeof adapter.specialize !== 'function') return false;
      const code = String(crypto.randomInt(100000, 1000000));
      const png = await sharp(Buffer.from(`<svg width="440" height="120" xmlns="http://www.w3.org/2000/svg"><rect width="440" height="120" fill="white"/><text x="30" y="86" font-family="Arial" font-weight="bold" font-size="72" fill="black">${code}</text></svg>`)).png().toBuffer();
      const result = await adapter.specialize({ name: '视觉输入验证', instructions: '仅读取图片中的六位数字，返回code；不要猜测。',
        input: '图片中只有一组数字，请读取它。', images: [`data:image/png;base64,${png.toString('base64')}`],
        schema: z.object({ code: z.string().regex(/^\d{6}$/) }), signal: AbortSignal.timeout(20000) });
      return result?.code === code;
    } catch { return false; }
    finally { await adapter?.close?.().catch(() => {}); }
  }
  async resolve(credentials = {}) {
    credentials ||= {};
    const capability = this.lookup(credentials);
    if (capability.status === 'supported' || !credentials.apiKey) return capability;
    const key = capabilityKey(credentials);
    if (this.pending.has(key)) return this.pending.get(key);
    const checking = (async () => {
      if (!await this.verify(credentials)) return capability;
      this.records[key] = { checkedAt: this.now() };
      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        writeAtomic(this.filePath, JSON.stringify({ version: 1, records: this.records }));
      } catch { /* Keep a verified in-memory proof when local storage is unavailable. */ }
      return this.lookup(credentials);
    })();
    this.pending.set(key, checking);
    try { return await checking; } finally { this.pending.delete(key); }
  }
}
module.exports = { AgentVideoCapabilityStore, capabilityKey, TTL };
