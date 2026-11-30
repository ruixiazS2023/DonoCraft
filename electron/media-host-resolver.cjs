const dns = require('node:dns').promises;
const net = require('node:net');
const { isPrivateAddress } = require('./media-address.cjs');

const fakeAddress = address => net.isIP(address) === 4 && /^198\.(18|19)\./.test(address);
// TUN fake-IP is a routing address, not the server's address. Verify the domain's
// public DNS over the same HTTPS/proxy transport without sending signed URLs or keys.
function createMediaHostResolver(fetchImpl, lookup = host => dns.lookup(host, { all: true })) {
  return async (host, parentSignal) => {
    const signal = AbortSignal.any([...(parentSignal ? [parentSignal] : []), AbortSignal.timeout(10000)]);
    signal.throwIfAborted();
    let addresses, onAbort;
    try {
      addresses = await Promise.race([lookup(host), new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      })]);
    } catch { signal.throwIfAborted(); addresses = []; }
    finally { if (onAbort) signal.removeEventListener('abort', onAbort); }
    signal.throwIfAborted();
    if (addresses.length && !addresses.some(item => fakeAddress(item.address))) return addresses;
    if (addresses.some(item => isPrivateAddress(item.address) && !fakeAddress(item.address))) return addresses;
    const answers = await Promise.all(['A', 'AAAA'].map(async type => {
      const query = new URL('https://dns.google/resolve');
      query.search = new URLSearchParams({ name: host, type, edns_client_subnet: '0.0.0.0/0' }).toString();
      const response = await fetchImpl(query.toString(), { redirect: 'error', credentials: 'omit', signal });
      const reader = response.body?.getReader();
      if (!reader) throw new Error('公网 DNS 未返回结果');
      const cancel = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        if (!response.ok) throw new Error('公网 DNS 请求失败');
        const chunks = []; let total = 0;
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read(); signal.throwIfAborted(); if (done) break;
          total += value.byteLength;
          if (total > 65536) throw new Error('公网 DNS 响应过大');
          chunks.push(Buffer.from(value));
        }
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (result.Status !== 0 || result.TC || result.Question?.[0]?.name?.replace(/\.$/, '').toLowerCase() !== host.toLowerCase()) throw new Error('公网 DNS 响应无效');
        return (result.Answer || []).filter(item => item.type === (type === 'A' ? 1 : 28))
          .map(item => ({ address: item.data, family: type === 'A' ? 4 : 6 }));
      } finally { signal.removeEventListener('abort', cancel); await reader.cancel().catch(() => {}); }
    }));
    const verified = answers.flat();
    if (!verified.length || verified.some(item => net.isIP(item.address) !== item.family || isPrivateAddress(item.address))) throw new Error('下载域名未能验证为公网地址');
    return verified;
  };
}
module.exports = { createMediaHostResolver };
