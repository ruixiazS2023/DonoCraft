// One project session owns its registrations, calls and proposal handles. Package installation remains global.
const semver = require('semver');
const { randomUUID, createHash } = require('node:crypto');
const { callCapability } = require('./plugin-capabilities.cjs');
const { PluginRegistry } = require('./plugin-registry.cjs');
const { draftPlugin } = require('./plugin-draft.cjs');
const { projectSnapshot } = require('./plugin-sandbox.cjs');
const { canvasSnapshot, previewCanvasCommand, applyCanvasCommand, undoCanvasCommand } = require('./plugin-command.cjs');
const { workflowState } = require('./project-store.cjs');
const projectKey = project => createHash('sha256').update(`${project.id}\0${project.rootPath}`).digest('hex');

class PluginHost {
  constructor({ store, sandbox }) {
    this.store = store;
    this.sandbox = sandbox;
    this.registry = new PluginRegistry();
    this.instances = new Map();
    this.loadErrors = new Map();
    this.failures = new Map();
    this.proposals = new Map();
    this.applications = new Map();
    this.project = null;
  }
  open(project) {
    this.close();
    this.project = project;
    this.refresh();
  }
  close() {
    for (const id of this.instances.keys()) this.unload(id);
    this.failures.clear();
    this.proposals.clear();
    this.applications.clear();
    this.project = null;
  }
  assertSession(sessionId) {
    if (!sessionId || this.project?.sessionId !== sessionId) throw new Error('插件项目会话已失效');
    return this.project;
  }
  unload(id) {
    const instance = this.instances.get(id);
    if (!instance) return;
    instance.controller.abort();
    instance.dispose();
    this.instances.delete(id);
    for (const [key, proposal] of this.proposals) if (proposal.pluginId === id) this.proposals.delete(key);
  }
  resolvePackage(id,version,selections,trail=[],resolved=new Map()){
    if(resolved.has(id))return resolved.get(id);
    if(trail.includes(id)||trail.length>=12)throw new Error(`插件依赖循环或过深：${[...trail,id].join(' → ')}`);
    if(this.failures.get(id)===version)throw new Error(`${id}@${version} 初始化失败，请重新启用`);
    const loaded=this.store.load(id,version,{verify:true});const dependencies=[];
    for(const [dep,range]of Object.entries(loaded.manifest.dependencies||{})){
      const selected=selections[dep];
      if(!selected||!semver.satisfies(selected,range))throw new Error(`缺少已启用依赖 ${dep}@${range}`);
      if(this.store.entry(dep,selected).status!=='installed')throw new Error(`依赖 ${dep}@${selected} 尚未安装`);
      dependencies.push([dep,this.resolvePackage(dep,selected,selections,[...trail,id],resolved).stamp]);
    }
    for(const workspace of loaded.manifest.contributes.workspaces||[])for(const provider of [workspace.primary,workspace.secondary])if(provider.plugin&&provider.plugin!==id){
      const dependency=resolved.get(provider.plugin);
      if(!dependency?.loaded.manifest.contributes.views.some(view=>view.name===provider.view))throw new Error(`依赖缺少公开视图 ${provider.plugin}/${provider.view}`);
    }
    const value={loaded,version,stamp:createHash('sha256').update(JSON.stringify({version,hashes:loaded.hashes,dependencies})).digest('hex')};resolved.set(id,value);return value;
  }
  refresh() {
    if(!this.project)return;
    const selections=this.store.projects[projectKey(this.project)]||{},resolved=new Map();this.loadErrors.clear();
    for(const [id,version]of Object.entries(selections))try{this.resolvePackage(id,version,selections,[],resolved);}catch(error){this.loadErrors.set(id,error.message);}
    for(const id of this.loadErrors.keys())resolved.delete(id);
    for(const [id,instance]of this.instances)if(resolved.get(id)?.stamp!==instance.stamp)this.unload(id);
    for(const [id,{loaded,version,stamp}]of resolved){if(this.instances.has(id))continue;
      const instance={pluginId:id,pluginName:loaded.manifest.name,version,stamp,sessionId:this.project.sessionId,instanceId:randomUUID()};
      const controller=new AbortController(),dispose=this.registry.register(instance,loaded);this.instances.set(id,{...instance,controller,dispose});
    }
  }
  list(sessionId = null) {
    if (sessionId) this.assertSession(sessionId);
    if(sessionId)this.refresh();return this.store.list(sessionId ? projectKey(this.project) : null).map(plugin=>({...plugin,activationError:sessionId?this.loadErrors.get(plugin.id)||null:null}));
  }
  manage(operation, sessionId, id, version) {
    const project = sessionId ? this.assertSession(sessionId) : null;
    if (!project && !['reject', 'remove'].includes(operation)) throw new Error('请先打开项目再启用插件');
    const key = project ? projectKey(project) : null;
    try {
      if(['install','enable','rollback'].includes(operation)){let target=version;if(operation==='rollback'){const current=this.store.enabledVersion(id,key);target=this.store.plugins[id]?.versions.filter(item=>item.status==='installed'&&semver.lt(item.version,current)).sort((a,b)=>semver.compare(a.version,b.version)).at(-1)?.version;}if(target){this.failures.delete(id);this.resolvePackage(id,target,{...(this.store.projects[key]||{}),[id]:target});}}
      let result;
      if (operation === 'remove') result = this.store.remove(id);
      else if (operation === 'reject') result = this.store.reject(id, version);
      else if (operation === 'disable' || operation === 'rollback') result = this.store[operation](id, key);
      else if (operation === 'enable' || operation === 'install') result = this.store[operation](id, version, key);
      else throw new Error('未知插件操作');
      this.failures.delete(id);
      return result;
    } finally {
      // Removal may commit disabled state before filesystem cleanup fails. Honor that state immediately.
      this.refresh();
    }
  }

  tools(project) {
    if (this.project?.rootPath !== project.rootPath || this.project?.id !== project.id) return [];
    this.refresh();
    return this.registry.list('tool');
  }
  commands(sessionId) {
    this.assertSession(sessionId);
    this.refresh();
    return this.registry.list('command').filter(entry => entry.command.permissions.includes('canvas.propose')
      && !(entry.command.inputSchema.required || []).length).map(entry => ({
      id: entry.handle, pluginId: entry.pluginId, pluginName: entry.pluginName, version: entry.version,
      name: entry.command.name, title: entry.command.title, description: entry.command.description, effect: entry.effect,
    }));
  }
  current(handle, sessionId) {
    this.assertSession(sessionId);
    this.refresh();
    const entry = this.registry.resolve(handle);
    if (!entry || entry.sessionId !== sessionId) throw new Error('插件已停用、版本已切换或文件已变化，请重新运行');
    return entry;
  }
  // This is the narrow RPC capability boundary. No renderer-supplied identity or arbitrary IPC channel is used.
  request(entry, method, args, snapshot, canvas, signal) {
    if (signal.aborted) throw new Error('插件调用已停止');
    this.current(entry.handle, entry.sessionId);
    return callCapability(entry, method, args, snapshot, canvas);
  }

  async run(entry, input, project, signal) {
    if (project.rootPath !== this.project?.rootPath || project.id !== this.project?.id) throw new Error('插件项目范围无效');
    const current = this.current(entry.handle, entry.sessionId);
    const instance = this.instances.get(current.pluginId);
    const callSignal = signal ? AbortSignal.any([signal, instance.controller.signal]) : instance.controller.signal;
    const permissions = (current.tool || current.command).permissions;
    const snapshot = permissions.includes('project.read') ? projectSnapshot(project) : null;
    const canvas = permissions.includes('canvas.read') ? canvasSnapshot(project) : null;
    let output;
    try {
      output = await this.sandbox.run(current, input, snapshot, canvas, {
        signal: callSignal,
        request: (method, args) => this.request(current, method, args, snapshot, canvas, callSignal),
      });
    } catch (error) {
      if (error.code === 'activation_failed' && this.instances.get(current.pluginId) === instance) {
        this.unload(current.pluginId);
        this.failures.set(current.pluginId, current.version);
      }
      throw error;
    }
    if (callSignal.aborted) throw new Error('插件调用已停止');
    this.current(entry.handle, entry.sessionId);
    return output;
  }
  draft(manifest, files) { return draftPlugin({ store: this.store, sandbox: this.sandbox }, manifest, files); }
  async preview(sessionId, handle, input) {
    const project = this.assertSession(sessionId);
    const entry = this.current(handle, sessionId);
    if (!entry.command?.permissions.includes('canvas.propose')) throw new Error('这个插件不能提出画布修改');
    const before = workflowState(project);
    const output = await this.run(entry, input, project);
    const proposal = previewCanvasCommand(project, output, before);
    if (!proposal) throw new Error('插件命令没有产生画布变化');
    const proposalId = randomUUID();
    this.proposals.set(proposalId, { sessionId, handle, pluginId: entry.pluginId, ...proposal });
    return { proposalId, commandId: handle, pluginId: entry.pluginId, pluginName: entry.pluginName, version: entry.version,
      title: entry.command.title, summary: proposal.summary, note: proposal.note, before: proposal.before, after: proposal.after };
  }
  apply(sessionId, proposalId) {
    const project = this.assertSession(sessionId);
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.sessionId !== sessionId) throw new Error('这个插件预览已失效，请重新运行');
    this.current(proposal.handle, sessionId);
    const change = applyCanvasCommand(project, proposal);
    if (!change) throw new Error('画布无需重复应用');
    this.proposals.delete(proposalId);
    this.applications.set(proposalId, { sessionId, change });
    return { proposalId, summary: change.summary, workflow: workflowState(project) };
  }
  undo(sessionId, proposalId) {
    const project = this.assertSession(sessionId);
    const application = this.applications.get(proposalId);
    if (!application || application.sessionId !== sessionId) throw new Error('这个插件修改没有可撤销的记录');
    undoCanvasCommand(project, application.change);
    this.applications.delete(proposalId);
    return { proposalId, workflow: workflowState(project) };
  }
}
module.exports = { PluginHost, projectKey };
