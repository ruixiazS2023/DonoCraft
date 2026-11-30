const conversation = require('./agent-conversation.cjs');
const { SUMMARY_INSTRUCTIONS } = require('./prompts/index.cjs');

class AgentSession {
  constructor(project, { modelFactory, summaryTimeoutMs = 30000 }) {
    this.project = project;
    this.modelFactory = modelFactory;
    this.summaryTimeoutMs = summaryTimeoutMs;
    this.foldController = null;
  }
  // Do not swallow storage failures: the next turn must not continue with missing history.
  say(threadId, runId, role, text) {
    return conversation.recordMessage(this.project, { threadId, runId, role, text });
  }
  // Compaction is owned by the active turn, hence Stop also stops summarization.
  // A failed optional fold may use complete original history if it still fits.
  async prepare(threadId, { adapter, signal, excludeRunIds = [], onUsage = () => {}, onEvent = () => {} } = {}) {
    let owned = null;
    try {
      for (let batch = 0; batch < 32; batch++) {
        signal?.throwIfAborted();
        const history = conversation.recentConversation(this.project, threadId, { excludeRunIds });
        const fits = conversation.estimateTokens(conversation.conversationBlock(history)) <= conversation.HISTORY_TOKEN_BUDGET;
        const pending = conversation.pendingFold(this.project, threadId, { excludeRunIds });
        if (!pending) {
          if (!fits) throw new conversation.ConversationCapacityError();
          return history;
        }
        const controller = new AbortController();
        this.foldController = controller;
        const combined = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
        let timer, abort;
        try {
          const model = adapter || (owned ||= this.modelFactory());
          if (typeof model.summarize !== 'function') throw new Error('摘要能力不可用');
          onEvent('compaction_started', { messages: pending.messages.length, splitTurn: pending.splitTurn });
          combined.throwIfAborted();
          const timeout = new Promise((_, reject) => {
            abort = () => reject(new conversation.ConversationCapacityError('对话压缩已取消，原始历史保留'));
            combined.addEventListener('abort', abort, { once: true });
            timer = setTimeout(() => controller.abort(), this.summaryTimeoutMs);
          });
          const text = await Promise.race([model.summarize({ instructions: SUMMARY_INSTRUCTIONS, input: conversation.foldPrompt(pending), signal: combined, onUsage }), timeout]);
          combined.throwIfAborted();
          if (!conversation.saveFold(this.project, pending, text)) throw new Error('历史已变化');
          onEvent('compaction_completed', { messages: pending.messages.length, throughId: pending.throughId, splitTurn: pending.splitTurn });
        } catch {
          signal?.throwIfAborted();
          onEvent('compaction_failed', { retainedOriginals: true, blocked: !fits });
          if (controller.signal.aborted || !fits) throw new conversation.ConversationCapacityError();
          return history;
        } finally {
          clearTimeout(timer);
          if (abort) combined.removeEventListener('abort', abort);
          if (this.foldController === controller) this.foldController = null;
        }
      }
      throw new conversation.ConversationCapacityError('历史较长，本轮压缩已达批次上限；已完成摘要和原文均保留，请再次发送继续');
    } finally { await owned?.close?.().catch(() => {}); }
  }
  recent(threadId) {
    const { summary, messages } = conversation.recentConversation(this.project, threadId);
    return { summary, messages: messages.map(({ id, role, text, createdAt }) => ({ id, role, text, createdAt })) };
  }
  clear(threadId) {
    this.stop();
    conversation.clearConversation(this.project, threadId);
  }
  stop() { this.foldController?.abort(); }
}
module.exports = { AgentSession };
