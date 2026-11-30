// Long-lived UI instances share the P0 project lifetime, never its short-call execution timer.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, createHash } = require('node:crypto');
const { writeAtomic } = require('./atomic-file.cjs');
const { projectKey } = require('./plugin-host.cjs');
const { projectSnapshot } = require('./plugin-sandbox.cjs');
const { listContent, readContent, writeContent, viewContentId } = require('./plugin-content.cjs');
const { canvasSnapshot } = require('./plugin-command.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const json = value => { const text = JSON.stringify(value); if (!text || Buffer.byteLength(text) > 64 * 1024) throw new Error('视图状态必须是 64KB 以内的 JSON'); return JSON.parse(text); };

function renderView({ entry, files }) {
  const nonce = randomUUID().replaceAll('-', '');
  let html = files[entry];
  if (typeof html !== 'string') throw new Error('视图 HTML 不存在');
  const script = code => `<script nonce="${nonce}">${code.replace(/<\/script/gi, '<\\/script')}</script>`;
  html = html.replace(/<script\s+src=["']([^"']+)["']\s*><\/script>/gi, (_, file) => {
    if (!Object.hasOwn(files, file) || !file.endsWith('.js')) throw new Error(`视图脚本未声明：${file}`);
    new vm.Script(files[file], { filename: file });
    return script(files[file]);
  }).replace(/<link\s+rel=["']stylesheet["']\s+href=["']([^"']+)["']\s*\/?>/gi, (_, file) => {
    if (!Object.hasOwn(files, file) || !file.endsWith('.css')) throw new Error(`视图样式未声明：${file}`);
    return `<style nonce="${nonce}">${files[file].replace(/<\/style/gi, '<\\/style')}</style>`;
  });
  const sdk = fs.readFileSync(path.join(__dirname, 'plugin-view-sdk.js'), 'utf8');
  // The first policy remains effective even if plugin markup adds/removes meta tags.
  const head = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">${script(sdk)}`;
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}

class PluginViews {
  constructor({ host, root, confirmClose, onError }) { this.host = host; this.root = root; this.confirmClose = confirmClose; this.onError = onError; this.instances = new Map(); this.errors = new Map(); }
  release(item) { this.instances.delete(item.id); item.signal.removeEventListener('abort', item.abort); }
  releaseAll() { for (const item of this.instances.values()) this.release(item); }
  file(project, suffix) { return path.join(this.root, projectKey(project), `${hash(suffix)}.json`); }
  read(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error('插件工作区数据不可读取，原文件已保留'); } }
  write(file, value) { writeAtomic(file, JSON.stringify(value)); }
  readState(entry, documentId, file) {
    const id=viewContentId(entry.pluginId,entry.view.name,documentId);
    const stored=readContent(this.host.project,id);
    if(stored)return stored.payload;
    const state=this.read(file,{saved:null,draft:null,dirty:false,viewId:entry.id,documentId});
    // Copy actual P1 drafts once; retain the old file as a recovery backup.
    if(fs.existsSync(file))this.writeState({entry,documentId},state);
    return state;
  }
  writeState(item,state) {
    writeContent(this.host.project,{id:viewContentId(item.entry.pluginId,item.entry.view.name,item.documentId),pluginId:item.entry.pluginId,
      typeId:`${item.entry.pluginId}/view/${item.entry.view.name}`,typeVersion:1,title:`${item.entry.view.title} · ${item.documentId}`,payload:state,preview:JSON.stringify(state.dirty?state.draft:state.saved)});
  }
  catalog(sessionId) {
    const project = this.host.assertSession(sessionId); this.host.refresh();
    const publicEntry = entry => ({ id: entry.id, handle: entry.handle, pluginId: entry.pluginId, title: (entry.view || entry.workspace).title, ...(entry.workspace ? { definition: entry.workspace } : {}) });
    const dir = path.dirname(this.file(project, 'layout'));
    const documents = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')).map(name => this.read(path.join(dir, name), {})).filter(item => item.documentId && item.viewId).map(item => ({ viewId: item.viewId, documentId: item.documentId })) : [];
    for(const document of documents){
      const match=/^([a-z][a-z0-9.-]*)\/view\/([a-z][a-z0-9_]+)$/.exec(document.viewId);
      if(!match)continue;
      const [,pluginId,name]=match,id=viewContentId(pluginId,name,document.documentId);
      if(!readContent(project,id)){const state=this.read(this.file(project,`${pluginId}/${name}/${document.documentId}`),null);if(state)writeContent(project,{id,pluginId,typeId:document.viewId,typeVersion:1,title:`${name} · ${document.documentId}`,payload:state,preview:JSON.stringify(state.dirty?state.draft:state.saved)});}
    }
    for(const content of listContent(project)){const value=readContent(project,content.id)?.payload;if(value?.viewId&&value?.documentId&&!documents.some(d=>d.viewId===value.viewId&&d.documentId===value.documentId))documents.push({viewId:value.viewId,documentId:value.documentId});}
    return { documents, views: this.host.registry.list('view').map(publicEntry), workspaces: this.host.registry.list('workspace').map(publicEntry),
      layout: this.read(this.file(project, 'layout'), { workspaceId: null, width: 300 }),
      errors: [...this.host.loadErrors.entries()].map(([pluginId,message])=>({projectKey:projectKey(project),pluginId,title:pluginId,message})).concat([...this.errors.values()]).filter(error => error.projectKey === projectKey(project)).map(({ projectKey: _, ...error }) => error) };
  }
  layout(sessionId, value) {
    const project = this.host.assertSession(sessionId);
    if (!value || !(value.workspaceId === null || this.catalog(sessionId).workspaces.some(item => item.id === value.workspaceId)) || !Number.isFinite(value.width)) throw new Error('工作区布局无效');
    const layout = { workspaceId: value.workspaceId, width: Math.max(220, Math.min(480, Math.round(value.width))) };
    this.write(this.file(project, 'layout'), layout); return layout;
  }
  open(sessionId, handle, documentId = 'default') {
    const entry = this.host.current(handle, sessionId);
    if (!entry.view) throw new Error('这不是视图贡献');
    if (typeof documentId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(documentId)) throw new Error('视图文档编号无效');
    if (this.instances.size >= 64) throw new Error('请先关闭不用的插件视图');
    const file = this.file(this.host.project, `${entry.pluginId}/${entry.view.name}/${documentId}`);
    const existing = [...this.instances.values()].find(item => item.file === file);
    if (existing) throw new Error('这个视图文档已打开');
    const state = this.readState(entry, documentId, file);
    const id = randomUUID();
    const item = { id, sessionId, handle, file, entry, state, documentId };
    const html = renderView({ ...entry.view, files: entry.files });
    item.signal = this.host.instances.get(entry.pluginId).controller.signal;
    item.abort = () => this.release(item);
    this.instances.set(id, item);
    item.signal.addEventListener('abort', item.abort, { once: true });
    this.errors.delete(`${sessionId}/${entry.id}/${documentId}`);
    return { id, html, documentId, title: entry.view.title, state: state.dirty ? state.draft : state.saved, dirty: state.dirty };
  }
  current(sessionId, id) {
    this.host.assertSession(sessionId);
    const item = this.instances.get(id);
    if (!item || item.sessionId !== sessionId) throw new Error('插件视图已关闭');
    this.host.current(item.handle, sessionId); return item;
  }
  request(sessionId, id, method, args) {
    const item = this.current(sessionId, id);
    const permissions = item.entry.view.permissions;
    if (method === 'project.read' || method === 'canvas.read') {
      if (!permissions.includes(method)) throw new Error(`视图未声明 ${method}`);
      return method === 'project.read' ? projectSnapshot(this.host.project) : canvasSnapshot(this.host.project);
    }
    if (method === 'view.stage') {
      const next = { ...item.state, draft: json(args), dirty: JSON.stringify(args) !== JSON.stringify(item.state.saved) };
      this.writeState(item, next); item.state = next; return { dirty: next.dirty };
    }
    if (method === 'view.save' || method === 'view.discard') {
      const next = method === 'view.save' ? { ...item.state, saved: item.state.draft, draft: item.state.draft, dirty: false }
        : { ...item.state, saved: item.state.saved, draft: item.state.saved, dirty: false };
      this.writeState(item, next); item.state = next; return { state: next.saved, dirty: false };
    }
    if (method === 'command.invoke') {
      if (!args || typeof args.name !== 'string') throw new Error('命令参数无效');
      const command = this.host.registry.list('command').find(entry => entry.pluginId === item.entry.pluginId && entry.command.name === args.name);
      if (!command) throw new Error('命令未声明');
      // Preview only. Applying always returns to the host's existing proposal UI.
      return this.host.preview(sessionId, command.handle, args.input);
    }
    throw new Error('这个视图接口未开放');
  }
  async close(sessionId, id, release = false) {
    const item = this.current(sessionId, id);
    if (!release && item.state.dirty) {
      const decision = await this.confirmClose(item.entry.view.title);
      this.current(sessionId, id);
      if (decision === 'cancel') return false;
      if (decision !== 'keep') this.request(sessionId, id, decision === 'save' ? 'view.save' : 'view.discard');
    }
    this.release(item); return true;
  }
  error(sessionId, id, message) {
    const item = this.current(sessionId, id);
    this.errors.set(`${sessionId}/${item.entry.id}/${item.documentId}`, { projectKey: projectKey(this.host.project), pluginId: item.entry.pluginId, title: item.entry.view.title, message: String(message).slice(0, 300) });
    this.onError?.(String(message).slice(0, 300));
    this.release(item);
  }
}
module.exports = { PluginViews, renderView };
