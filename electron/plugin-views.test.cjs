const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { PluginViews, renderView } = require('./plugin-views.cjs');
const { installStudio } = require('./plugin-studio.cjs');
const { initializeProject } = require('./project-store.cjs');
const { parseManifest } = require('./plugin-manifest.cjs');
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-views-'));
  const project = { ...await initializeProject(path.join(root, 'project')), sessionId: 'a' };
  const host = new PluginHost({ store: new PluginStore(path.join(root, 'packages')), sandbox: { async run(entry,input) { return {text:input.input.map(i=>i.text).join('\n'),report:'fixture'}; } } });
  host.open(project); await installStudio(host, 'a');
  let decision = 'cancel';
  const views = new PluginViews({ host, root: path.join(root, 'views'), confirmClose: async () => decision });
  t.after(() => { host.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, project, host, views, decide: value => { decision = value; } };
}
test('UI-only packages register real views/workspaces without exposing Agent tools; invalid references fail', async t => {
  const { host, project, views } = await fixture(t);
  assert.equal(host.tools(project).length, 1); assert.equal(host.commands('a').length, 0);
  assert.equal(views.catalog('a').views.length, 2); assert.equal(views.catalog('a').workspaces.length, 2);
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'plugins/screenwriter-studio/manifest.json')));
  manifest.contributes.workspaces[0].secondary.view = 'missing';
  assert.throws(() => parseManifest(manifest), /未声明视图/);
});
test('document drafts are independent, recover across project sessions/disable, and close decisions preserve saved content', async t => {
  const { host, views, project, decide } = await fixture(t);
  let notebook = views.catalog('a').views.find(view => view.id.endsWith('/notebook'));
  const a = views.open('a', notebook.handle, 'one'), b = views.open('a', notebook.handle, 'two');
  views.request('a', a.id, 'view.stage', { text: '中文创作内容' }); views.request('a', a.id, 'view.save');
  views.request('a', a.id, 'view.stage', { text: '恢复草稿' });
  views.request('a', b.id, 'view.stage', { text: '第二份文档' });
  assert.equal(await views.close('a', a.id), false);
  decide('keep'); assert.equal(await views.close('a', a.id), true);
  let recovered = views.open('a', notebook.handle, 'one'); assert.equal(recovered.state.text, '恢复草稿'); assert.equal(recovered.dirty, true);
  decide('discard'); await views.close('a', recovered.id);
  recovered = views.open('a', notebook.handle, 'one'); assert.equal(recovered.state.text, '中文创作内容');
  assert.throws(() => views.request('a', recovered.id, 'project.read', {}), /未声明/);
  assert.throws(() => views.request('a', recovered.id, 'filesystem.read', {}), /未开放/);
  assert.throws(() => views.open('a', notebook.handle, '../foreign'), /编号/);
  host.manage('disable', 'a', 'local.screenwriter-studio');
  assert.throws(() => views.request('a', b.id, 'view.save'), /已关闭/);
  host.open({ ...project, sessionId: 'new' });
  host.manage('enable', 'new', 'local.screenwriter-studio', require('./plugin-studio.cjs').studioSource().manifest.version);
  notebook = views.catalog('new').views.find(view => view.id.endsWith('/notebook'));
  assert.throws(() => views.open('a', notebook.handle), /会话/);
  assert.equal(views.open('new', notebook.handle, 'two').state.text, '第二份文档');
  assert.equal(views.catalog('new').documents.length, 2);
});
test('artifact changes revoke open handles; runtime failures can reopen the same saved draft', async t => {
  const { host, views } = await fixture(t);
  const notebook = views.catalog('a').views[0];
  const doc = views.open('a', notebook.handle);
  views.request('a', doc.id, 'view.stage', { text: 'before crash' });
  views.error('a', doc.id, 'runtime exploded'); assert.equal(views.catalog('a').errors.length, 1);
  const reopened = views.open('a', notebook.handle); assert.equal(reopened.state.text, 'before crash');
  assert.equal(views.catalog('a').errors.length, 0);
  fs.appendFileSync(path.join(host.store.dir('local.screenwriter-studio', require('./plugin-studio.cjs').studioSource().manifest.version), 'notes.js'), '\n// tamper');
  assert.throws(() => views.request('a', reopened.id, 'view.save'), /已停用/);
  assert.equal(views.instances.size, 0);
});
test('layout persistence validates available providers; CSP is first and only declared script/style resources get nonces', async t => {
  const { views, project, host, root } = await fixture(t);
  const workspaceId = views.catalog('a').workspaces[0].id;
  views.layout('a', { workspaceId, width: 999 }); assert.equal(views.catalog('a').layout.width, 480);
  assert.throws(() => views.layout('a', { workspaceId: 'foreign', width: 300 }), /无效/);
  const restored = new PluginViews({ host, root: path.join(root, 'views') }); assert.equal(restored.catalog('a').layout.workspaceId, workspaceId);
  const html = renderView({ entry: 'view.html', files: { 'view.html': '<script src="app.js"></script><link rel="stylesheet" href="app.css">', 'app.js': 'window.hello=true', 'app.css': 'body{color:red}' } });
  assert.match(html, /<head><meta http-equiv="Content-Security-Policy"/); assert.match(html, /connect-src 'none'/);
  assert.match(html, /<script nonce=/); assert.match(html, /<style nonce=/);
  assert.throws(() => renderView({ entry: 'x.html', files: { 'x.html': '<script src="undeclared.js"></script>' } }), /未声明/);
});

test('failed atomic state writes keep the last acknowledged draft and remain retryable', async t => {
  const { views, root } = await fixture(t);
  const doc = views.open('a', views.catalog('a').views[0].handle);
  views.request('a', doc.id, 'view.stage', { text: '已确认的草稿' });
  const write=views.writeState;
  try {
    views.writeState=()=>{throw new Error('fixture disk failure');};
    assert.throws(() => views.request('a', doc.id, 'view.stage', { text: '未确认的输入' }), /disk failure/);
    assert.equal(views.current('a', doc.id).state.draft.text, '已确认的草稿');
  } finally { views.writeState=write; }
  views.request('a', doc.id, 'view.stage', { text: '重试后的输入' });
  await views.close('a', doc.id, true);
  assert.equal(views.open('a', views.catalog('a').views[0].handle).state.text, '重试后的输入');
});
test('P1 profile drafts are copied into formal project content and retained after removing the profile file',async t=>{
 const {views,host,project}=await fixture(t);const entry=views.catalog('a').views[0];const file=views.file(project,`${entry.pluginId}/notebook/legacy`);const state={saved:{text:'正式旧内容'},draft:{text:'保留的恢复草稿'},dirty:true,viewId:entry.id,documentId:'legacy'};views.write(file,state);
 assert.ok(views.catalog('a').documents.some(d=>d.documentId==='legacy'));fs.unlinkSync(file);const doc=views.open('a',entry.handle,'legacy');assert.deepEqual(doc.state,state.draft);
 host.manage('disable','a',entry.pluginId);const content=require('./plugin-content.cjs').listContent(project);assert.ok(content.some(c=>c.typeVersion===1&&c.preview.includes('恢复草稿')));
});
