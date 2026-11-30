const { writeAtomic } = require('./atomic-file.cjs');
// UserMemoryStore: the user's own preferences, kept at application level so every project's planning can
// follow them. Written automatically when the user says to remember one or the planner picks one up; the user
// only undoes or deletes. A correction supersedes the old item under the same key, so undo can bring it back.
// Stored as a small JSON file in userData, written atomically and readable by the user only.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { memoryText } = require('./memory-store.cjs');

const ACTIVE_LIMIT = 100;
const HISTORY_LIMIT = 100;
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

const valid = (item) => item && typeof item.id === 'string' && typeof item.key === 'string' && typeof item.text === 'string'
  && ['active', 'superseded'].includes(item.status) && ['remember', 'learned'].includes(item.via);

function preferenceId(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new Error('记忆编号无效');
  return value;
}

class UserMemoryStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.items = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!Array.isArray(parsed?.items) || parsed.items.some(item => !valid(item))) throw Error('本地记忆格式无效');
      if (Array.isArray(parsed?.items)) this.items = parsed.items.filter(valid);
    } catch (error) { if (error.code !== 'ENOENT') this.loadError = Object.assign(new Error('本地记录不可读取，原文件已保留；请恢复原文件或检查权限后重新打开应用'), { code: error.code || 'INVALID_LOCAL_RECORD' }); }
    this.persisted = structuredClone(this.items);
  }

  // Newest first, active and the versions they replaced, for the memory view.
  list() { if (this.loadError) throw this.loadError; return this.items.map((item) => ({ ...item })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
  active() { return this.list().filter((item) => item.status === 'active'); }

  // via: 'remember' or 'learned'. replacesId: an active preference this one corrects. Returns null when the
  // same preference is already remembered.
  learn({ text, via, projectId = null, runId = null, replacesId = null }) {
    const content = memoryText(text);
    const same = this.items.find((item) => item.status === 'active' && item.text === content);
    if (same) return { ...same, existing: true };
    const now = new Date().toISOString();
    const replaced = replacesId ? this.items.find((item) => item.id === replacesId && item.status === 'active') : null;
    if (replaced) Object.assign(replaced, { status: 'superseded', updatedAt: now });
    const item = { id: randomUUID(), key: replaced?.key || `preference:${randomUUID()}`, text: content, status: 'active', via,
      source: { projectId, runId }, supersedesId: replaced?.id || null, createdAt: now, updatedAt: now };
    this.items.push(item);
    this.prune();
    this.save();
    return { ...item, existing: false };
  }

  // Removes the preference; the one it replaced becomes active again.
  undo(id) {
    const target = preferenceId(id);
    const item = this.items.find((entry) => entry.id === target && entry.status === 'active');
    if (!item) throw new Error('这条记忆已删除或已被替换');
    this.items = this.items.filter((entry) => entry !== item);
    const previous = item.supersedesId && this.items.find((entry) => entry.id === item.supersedesId && entry.status === 'superseded');
    if (previous) Object.assign(previous, { status: 'active', updatedAt: new Date().toISOString() });
    this.save();
    return { ...item };
  }

  // Forgets the preference together with the versions it replaced.
  delete(id) {
    const target = preferenceId(id);
    const item = this.items.find((entry) => entry.id === target);
    if (!item) throw new Error('这条记忆已删除');
    this.items = this.items.filter((entry) => entry.key !== item.key);
    this.save();
  }

  clear() {
    const previous = this.items;
    this.items = [];
    try { this.save(); } catch (error) { this.items = previous; throw error; }
  }

  // The oldest active preferences and history beyond the limits are dropped.
  prune() {
    const byAge = (a, b) => a.updatedAt.localeCompare(b.updatedAt);
    const active = this.items.filter((item) => item.status === 'active').sort(byAge);
    const history = this.items.filter((item) => item.status === 'superseded').sort(byAge);
    const drop = new Set([...active.slice(0, Math.max(0, active.length - ACTIVE_LIMIT)), ...history.slice(0, Math.max(0, history.length - HISTORY_LIMIT))]);
    const keys = new Set([...drop].filter((item) => item.status === 'active').map((item) => item.key));
    this.items = this.items.filter((item) => !drop.has(item) && !keys.has(item.key));
  }

  save() {
    try { if (this.loadError) throw this.loadError; writeAtomic(this.filePath, `${JSON.stringify({ items: this.items }, null, 2)}\n`); }
    catch (error) { if (this.persisted) this.items = structuredClone(this.persisted); throw error; }
    this.persisted = structuredClone(this.items);
  }
}

module.exports = { UserMemoryStore, ACTIVE_LIMIT };
