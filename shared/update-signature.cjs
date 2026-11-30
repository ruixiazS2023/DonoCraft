const { sign, verify, createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseReleaseManifest } = require('./release-manifest.cjs');

const publicKey = fs.readFileSync(path.join(__dirname, '../packaging/update-public-key.pem'), 'utf8');
const payload = release => Buffer.from(JSON.stringify(parseReleaseManifest(release)));
function signRelease(release, privateKey, expectedKey = publicKey) {
  const signature = sign(null, payload(release), privateKey).toString('base64');
  verifyRelease(release, signature, expectedKey);
  return signature;
}
function verifyRelease(release, signature, key = publicKey) {
  if (createPublicKey(key).asymmetricKeyType !== 'ed25519' ||
      typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature.trim()) ||
      !verify(null, payload(release), key, Buffer.from(signature.trim(), 'base64'))) {
    throw new Error('更新清单签名无效');
  }
}
module.exports = { signRelease, verifyRelease, publicKey };
