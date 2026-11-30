const { AGENT_PROVIDERS } = require('./agent-providers.cjs');
const { videoServices } = require('./video-services.cjs');
const { imageServices } = require('./image-services.cjs');
const { audioServices } = require('./audio-services.cjs');

// Union capabilities by provider ID: object spreads used to drop earlier capabilities.
const connections = {};
for (const [kind, services] of Object.entries({ agent: AGENT_PROVIDERS, image: imageServices, video: videoServices, audio: audioServices })) {
  for (const [id, service] of Object.entries(services)) {
    const connection = connections[id] ||= { name: service.name, baseUrl: service.baseUrl ?? service.defaultBaseUrl, capabilities: [] };
    connection.capabilities.push(kind);
  }
}
connections.custom = { name: '自定义服务', baseUrl: '', capabilities: ['agent', 'image', 'video', 'audio'] };
connections['local-demo'] = { name: '本地演示', baseUrl: '', capabilities: ['image', 'video', 'audio'] };
const modelConnections = Object.freeze(Object.fromEntries(Object.entries(connections).map(([id, value]) => [id,
  Object.freeze({ ...value, capabilities: Object.freeze(value.capabilities) }),
])));

module.exports = { modelConnections };
