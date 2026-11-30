const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { PluginViews } = require('./plugin-views.cjs');
const { initializeProject } = require('./project-store.cjs');
const { readWorkspace, saveWorkspace } = require('./workspace-store.cjs');
const { FIXTURE_PROJECT } = require('./plugin-draft.cjs');

class PluginPreviews {
  constructor({ host, root }) { this.host = host; this.root = root; this.sessions = new Map(); this.pending = 0; this.epoch = 0; fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root, { recursive: true }); }
  async start(parentSessionId, id, version) {
    this.host.assertSession(parentSessionId);
    if (this.sessions.size + this.pending >= 4) throw new Error('请先关闭不用的插件预览');
    const {PluginSharing,exportBundle}=require('./plugin-sharing.cjs');
    const bundle=exportBundle(this.host,id,version);
    const sessionId = randomUUID(), root = path.join(this.root, sessionId);
    let host; const epoch = this.epoch; this.pending++;
    try {
      const project = { ...await initializeProject(path.join(root, 'project')), sessionId };
      const base = readWorkspace(project); saveWorkspace(project, { ...base, script: FIXTURE_PROJECT.script }, base);
      host = new PluginHost({ store: new PluginStore(path.join(root, 'packages')), sandbox: this.host.sandbox });
      host.open(project);
      await new PluginSharing({host}).import(bundle,sessionId);
      this.host.assertSession(parentSessionId);
      if (epoch !== this.epoch) throw new Error('预览已取消');
      const views = new PluginViews({ host, root: path.join(root, 'state'), confirmClose: async () => 'keep', onError: message => this.host.store.recordPreview(id, version, message) });
      this.sessions.set(sessionId, { root, host, views, parentSessionId });
      return { sessionId, fixture: FIXTURE_PROJECT.script, catalog: views.catalog(sessionId) };
    } catch (error) { host?.close(); fs.rmSync(root, { recursive: true, force: true }); throw error; }
    finally { this.pending--; }
  }
  views(sessionId) {
    const value = this.sessions.get(sessionId);
    if (!value) return null;
    this.host.assertSession(value.parentSessionId); return value.views;
  }
  close(sessionId) {
    const value = this.sessions.get(sessionId); if (!value) return;
    value.views.releaseAll(); value.host.close(); this.sessions.delete(sessionId);
    fs.rmSync(value.root, { recursive: true, force: true });
  }
  closeAll() { this.epoch++; for (const id of this.sessions.keys()) this.close(id); }
}
module.exports = { PluginPreviews };
