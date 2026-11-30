const { writeAtomic } = require('./atomic-file.cjs');
// Global immutable package versions; project selections are persisted separately in state.json.
// Tests bind the manifest and every declared file to the exact installed artifact.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseManifest, checkFiles, compareVersions, exposedName, PLUGIN_ID, SEMVER } = require('./plugin-manifest.cjs');

const PLUGIN_LIMIT = 50;
const VERSION_LIMIT = 20;
const RESULT_LIMIT = 20;
const STATUSES = new Set(['draft', 'tested', 'test_failed', 'installed', 'rejected']);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

class PluginStoreError extends Error {}
const fail = (message) => { throw new PluginStoreError(message); };

function pluginId(value) {
  if (typeof value !== 'string' || value.length > 64 || !PLUGIN_ID.test(value)) fail('插件编号无效');
  return value;
}
function pluginVersion(value) {
  if (typeof value !== 'string' || !SEMVER.test(value)) fail('插件版本号无效');
  return value;
}
// A test result as stored: pass or fail per example and a clipped error, never the plugin's output.
function testResults(results) {
  if (!Array.isArray(results) || !results.length) fail('测试结果无效');
  return results.slice(0, RESULT_LIMIT).map((result) => ({
    tool: String(result?.tool || '').slice(0, 40),
    passed: result?.passed === true,
    error: result?.passed === true ? null : String(result?.error || '没有通过').replace(/\s+/g, ' ').slice(0, 200),
  }));
}

const validVersion = (entry) => entry && SEMVER.test(entry.version) && STATUSES.has(entry.status) && typeof entry.createdAt === 'string';

class PluginStore {
  constructor(root) {
    this.root = root;
    this.plugins = {};
    this.projects = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath(), 'utf8'));
      if (parsed.format !== 2) throw new Error('旧插件状态格式不支持，请备份后重新起草插件');
      this.projects = parsed.projects || {};
      for (const [id, plugin] of Object.entries(parsed?.plugins || {})) {
        if (!PLUGIN_ID.test(id) || !Array.isArray(plugin?.versions)) continue;
        const versions = plugin.versions.filter(validVersion);
        if (!versions.length) continue;
        this.plugins[id] = { versions };
      }
    } catch (error) { if (error.code !== 'ENOENT') this.loadError = new PluginStoreError('插件状态不可读取，原文件保留；请恢复记录并重新打开应用'); }
    this.persisted = structuredClone({ plugins: this.plugins, projects: this.projects });
  }

  statePath() { return path.join(this.root, 'state.json'); }
  dir(id, version) { return path.join(this.root, pluginId(id), pluginVersion(version)); }

  // A new version from the Agent: checked, written to its own folder and recorded as a draft. The same plugin may
  // only get a higher version. Contribution names are local to the package.
  saveDraft(manifestValue, files) {
    const manifest = parseManifest(manifestValue);
    const checked = checkFiles(files, manifest);
    const plugin = this.plugins[manifest.id];
    if (!plugin && Object.keys(this.plugins).length >= PLUGIN_LIMIT) fail(`本地插件已经有 ${PLUGIN_LIMIT} 个了，先删掉不用的`);
    const latest = plugin?.versions.map((entry) => entry.version).sort(compareVersions).at(-1);
    if (latest && compareVersions(manifest.version, latest) <= 0) fail(`${manifest.id} 已经有 ${latest}，新版本号要比它高`);
    if (plugin && plugin.versions.length >= VERSION_LIMIT) fail(`${manifest.id} 的版本已经有 ${VERSION_LIMIT} 个了，先删掉旧版本`);
    const dir = this.dir(manifest.id, manifest.version);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeAtomic(path.join(dir, 'manifest.json'), `${JSON.stringify(manifestValue, null, 2)}\n`);
    for (const [name, text] of Object.entries(checked)) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeAtomic(file, text);
    }
    const entry = { version: manifest.version, status: 'draft', createdAt: new Date().toISOString(), previous: latest || null, test: null, hashes: null };
    this.plugins[manifest.id] = { versions: [...(plugin?.versions || []), entry] };
    this.save();
    return this.describe(manifest.id, manifest.version);
  }

  // The manifest (with its zod checks) and code of one version, as stored. With the hashes of a test, a file that
  // no longer matches them is refused.
  load(id, version, { verify = false } = {}) {
    const entry = this.entry(id, version);
    const dir = this.dir(id, version);
    let manifestText, manifest, files;
    try {
      if (fs.lstatSync(path.dirname(dir)).isSymbolicLink()) fail('插件目录不能是符号链接');
      const dirInfo = fs.lstatSync(dir);
      if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) fail('插件版本目录无效');
      const read = name => {
        let current = dir;
        for (const part of name.split('/')) {
          current = path.join(current, part);
          if (fs.lstatSync(current).isSymbolicLink()) fail('插件文件不能是符号链接');
        }
        return fs.readFileSync(current, 'utf8');
      };
      manifestText = read('manifest.json');
      manifest = parseManifest(JSON.parse(manifestText));
      files = checkFiles(Object.fromEntries([manifest.entry, ...manifest.resources].map(name => [name, read(name)])), manifest);
    } catch (error) { fail(`${id} ${version} 的文件不见了或包无效：${error.message}`); }
    const hashes = { manifest: sha256(manifestText), files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sha256(text)])) };
    if (verify && JSON.stringify(entry.hashes) !== JSON.stringify(hashes)) fail(`${id} ${version} 的文件在测试之后被改过，不能安装或启用；请重新起草并测试`);
    return { manifest, files, code: files[manifest.entry], hashes };
  }

  // A draft's test result, bound to the exact files used by its sandbox run.
  recordTest(id, version, results, testedHashes) {
    const entry = this.entry(id, version);
    if (entry.status !== 'draft') fail(`${id} ${version} 已经测试过了；要改就起草一个新版本`);
    const stored = testResults(results);
    const { hashes } = this.load(id, version);
    if (!testedHashes || JSON.stringify(hashes) !== JSON.stringify(testedHashes)) {
      fail('插件文件在测试期间被改过，请重新起草并测试');
    }
    Object.assign(entry, { status: stored.every((result) => result.passed) ? 'tested' : 'test_failed',
      test: { passed: stored.filter((result) => result.passed).length, total: stored.length, results: stored, at: new Date().toISOString() }, hashes });
    this.save();
    return this.describe(id, version);
  }

  // Installation is global; an explicit project key also enables the package for that project.
  install(id, version, projectKey = null) {
    const entry = this.entry(id, version);
    if (entry.status === 'installed') fail(`${id} ${version} 已经安装了`);
    if (entry.status !== 'tested') fail(entry.status === 'test_failed' ? '这个版本没有通过测试，不能安装' : entry.status === 'rejected' ? '这个版本已经放弃了' : '这个版本还没有测试');
    this.load(id, version, { verify: true });
    entry.status = 'installed';
    entry.installedAt = new Date().toISOString();
    if (projectKey) this.selection(projectKey)[id] = version;
    this.save();
    return this.describe(id, version, projectKey);
  }

  // An installed version back on; the files must still be what was tested.
  enable(id, version, projectKey) {
    const entry = this.entry(id, version);
    if (entry.status !== 'installed') fail('只能启用已安装的版本');
    this.load(id, version, { verify: true });
    this.selection(projectKey)[id] = version;
    this.save();
    return this.describe(id, version, projectKey);
  }

  disable(id, projectKey) {
    const plugin = this.plugin(id);
    if (!this.enabledVersion(id, projectKey)) fail('这个插件没有启用');
    delete this.selection(projectKey)[id];
    this.save();
    return this.summary(id, projectKey);
  }

  // From the enabled version to the installed version before it.
  rollback(id, projectKey) {
    const plugin = this.plugin(id);
    const enabled = this.enabledVersion(id, projectKey);
    if (!enabled) fail('这个插件没有启用，没有可以回滚的版本');
    const earlier = plugin.versions.filter((entry) => entry.status === 'installed' && compareVersions(entry.version, enabled) < 0)
      .map((entry) => entry.version).sort(compareVersions).at(-1);
    if (!earlier) fail('没有更早的已安装版本可以回滚');
    return this.enable(id, earlier, projectKey);
  }

  // A version the user will not install. Its files stay until the plugin is deleted.
  reject(id, version) {
    const entry = this.entry(id, version);
    if (!['draft', 'tested', 'test_failed'].includes(entry.status)) fail(entry.status === 'installed' ? '已安装的版本不能放弃，可以停用或删除' : '这个版本已经放弃了');
    entry.status = 'rejected';
    this.save();
    return this.describe(id, version);
  }

  // The plugin and every version's files.
  remove(id) {
    this.plugin(id);
    delete this.plugins[id];
    for (const selected of Object.values(this.projects)) delete selected[id];
    this.save(); // Commit disabled/removed state before deleting files; a failed save leaves originals intact.
    try { fs.rmSync(path.join(this.root, pluginId(id)), { recursive: true, force: true }); }
    catch (error) { throw new PluginStoreError(require('./operation-error.cjs').operationError(error, '插件已移出列表，但本地文件清理未完成')); }
  }

  // The tools the Agent is given: each enabled plugin's, loaded and checked against the tested hashes. A plugin
  // whose files no longer match is left out rather than failing every turn.
  enabledTools(projectKey) { return this.contributions(projectKey, 'tool'); }
  enabledCommands(projectKey) { return this.contributions(projectKey, 'command'); }

  contributions(projectKey, kind) {
    const entries = [];
    for (const [id, plugin] of Object.entries(this.plugins)) {
      const version = this.enabledVersion(id, projectKey);
      if (!version) continue;
      let loaded;
      try { loaded = this.load(id, version, { verify: true }); } catch { continue; }
      const items = kind === 'tool' ? loaded.manifest.tools : loaded.manifest.contributes.commands;
      for (const item of items) entries.push({ pluginId: id, pluginName: loaded.manifest.name, version, [kind]: item,
        manifest: loaded.manifest, files: loaded.files, code: loaded.code });
    }
    return entries;
  }

  selection(projectKey) {
    if (typeof projectKey !== 'string' || !projectKey || ['__proto__', 'constructor', 'prototype'].includes(projectKey)) fail('插件项目范围无效');
    return this.projects[projectKey] ||= {};
  }
  enabledVersion(id, projectKey) {
    const version = projectKey && this.projects[projectKey]?.[id];
    return this.plugins[id]?.versions.some(entry => entry.version === version && entry.status === 'installed') ? version : null;
  }

  recordPreview(id, version, error) { this.entry(id, version).preview = { at: new Date().toISOString(), error: String(error).slice(0, 500) }; this.save(); }

  // Source is explicit package data only, never project/profile configuration.
  source(id, version) {
    version ||= [...this.plugin(id).versions].sort((a, b) => compareVersions(b.version, a.version))[0].version;
    const loaded = this.load(id, version);
    const manifest = JSON.parse(fs.readFileSync(path.join(this.dir(id, version), 'manifest.json'), 'utf8'));
    const previous = this.entry(id, version).previous;
    const before = previous ? { ...this.load(id, previous).files, 'manifest.json': JSON.stringify(JSON.parse(fs.readFileSync(path.join(this.dir(id, previous), 'manifest.json'), 'utf8')), null, 2) } : {};
    const after = { ...loaded.files, 'manifest.json': JSON.stringify(manifest, null, 2) };
    return { manifest, files: loaded.files, test: this.entry(id, version).test, preview: this.entry(id, version).preview || null,
      changes: [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(file => before[file] !== after[file]).map(file => ({ file, type: !Object.hasOwn(before, file) ? 'added' : !Object.hasOwn(after, file) ? 'removed' : 'modified', before: before[file] ?? null, after: after[file] ?? null })) };
  }

  // What the plugins view shows: metadata only, never code.
  list(projectKey = null) { if (this.loadError) throw this.loadError; return Object.keys(this.plugins).sort().map((id) => this.summary(id, projectKey)); }

  summary(id, projectKey = null) {
    const plugin = this.plugin(id);
    const versions = [...plugin.versions].sort((a, b) => compareVersions(b.version, a.version)).map((entry) => this.describe(id, entry.version, projectKey));
    const shown = versions.find((entry) => entry.version === this.enabledVersion(id, projectKey)) || versions[0];
    return { id, name: shown.name, description: shown.description, enabledVersion: this.enabledVersion(id, projectKey), versions };
  }

  describe(id, version, projectKey = null) {
    const entry = this.entry(id, version);
    let manifest = null;
    try { manifest = this.load(id, version).manifest; } catch {}
    return {
      id, version, status: entry.status, createdAt: entry.createdAt, installedAt: entry.installedAt || null, previous: entry.previous || null,
      enabled: this.enabledVersion(id, projectKey) === version, test: entry.test, missing: !manifest,
      name: manifest?.name || id, description: manifest?.description || '',
      tools: manifest ? manifest.tools.map((tool) => ({ name: exposedName(id, tool.name), title: tool.title, permissions: tool.permissions })) : [],
      dependencies: manifest?.dependencies || {},
      localTasks: manifest ? manifest.contributes.localTasks : [],
      nodes: manifest ? manifest.contributes.nodes.map(({parameters,...node}) => node) : [],
      agents: manifest ? manifest.contributes.agents.map(({ output, ...agent }) => agent) : [],
      drivers: manifest ? manifest.contributes.drivers.map(({ output, parameters, ...driver }) => driver) : [],
      views: manifest?.contributes.views || [],
      workspaces: manifest?.contributes.workspaces || [],
      commands: manifest ? manifest.contributes.commands.map((command) => ({ name: command.name, title: command.title, permissions: command.permissions })) : [],
    };
  }

  plugin(id) {
    const plugin = this.plugins[pluginId(id)];
    if (!plugin) fail('没有找到这个插件');
    return plugin;
  }

  entry(id, version) {
    const entry = this.plugin(id).versions.find((item) => item.version === pluginVersion(version));
    if (!entry) fail(`${id} 没有 ${version} 这个版本`);
    return entry;
  }

  save() {
    try {
      if (this.loadError) throw this.loadError;
      writeAtomic(this.statePath(), `${JSON.stringify({ format: 2, plugins: this.plugins, projects: this.projects }, null, 2)}\n`);
    } catch (error) { Object.assign(this, structuredClone(this.persisted)); throw error; }
    this.persisted = structuredClone({ plugins: this.plugins, projects: this.projects });
  }
}

module.exports = { PluginStore, PluginStoreError, PLUGIN_LIMIT, VERSION_LIMIT };
