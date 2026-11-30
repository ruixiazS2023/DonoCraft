const { isIP } = require('node:net');

// 桌面端更新源和官网下载清单共用同一套公开地址规则，避免两处校验漂移。
function publicHttpsUrl(value, label = '更新地址') {
  if (typeof value !== 'string' || value.length > 2048) throw new Error(`无效的${label}`);
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.port || isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname)) {
    throw new Error(`${label}必须是无凭据、无参数的公开 HTTPS 地址`);
  }
  return url;
}

module.exports = { publicHttpsUrl };
