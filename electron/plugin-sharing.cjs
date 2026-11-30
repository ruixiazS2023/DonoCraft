// Portable packages carry declared source and explicit dependencies only, never grants/profile/project state.
const { createHash } = require('node:crypto');
const { z } = require('zod');
const semver = require('semver');
const { compileComposition } = require('./official-composition.cjs');
const { CompositionPackages } = require('./composition-packages.cjs');
const { readTextFile } = require('./bounded-file.cjs');
const { parseManifest, checkFiles } = require('./plugin-manifest.cjs');
const { PluginHost, projectKey } = require('./plugin-host.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const canonical = (value) =>
  JSON.stringify(
    (function sort(value) {
      if (Array.isArray(value)) return value.map(sort);
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sort(value[key])]),
        );
      return value;
    })(value),
  );
const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const shape = z
  .object({
    format: z.literal('donocraft-workspace'),
    version: z.literal(2),
    root: z.object({ id: z.string(), version: z.string() }).strict().optional(),
    composition: z.object({ manifest: z.record(z.string(),z.unknown()), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
    packages: z
      .array(
        z
          .object({
            manifest: z.record(z.string(), z.unknown()),
            files: z.record(z.string(), z.string()),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .max(16),
  })
  .strict();
function verifyBundle(input) {
  if (Buffer.byteLength(JSON.stringify(input)) > 4 * 1024 * 1024) throw new Error('工作室包超过 4MB');
  const bundle = shape.parse(input),
    packages = new Map();
  if(bundle.composition){
    if(Buffer.byteLength(JSON.stringify(bundle.composition.manifest))>65536)throw new Error('组合配置超过64KB');
    if(hash(bundle.composition.manifest)!==bundle.composition.sha256)throw new Error('组合配置哈希不匹配');
    if(compileComposition(bundle.composition.manifest).mode!=='default')throw new Error('只能分享正常制作组合');
  }
  if(!bundle.packages.length){
    if(bundle.root||!bundle.composition)throw new Error('空包没有组合声明，或根插件无效');
    return {bundle,order:[]};
  }
  if(!bundle.root)throw new Error('工作室根插件缺失');
  for (const item of bundle.packages) {
    const manifest = parseManifest(item.manifest);
    checkFiles(item.files, manifest);
    if (hash({ manifest: item.manifest, files: item.files }) !== item.sha256)
      throw new Error(`包哈希不匹配：${manifest.id}`);
    if (packages.has(manifest.id)) throw new Error('一个工作室包只能包含每个插件的一个明确版本');
    packages.set(manifest.id, { ...item, parsed: manifest });
  }
  if (packages.get(bundle.root.id)?.parsed.version !== bundle.root.version) throw new Error('工作室根插件缺失');
  const order = [],
    visiting = new Set(),
    done = new Set();
  function visit(id) {
    if (done.has(id)) return;
    if (visiting.has(id)) throw new Error('工作室包依赖循环');
    const item = packages.get(id);
    if (!item) throw new Error(`缺少依赖 ${id}`);
    visiting.add(id);
    for (const [dep, range] of Object.entries(item.parsed.dependencies)) {
      if (!semver.satisfies(packages.get(dep)?.parsed.version || '0.0.0', range) || !packages.has(dep))
        throw new Error(`缺少依赖 ${dep}@${range}`);
      visit(dep);
    }
    visiting.delete(id);
    done.add(id);
    order.push(item);
  }
  visit(bundle.root.id);
  if (order.length !== packages.size) throw new Error('包包含无关插件，请按根插件依赖导出');
  return { bundle, order };
}
function exportBundle(host, id, version) {
  const selections = host.project ? host.store.projects[projectKey(host.project)] || {} : {},
    packages = new Map();
  function add(id, version) {
    if (packages.has(id)) {
      if (packages.get(id).manifest.version !== version) throw new Error('工作室依赖版本冲突');
      return;
    }
    const state = host.store.entry(id, version);
    if (!['tested', 'installed'].includes(state.status)) throw new Error('请先修复并测试通过后导出工作室');
    const source = host.store.source(id, version),
      item = { manifest: source.manifest, files: source.files };
    packages.set(id, { ...item, sha256: hash(item) });
    const parsed = parseManifest(source.manifest);
    for (const [dep, range] of Object.entries(parsed.dependencies)) {
      const candidates = host.store.plugins[dep]?.versions
        .filter((v) => ['tested', 'installed'].includes(v.status) && semver.satisfies(v.version, range))
        .sort((a, b) => semver.rcompare(a.version, b.version));
      const selected = candidates?.find((v) => v.version === selections[dep]) || candidates?.[0];
      if (!selected) throw new Error(`缺少可导出的依赖 ${dep}@${range}`);
      add(dep, selected.version);
    }
  }
  add(id, version);
  const bundle = { format: 'donocraft-workspace', version: 2, root: { id, version }, packages: [...packages.values()] };
  verifyBundle(bundle);
  return bundle;
}
class PluginSharing {
  constructor({ host, composition = null, assertCurrent = () => {} }) {
    this.host = host;this.assertCurrent=assertCurrent;this.busy=false;this.blocked=false;
    this.compositions=composition?new CompositionPackages({...composition,host}):null;
  }
  export(id,version,{includeComposition=true}={}) {
    const bundle=id?exportBundle(this.host,id,version):{format:'donocraft-workspace',version:2,packages:[]};
    if(includeComposition){
      if(!this.compositions)throw new Error('当前宿主不支持组合分享');
      const manifest=this.compositions.current();bundle.composition={manifest,sha256:hash(manifest)};
    }
    verifyBundle(bundle);return bundle;
  }
  compositionStatus(){return this.compositions?.status()||{canRestore:false,pendingRestart:false};}
  restoreComposition(){if(this.busy||this.blocked)throw new Error('请先完成或恢复安装');try{return this.compositions.restore();}catch(error){if(error.recoveryPending)this.blocked=true;throw error;}}
  inspect(input) {
    const { bundle, order } = verifyBundle(input);
    return {
      root: bundle.root,
      composition: bundle.composition ? {id:bundle.composition.manifest.id,title:compileComposition(bundle.composition.manifest).plugins.find(row=>row.service==='workbench').config.manifest.canvas.title,mode:bundle.composition.manifest.mode,restartRequired:true} : null,
      packages: order.map((item) => ({
        id: item.parsed.id,
        version: item.parsed.version,
        name: item.parsed.name,
        dependencies: item.parsed.dependencies,
        permissions: [
          ...new Set(
            [
              ...item.parsed.tools,
              ...item.parsed.contributes.commands,
              ...item.parsed.contributes.agents,
              ...item.parsed.contributes.drivers,
              ...item.parsed.contributes.views,
            ].flatMap((c) => c.permissions),
          ),
        ],
        localTasks: item.parsed.contributes.localTasks.map((t) => ({ title: t.title, interpreter: t.interpreter })),
        sha256: item.sha256,
      })),
    };
  }
  async import(input, sessionId) {
    if(this.busy||this.blocked)throw new Error('已有安装正在进行或等待恢复');
    this.host.assertSession(sessionId);this.assertCurrent();
    const { order, bundle } = verifyBundle(structuredClone(input));
    if(bundle.composition&&!this.compositions)throw new Error('当前宿主不支持组合安装');
    // Test a complete temporary installation first; failed tests/activation do not partially change the real project.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-import-'));
    const temporary = new PluginHost({ store: new PluginStore(root), sandbox: this.host.sandbox });
    const project = { ...this.host.project };
    temporary.open(project);
    this.busy=true;
    let changed=false;
    let transaction=null,previous=null,key=null;
    try {
      for (const item of order) {
        const result = await temporary.draft(item.manifest, item.files);
        if (result.plugin.status !== 'tested') throw new Error(`${item.parsed.id} 的本机测试没有通过`);
        temporary.manage('install', sessionId, item.parsed.id, item.parsed.version);
      }
      temporary.refresh();
      if (temporary.loadErrors.size) throw new Error([...temporary.loadErrors.values()].join('；'));
      this.host.assertSession(sessionId);this.assertCurrent();
      // Detect immutable collisions before copying any version.
      for (const item of order) {
        const versions = this.host.store.plugins[item.parsed.id]?.versions || [];
        const same = versions.find((v) => v.version === item.parsed.version);
        if (same) {
          const source = this.host.store.source(item.parsed.id, item.parsed.version);
          if (
            hash({ manifest: source.manifest, files: source.files }) !== item.sha256 ||
            !['tested', 'installed'].includes(same.status)
          )
            throw new Error(`本机已有不同或未通过的同版本 ${item.parsed.id}@${item.parsed.version}，请分叉或提高版本`);
        } else if (versions.some((v) => semver.gt(v.version, item.parsed.version)))
          throw new Error(`本机已有 ${item.parsed.id} 的更高版本，请分叉或导入更新版本`);
      }
      if(this.compositions?.isInstalled(hash(bundle))){
        const plugins=this.host.list(sessionId);
        if(order.some(item=>this.host.loadErrors.has(item.parsed.id)))throw new Error('已安装插件暂时不可用，请检查启用状态');
        return{root:bundle.root,plugins,restartRequired:Boolean(bundle.composition),alreadyInstalled:true};
      }
      key=projectKey(this.host.project);
      previous=Object.hasOwn(this.host.store.projects,key)?structuredClone(this.host.store.projects[key]):null;
      const selections={...(previous||{})};for(const item of order)selections[item.parsed.id]=item.parsed.version;
      if(this.compositions)transaction=this.compositions.begin(selections,bundle.composition?.manifest,hash(bundle));
      changed=true;
      for (const item of order) {
        this.host.assertSession(sessionId);this.assertCurrent();
        if (!this.host.store.plugins[item.parsed.id]?.versions.some((v) => v.version === item.parsed.version)) {
          this.host.store.saveDraft(item.manifest, item.files);
          const checked = temporary.store.entry(item.parsed.id, item.parsed.version);
          this.host.store.recordTest(
            item.parsed.id,
            item.parsed.version,
            checked.test.results,
            temporary.store.load(item.parsed.id, item.parsed.version, { verify: true }).hashes,
          );
        }
        if (this.host.store.entry(item.parsed.id, item.parsed.version).status !== 'installed')
          this.host.store.install(item.parsed.id, item.parsed.version);
      }
      this.host.assertSession(sessionId);
      for (const item of order) this.host.failures.delete(item.parsed.id);
      if(bundle.root)this.host.resolvePackage(bundle.root.id, bundle.root.version, selections);
      this.host.store.projects[key] = selections;
      this.host.store.save();
      this.host.refresh();
      if(order.some(item=>this.host.loadErrors.has(item.parsed.id)))throw new Error('安装后的插件启用失败');
      if(transaction)this.compositions.commit(transaction);
      return { root: bundle.root, plugins: this.host.list(sessionId), restartRequired:Boolean(bundle.composition) };
    } catch(error) {
      if(changed&&key!==null)try{
        if(transaction)this.compositions.rollback(transaction);
        else{if(previous===null)delete this.host.store.projects[key];else this.host.store.projects[key]=previous;this.host.store.save();}
        this.host.refresh();
      }catch{this.blocked=true;throw new Error('安装恢复尚未完成，请保留文件并重启恢复');}
      throw error;
    } finally {
      this.busy=false;
      temporary.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  async fork(id, version, newId, name) {
    const source = this.host.store.source(id, version);
    if (this.host.store.plugins[newId]) throw new Error('这个分叉标识已存在，请选择新标识');
    const manifest = { ...source.manifest, id: newId, name, version: '0.1.0', forkOf: { id, version } };
    if (manifest.dependencies?.[id]) throw new Error('分叉自身依赖无效');
    for (const workspace of manifest.contributes?.workspaces || [])
      for (const provider of [workspace.primary, workspace.secondary])
        if (provider.plugin === id) provider.plugin = newId;
    return this.host.draft(manifest, source.files);
  }
}
function readBundleFile(file){return JSON.parse(readTextFile(file,4*1024*1024));}
module.exports = { PluginSharing, exportBundle, verifyBundle, hash, readBundleFile };
