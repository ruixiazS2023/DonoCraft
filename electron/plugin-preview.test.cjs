const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {PluginHost}=require('./plugin-host.cjs');
const {PluginStore}=require('./plugin-store.cjs');
const {PluginPreviews}=require('./plugin-preview.cjs');
const {studioSource}=require('./plugin-studio.cjs');
const {initializeProject}=require('./project-store.cjs');
const {readWorkspace}=require('./workspace-store.cjs');
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'donocraft-preview-'));
 const project={...await initializeProject(path.join(root,'real')),sessionId:'real'};
 const host=new PluginHost({store:new PluginStore(path.join(root,'packages')),sandbox:{async run(entry,input){return {text:input.input.map(i=>i.text).join('\n'),report:'fixture'};}}});host.open(project);
 const source=studioSource();await host.draft(source.manifest,source.files);
 const previews=new PluginPreviews({host,root:path.join(root,'previews')});
 t.after(()=>{previews.closeAll();host.close();fs.rmSync(root,{recursive:true,force:true})});
 return {root,project,host,source,previews};
}
test('interactive preview uses independent packages/project/notes and revokes its session on close',async t=>{
 const {project,host,source,previews}=await fixture(t);const before=readWorkspace(project);
 const preview=await previews.start('real',source.manifest.id,source.manifest.version);
 assert.notEqual(preview.sessionId,'real');assert.equal(host.list('real')[0].enabledVersion,null);
 const views=previews.views(preview.sessionId), view=preview.catalog.views.find(item=>item.id.endsWith('/characters'));
 const doc=views.open(preview.sessionId,view.handle);
 assert.match(views.request(preview.sessionId,doc.id,'project.read',{}).script,/林夏/);
 assert.throws(()=>views.request('real',doc.id,'project.read',{}),/会话/);
 const note=views.open(preview.sessionId,preview.catalog.views[0].handle);
 views.request(preview.sessionId,note.id,'view.stage',{text:'preview only'});
 views.error(preview.sessionId,note.id,'preview runtime failure');
 assert.match(host.store.source(source.manifest.id,null).preview.error,/runtime failure/);
 assert.deepEqual(readWorkspace(project),before);
 const directory=previews.sessions.get(preview.sessionId).root;
 previews.close(preview.sessionId);assert.equal(fs.existsSync(directory),false);assert.equal(previews.views(preview.sessionId),null);
 assert.throws(()=>views.request(preview.sessionId,doc.id,'project.read',{}),/会话/);
});
test('source inspection exposes structural failures and immutable version file changes for repair',async t=>{
 const {host,source}=await fixture(t);
 const files={...source.files,'characters.js':'const = broken;'};
 const broken=await host.draft({...source.manifest,version:'9.0.0'},files);assert.equal(broken.plugin.status,'test_failed');
 const read=host.store.source(source.manifest.id,null);assert.equal(read.manifest.version,'9.0.0');assert.ok(read.test.passed < read.test.total);
 assert.equal(read.changes.find(item=>item.file==='characters.js').before,source.files['characters.js']);
 assert.equal(read.changes.find(item=>item.file==='manifest.json').type,'modified');
 const repaired=await host.draft({...source.manifest,version:'9.0.1'},source.files);assert.equal(repaired.plugin.status,'tested');
 assert.equal(host.store.source(source.manifest.id,source.manifest.version).files['characters.js'],source.files['characters.js']);
});

test('restart discards only stale preview artifacts and keeps installed sources',async t=>{
 const {root,host,source,previews}=await fixture(t);const stale=path.join(root,'previews','stale-session');fs.mkdirSync(stale,{recursive:true});
 fs.writeFileSync(path.join(stale,'draft.json'),'temporary');
 const restarted=new PluginPreviews({host,root:path.join(root,'previews')});
 assert.equal(fs.existsSync(stale),false);assert.equal(host.store.source(source.manifest.id,null).manifest.id,source.manifest.id);
 restarted.closeAll();previews.closeAll();
});
