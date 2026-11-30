const test = require('node:test');
const assert = require('node:assert/strict');
const { modelConnections } = require('../shared/model-connections.cjs');
const { providerResources, providerResourceUrl } = require('../shared/provider-resources.cjs');
const { allowReadonlyChannel } = require('../shared/desktop-write-policy.cjs');

test('all built-in remote providers have fixed public HTTPS official entry points', () => {
  for (const id of Object.keys(modelConnections).filter(id => !['custom', 'local-demo'].includes(id))) {
    assert.ok(providerResources[id], id);
    for (const kind of ['website', 'keyGuide']) {
      const url = new URL(providerResourceUrl(id, kind));
      assert.equal(url.protocol, 'https:');
      assert.equal(url.username + url.password + url.hash, '');
    }
  }
  assert.ok(allowReadonlyChannel('provider-settings:open-resource'), 'help remains accessible while the app is closing');
});

test('official links cannot be replaced with caller URLs, credentials or inherited properties', () => {
  for (const id of ['custom', 'local-demo', 'constructor', '__proto__', 'https://evil.example', null, {}]) {
    assert.throws(() => providerResourceUrl(id, 'website'), /官方入口/);
  }
  for (const kind of ['note', 'constructor', 'toString', 'https://evil.example/?key=secret', 'file:///tmp/a', 'javascript:alert(1)', null, {}]) {
    assert.throws(() => providerResourceUrl('openai', kind), /官方入口/);
  }
  assert.throws(() => providerResourceUrl('openai', 'regions'), /官方入口/);
  assert.equal(providerResourceUrl('aliyun-wan', 'regions'), 'https://help.aliyun.com/zh/model-studio/regions');
});
