// AgentProgressPublisher: the live progress of running turns, kept in memory only and pushed to the window. A
// restart interrupts the turn, so there is nothing to resume. Stage and tool changes are pushed at once; streamed
// text in between is throttled.
const REPLY_LIMIT = 4000;
const PROGRESS_THROTTLE_MS = 250;

class AgentProgressPublisher {
  // onProgress(runId, snapshot | null, terminalStatus): null once the turn ended. A failing listener never fails the turn.
  constructor(onProgress = () => {}) {
    this.onProgress = onProgress;
    this.entries = new Map();
  }

  // The latest snapshot of a running turn, or null.
  snapshot(id) {
    return this.entries.get(id)?.snapshot() ?? null;
  }

  // Starts following one turn: thinking, which tool is running, the reply as it streams, and the activity so far.
  // activity() returns the turn's activity lines as they are now.
  track(id, activity) {
    const entry = { model: null, startedAt: new Date().toISOString(), stage: 'thinking', tool: null, reply: '', retry: null, timer: null };
    entry.snapshot = () => ({ stage: entry.stage, tool: entry.tool, reply: entry.reply, model: entry.model, startedAt: entry.startedAt,
      retry: entry.retry,
      activity: activity().map((item) => ({ ...item })) });
    this.entries.set(id, entry);
    const flush = () => {
      entry.timer = null;
      if (this.entries.get(id) === entry) this.notify(id, entry.snapshot());
    };
    const push = () => { clearTimeout(entry.timer); flush(); };
    flush();
    return {
      model: (model) => { entry.model = model; push(); },
      // Text streamed before a tool call was the model thinking aloud; the reply starts after the last tool.
      tool: (name) => { Object.assign(entry, { stage: 'tool', tool: name, reply: '', retry: null }); push(); },
      done: () => { Object.assign(entry, { stage: 'thinking', tool: null }); push(); },
      // A retried model call starts over; what the broken attempt streamed is not the reply.
      restart: (retry = null) => { Object.assign(entry, { stage: retry ? 'retrying' : 'thinking', tool: null, reply: '', retry }); push(); },
      handle: (event) => {
        if (event.type === 'responding' && entry.stage === 'retrying') {
          Object.assign(entry, { stage: 'thinking', retry: null }); push();
        }
        if (event.type !== 'output' || typeof event.delta !== 'string') return;
        entry.retry = null;
        entry.reply = (entry.reply + event.delta).slice(0, REPLY_LIMIT);
        if (entry.stage !== 'replying') { entry.stage = 'replying'; push(); } else entry.timer ||= setTimeout(flush, PROGRESS_THROTTLE_MS);
      },
      end: (status = null) => {
        if (this.entries.get(id) !== entry) return;
        clearTimeout(entry.timer);
        this.entries.delete(id);
        this.notify(id, null, status);
      },
    };
  }

  notify(id, progress, status = null) {
    try { this.onProgress(id, progress, status); } catch { /* A closed window must not fail the turn. */ }
  }
}

module.exports = { AgentProgressPublisher };
