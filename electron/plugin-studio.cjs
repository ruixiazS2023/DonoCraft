const fs = require('node:fs');
const path = require('node:path');
function studioSource() {
  const dir = path.join(__dirname, 'plugins', 'screenwriter-studio');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  return { manifest, files: Object.fromEntries([manifest.entry, ...manifest.resources].map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')])) };
}
async function installStudio(host, sessionId) {
  host.assertSession(sessionId);
  const dir = path.join(__dirname, 'plugins', 'screenwriter-studio');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  if (!host.store.plugins[manifest.id]?.versions.some(item => item.version === manifest.version)) {
    const files = Object.fromEntries([manifest.entry, ...manifest.resources].map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
    await host.draft(manifest, files);
  }
  host.assertSession(sessionId);
  return host.manage('install', sessionId, manifest.id, manifest.version);
}
function compositionSource(){const dir=path.join(__dirname,'plugins/studio-layouts'),manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));return{manifest,files:{'index.js':fs.readFileSync(path.join(dir,'index.js'),'utf8')}};}
async function installStudioComposition(host,sessionId,sharing){const{PluginSharing,hash}=require('./plugin-sharing.cjs'),studio=studioSource(),composition=compositionSource();const packages=[studio,composition].map(item=>({...item,sha256:hash(item)}));return (sharing||new PluginSharing({host})).import({format:'donocraft-workspace',version:2,root:{id:composition.manifest.id,version:composition.manifest.version},packages},sessionId);}
module.exports = { installStudio, studioSource, compositionSource, installStudioComposition };
