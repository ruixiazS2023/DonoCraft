const net = require('node:net');
const { GenerationProviderError } = require('./generation-provider.cjs');

function isPrivateV4(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) return true;
  const [a, b, c] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113);
}

function isPrivateAddress(address) {
  const normalized = String(address).toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const family = net.isIP(normalized);
  if (family === 4) return isPrivateV4(normalized);
  if (family !== 6) return true;
  if (normalized === "::" || normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd") ||
      normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") ||
      normalized.startsWith("feb") || normalized.startsWith("ff") || normalized.startsWith("2001:db8")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return isPrivateV4(mapped[1]);
  const hexMapped = /^::ffff:([a-f\d]{1,4}):([a-f\d]{1,4})$/.exec(normalized);
  if (hexMapped) {
    const high = parseInt(hexMapped[1], 16), low = parseInt(hexMapped[2], 16);
    return isPrivateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  // Only globally routable IPv6 unicast; exclude local/translation/reserved ranges.
  return !/^[23][a-f\d]{3}:/.test(normalized);
}

async function assertPublicMediaUrl(raw, resolveHost) {
  if (typeof raw !== "string" || !raw || raw.length > 8192 || /[\u0000-\u001f\u007f]/.test(raw)) {
    throw new GenerationProviderError("service", "模型返回了无效的媒体地址", { retryable: false });
  }
  let url;
  try { url = new URL(raw); }
  catch { throw new GenerationProviderError("service", "模型返回了无效的媒体地址", { retryable: false }); }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.username || url.password || !hostname || hostname === "localhost" ||
      hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname === "metadata.google.internal") {
    throw new GenerationProviderError("service", "下载地址未通过公网校验", { retryable: false });
  }
  let addresses;
  try {
    addresses = net.isIP(hostname) ? [{ address: hostname }] : await resolveHost(hostname);
  } catch {
    throw new GenerationProviderError("network", "无法解析媒体下载地址", { retryable: true });
  }
  if (!Array.isArray(addresses) || !addresses.length || addresses.some(item => isPrivateAddress(item?.address))) {
    throw new GenerationProviderError("service", "下载地址未通过公网校验", { retryable: false });
  }
  return url;
}

module.exports = { assertPublicMediaUrl, isPrivateAddress };
