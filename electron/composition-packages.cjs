const fs = require('node:fs'), path = require('node:path');
const { z } = require('zod');
const { writeAtomic } = require('./atomic-file.cjs');
const { readTextFile } = require('./bounded-file.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost, projectKey } = require('./plugin-host.cjs');
const { PLUGIN_ID, SEMVER } = require('./plugin-manifest.cjs');
const { compileComposition, bundledComposition } = require('./official-composition.cjs');
const selection = z.record(z.string().regex(PLUGIN_ID), z.string().regex(SEMVER)).nullable();
const snapshot = z.object({ config: z.string().max(65536).nullable(), projectKey: z.string().regex(/^[a-f0-9]{64}$/), selection }).strict();
const fields = { api: z.literal(1), phase: z.enum(['applying','installed','restoring']), previous: snapshot, next: snapshot, hash: z.string().regex(/^[a-f0-9]{64}$/) };
const base = z.object(fields).strict();
const recordSchema = z.object({ ...fields, prior: base.refine(value=>value.phase==='installed').nullable().optional() }).strict();
const configPath = directory => path.join(directory,'official-composition.json');
const recordPath = directory => path.join(directory,'composition-install.json');
function config(directory) { try { return readTextFile(configPath(directory),65536); } catch(error) { if(error.code==='ENOENT')return null;throw error; } }
function readRecord(directory) {
  try { return recordSchema.parse(JSON.parse(readTextFile(recordPath(directory),512*1024))); }
  catch(error) { if(error.code==='ENOENT')return null;throw new Error('组合安装恢复记录无法读取，请保留文件并恢复备份'); }
}
function writeConfig(directory,value) { if(value===null)fs.rmSync(configPath(directory),{force:true});else writeAtomic(configPath(directory),value); }
function validateSelection(store, value) {
  if (store.loadError) throw store.loadError;
  const check = new PluginHost({store,sandbox:null});
  for(const [id,version] of Object.entries(value||{})) {
    if(store.entry(id,version).status!=='installed')throw new Error('上次组合所需的插件版本已不可用');
    check.resolvePackage(id,version,value);
  }
}
function applySnapshot(directory,value,host) {
  const store=host?.store || new PluginStore(path.join(directory,'plugin-packages'));
  validateSelection(store,value.selection);
  if(value.selection===null)delete store.projects[value.projectKey];else store.projects[value.projectKey]=structuredClone(value.selection);
  store.save();writeConfig(directory,value.config);
}
function undoRecord(directory,record,host) {
  const store=host?.store || new PluginStore(path.join(directory,'plugin-packages'));
  if(record.phase==='applying')for(const [id,version]of Object.entries(record.next.selection||{})){
    const plugin=store.plugins[id];
    if(plugin?.versions.some(item=>item.version===version&&item.status==='draft')){
      plugin.versions=plugin.versions.filter(item=>item.version!==version);
      if(!plugin.versions.length)delete store.plugins[id];
    }
  }
  applySnapshot(directory,record.previous,{store});
  if(record.phase==='applying'&&record.prior)writeAtomic(recordPath(directory),JSON.stringify(record.prior));
  else {
    if(record.phase==='restoring')fs.rmSync(path.join(directory,'official-recovery.json'),{force:true});
    fs.rmSync(recordPath(directory),{force:true});
  }
}
function recoverCompositionInstall(directory) {
  const record=readRecord(directory);
  if(record&&record.phase!=='installed')undoRecord(directory,record);
}
class CompositionPackages {
  constructor({directory,host,getCurrent}) { Object.assign(this,{directory,host,getCurrent}); }
  current() {
    const input=this.getCurrent();compileComposition(input);
    if(input.mode!=='default')throw new Error('恢复界面不能导出制作组合');
    return input;
  }
  isInstalled(hash) {
    const record=readRecord(this.directory);
    if(!record||record.phase!=='installed'||record.hash!==hash||record.next.projectKey!==projectKey(this.host.project)||!this.status().canRestore)return false;
    validateSelection(this.host.store,record.next.selection);return true;
  }
  begin(nextSelection,composition,hash) {
    const prior=readRecord(this.directory);
    if(prior&&prior.phase!=='installed')throw new Error('请先恢复未完成的组合安装');
    const key=projectKey(this.host.project),previous={config:config(this.directory),projectKey:key,selection:Object.hasOwn(this.host.store.projects,key)?structuredClone(this.host.store.projects[key]):null};
    validateSelection(this.host.store,previous.selection);
    const next={config:composition?JSON.stringify(composition):previous.config,projectKey:key,selection:nextSelection};
    const record=recordSchema.parse({api:1,phase:'applying',previous,next,hash,prior:prior?base.parse(prior):null});
    writeAtomic(recordPath(this.directory),JSON.stringify(record));return record;
  }
  commit(record) {
    writeConfig(this.directory,record.next.config);
    const {prior,...installed}=record;
    writeAtomic(recordPath(this.directory),JSON.stringify({...installed,phase:'installed'}));
  }
  rollback(record) { undoRecord(this.directory,record,this.host); }
  status() {
    const record=readRecord(this.directory);
    const current=config(this.directory);
    const pendingRestart=JSON.stringify(compileComposition(current===null?bundledComposition('default'):JSON.parse(current)))!==JSON.stringify(compileComposition(this.getCurrent()));
    if(!record)return{canRestore:false,pendingRestart};
    if(record.phase!=='installed')throw new Error('请先重启以恢复未完成的安装');
    const conflict=current!==record.next.config || JSON.stringify(Object.entries(this.host.store.projects[record.next.projectKey]||{}).sort())!==JSON.stringify(Object.entries(record.next.selection||{}).sort());
    return{canRestore:!conflict,pendingRestart,conflict};
  }
  restore() {
    const record=readRecord(this.directory);
    if(!record||!this.status().canRestore)throw new Error('没有可恢复的上次组合，或当前配置/启用状态已变化');
    validateSelection(this.host.store,record.previous.selection);
    writeAtomic(recordPath(this.directory),JSON.stringify({...record,phase:'restoring'}));
    try{undoRecord(this.directory,{...record,phase:'restoring'},this.host);}
    catch(error){error.recoveryPending=true;throw error;}
    return true;
  }
}
module.exports={CompositionPackages,recoverCompositionInstall};
