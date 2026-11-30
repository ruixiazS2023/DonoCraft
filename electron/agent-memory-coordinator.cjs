// AgentMemoryCoordinator: long-term memory written from a turn. User preferences go to the application's
// UserMemoryStore, project facts to the project (memory-store.cjs). Events carry ids only, never the text.
const { learnFact, undoMemory, memoryText } = require('./memory-store.cjs');

class AgentMemoryCoordinator {
  // userMemory: the application's UserMemoryStore; without it no preference is written or read.
  constructor(project, { runs, userMemory = null }) {
    this.project = project;
    this.runs = runs;
    this.userMemory = userMemory;
  }

  // A write that fails is skipped and never fails the action around it. Something already remembered is not
  // written again and is reported as already known.
  write(db, runId, items, via) {
    const remembered = [];
    for (const item of items) {
      try {
        const written = item.scope === 'user'
          ? this.userMemory?.learn({ text: item.text, via, projectId: this.project.id, runId, replacesId: item.replacesId })
          : learnFact(db, this.project.id, { text: item.text, runId, via, replacesId: item.replacesId });
        if (!written) continue;
        remembered.push({ scope: item.scope, id: written.id, text: memoryText(item.text), via, ...(written.existing ? { existing: true } : {}) });
        if (!written.existing) this.runs.event(db, runId, 'memory_written', { scope: item.scope, memoryId: written.id, via, replaced: Boolean(item.replacesId) });
      } catch { /* Skipped; nothing is claimed as remembered. */ }
    }
    return remembered;
  }

  // Undo from "记下了…": the item goes and whatever it replaced comes back.
  undo(scope, id) {
    let runId;
    if (scope === 'user') {
      if (!this.userMemory) throw new Error('用户偏好不可用');
      runId = this.userMemory.undo(id).source.runId;
    } else if (scope === 'project') runId = undoMemory(this.project, id).sourceId;
    else throw new Error('记忆范围无效');
    this.runs.withDb((db) => {
      if (runId && this.runs.exists(db, runId)) this.runs.event(db, runId, 'memory_undone', { scope, memoryId: id });
    });
  }
}

module.exports = { AgentMemoryCoordinator };
