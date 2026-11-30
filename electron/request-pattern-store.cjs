const { writeAtomic } = require('./atomic-file.cjs');
// RequestPatternStore: how often the user asks for the same kind of thing, across projects. The Agent notes a short
// general category ("检查对白长度"), never the user's words or project content; a need that keeps coming back is
// the evidence for turning it into a plugin. Stored as a small JSON file in userData, written atomically and
// readable by the user only.
const fs = require('node:fs');
const path = require('node:path');

const CATEGORY_LIMIT = 200;
const REPEATED = 3;

// A category is a short name, compared without case or inner spacing differences.
function categoryName(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (text.length < 2 || text.length > 16 || /[\x00-\x1f\x7f<>{}]/.test(text)) throw new Error('需求类别要是 2—16 字的简短名称');
  return text.toLowerCase();
}

const valid = (entry) => entry && Number.isInteger(entry.count) && entry.count > 0 && typeof entry.firstAt === 'string' && typeof entry.lastAt === 'string';

class RequestPatternStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.categories = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed?.categories || typeof parsed.categories !== 'object' || Array.isArray(parsed.categories) || Object.values(parsed.categories).some(entry => !valid(entry))) throw Error('请求记录格式无效');
      for (const [name, entry] of Object.entries(parsed?.categories || {})) if (valid(entry)) this.categories[name] = entry;
    } catch (error) { if (error.code !== 'ENOENT') this.loadError = Object.assign(new Error('本地记录不可读取，原文件已保留；请恢复原文件或检查权限后重新打开应用'), { code: error.code || 'INVALID_LOCAL_RECORD' }); }
    this.persisted = structuredClone(this.categories);
  }

  // Counts one more request of this kind and returns how many there have been.
  note(category) {
    const name = categoryName(category);
    const now = new Date().toISOString();
    const entry = this.categories[name] || { count: 0, firstAt: now, lastAt: now };
    this.categories[name] = { ...entry, count: entry.count + 1, lastAt: now };
    this.prune();
    this.save();
    return { category: name, count: this.categories[name].count, repeated: this.categories[name].count >= REPEATED };
  }

  // Most asked first.
  list() {
    if (this.loadError) throw this.loadError;
    return Object.entries(this.categories).map(([category, entry]) => ({ category, ...entry, repeated: entry.count >= REPEATED }))
      .sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt));
  }

  clear() {
    this.categories = {};
    this.save();
  }

  // The least recently asked categories beyond the limit are dropped.
  prune() {
    const names = Object.keys(this.categories);
    if (names.length <= CATEGORY_LIMIT) return;
    names.sort((a, b) => this.categories[a].lastAt.localeCompare(this.categories[b].lastAt))
      .slice(0, names.length - CATEGORY_LIMIT).forEach((name) => { delete this.categories[name]; });
  }

  save() {
    try { if (this.loadError) throw this.loadError; writeAtomic(this.filePath, `${JSON.stringify({ categories: this.categories }, null, 2)}\n`); }
    catch (error) { if (this.persisted) this.categories = structuredClone(this.persisted); throw error; }
    this.persisted = structuredClone(this.categories);
  }
}

module.exports = { RequestPatternStore, CATEGORY_LIMIT, REPEATED, categoryName };
