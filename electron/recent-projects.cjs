const { writeAtomic } = require('./atomic-file.cjs');
const fs = require("node:fs");
const path = require("node:path");

class RecentProjects {
  constructor(filePath) {
    this.filePath = filePath;
    this.items = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (!Array.isArray(parsed)) throw Error('最近项目记录格式无效');
      if (Array.isArray(parsed)) this.items = parsed.filter((item) => item && typeof item.id === "string" && typeof item.rootPath === "string" && typeof item.name === "string").slice(0, 12);
    } catch (error) { if (error.code !== 'ENOENT') this.loadError = Object.assign(new Error('本地记录不可读取，原文件已保留；请恢复原文件或检查权限后重新打开应用'), { code: error.code || 'INVALID_LOCAL_RECORD' }); }
    this.persisted = structuredClone(this.items);
  }

  list() { if (this.loadError) throw this.loadError; return this.items.map((item) => ({ ...item })); }
  latest() { return this.items[0] || null; }
  remember(project) {
    const item = { id: project.id, name: project.name, projectType: project.projectType, rootPath: project.rootPath, lastOpenedAt: new Date().toISOString() };
    this.items = [item, ...this.items.filter((entry) => entry.id !== item.id && entry.rootPath !== item.rootPath)].slice(0, 12);
    this.save();
  }
  forget(id) { this.items = this.items.filter((item) => item.id !== id); this.save(); }
  find(id) { return this.items.find((item) => item.id === id) || null; }
  save() {
    try { if (this.loadError) throw this.loadError; writeAtomic(this.filePath, `${JSON.stringify(this.items, null, 2)}\n`); }
    catch (error) { if (this.persisted) this.items = structuredClone(this.persisted); throw error; }
    this.persisted = structuredClone(this.items);
  }
}

module.exports = { RecentProjects };
