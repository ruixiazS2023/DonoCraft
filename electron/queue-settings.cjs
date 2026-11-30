const { z } = require('zod');

const queueSettingsSchema = z.object({
  concurrency: z.number().int().min(1).max(3),
  outstandingBudget: z.number().finite().positive().max(1_000_000).nullable(),
  cumulativeBudget: z.number().finite().nonnegative().max(1_000_000).nullable().default(null),
  currency: z.enum(['CNY', 'USD']),
}).strict();
const defaults = Object.freeze({ concurrency: 2, outstandingBudget: null, cumulativeBudget: null, currency: 'CNY' });

function readQueueSettings(db, projectId) {
  const row = db.prepare('SELECT payload_json FROM generation_queue_settings WHERE project_id = ?').get(projectId);
  const { cumulativeBudgetStartedAt = null, ...input } = row ? JSON.parse(row.payload_json) : defaults;
  return { ...queueSettingsSchema.parse(input), cumulativeBudgetStartedAt: z.string().datetime().nullable().parse(cumulativeBudgetStartedAt) };
}

// Frozen quotes reserve queued work too. Unknown remote work keeps its reservation until terminal.
function reservations(db, projectId) {
  const rows = db.prepare(`SELECT input_json, result_json FROM generation_jobs
    WHERE project_id = ? AND (status IN ('queued', 'running', 'reconciling') OR provider_status = 'released_unknown')`).all(projectId);
  const amounts = new Map();
  let unknownCount = 0;
  for (const row of rows) {
    const quote = JSON.parse(row.input_json).costEstimate;
    const billing = JSON.parse(row.result_json || 'null')?.billing;
    if (quote?.mode === 'none') continue;
    if (quote?.mode !== 'estimated') { unknownCount++; continue; }
    const amount = billing?.currency === quote.currency && Number.isFinite(billing.amount)
      ? Math.max(quote.amount, billing.amount) : quote.amount;
    amounts.set(quote.currency, (amounts.get(quote.currency) || 0) + amount);
  }
  return { jobs: rows.length, unknownCount,
    amounts: [...amounts].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount })) };
}

function assertReservations(settings, reserved) {
  if (settings.outstandingBudget === null) return;
  if (reserved.unknownCount) throw new Error('待完成任务费用未知，无法预留项目预算；请配置计价或关闭待完成预算上限');
  if (reserved.amounts.some(item => item.currency !== settings.currency)) throw new Error('待完成任务币种与项目预算不一致，不能自动换算');
  const amount = reserved.amounts.find(item => item.currency === settings.currency)?.amount || 0;
  if (amount - settings.outstandingBudget > 1e-8) throw new Error('待完成任务费用预留超过项目预算上限，请等待任务结束或调整上限');
}

// Integer micro-units round quotes up and limits down; fractional quotes cannot sneak past a limit.
function quoteMicros(amount) {
  const units = Math.ceil(amount * 1_000_000);
  return Number.isFinite(amount) && amount >= 0 && Number.isSafeInteger(units) ? units : null;
}

function reserveBudgetEntry(db, projectId, jobId, attempt, quote, settings) {
  const amount = quote?.mode === 'none' ? 0 : quote?.mode === 'estimated' ? quoteMicros(quote.amount) : null;
  const mode = amount === null ? 'unknown' : quote.mode;
  db.prepare(`INSERT INTO generation_budget_entries(project_id, job_id, attempt, budget_window, state, quote_mode, currency, amount_micros)
    VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?) ON CONFLICT(project_id, job_id, attempt) DO UPDATE SET
      budget_window = excluded.budget_window, state = 'reserved', quote_mode = excluded.quote_mode,
      currency = excluded.currency, amount_micros = excluded.amount_micros, billing_unknown = 0
    WHERE generation_budget_entries.state = 'released'`)
    .run(projectId, jobId, attempt, settings.cumulativeBudgetStartedAt, mode,
      mode === 'none' ? settings.currency : quote?.currency || null, amount || 0);
}

function budgetBilling(db, projectId, jobId, attempt, billing) {
  if (billing === undefined) return;
  const row = db.prepare('SELECT currency, quote_mode FROM generation_budget_entries WHERE project_id = ? AND job_id = ? AND attempt = ?').get(projectId, jobId, attempt);
  if (!row) return;
  const units = quoteMicros(billing?.amount);
  if (units === null || !['CNY', 'USD'].includes(billing?.currency) || (row.currency && billing.currency !== row.currency)) {
    db.prepare('UPDATE generation_budget_entries SET billing_unknown = 1 WHERE project_id = ? AND job_id = ? AND attempt = ?').run(projectId, jobId, attempt);
  } else {
    db.prepare(`UPDATE generation_budget_entries SET amount_micros = max(amount_micros, ?), billing_unknown = 0,
      currency = coalesce(currency, ?), quote_mode = CASE WHEN quote_mode = 'unknown' OR ? > 0 THEN 'estimated' ELSE quote_mode END
      WHERE project_id = ? AND job_id = ? AND attempt = ?`)
      .run(units, billing.currency, units, projectId, jobId, attempt);
  }
}

function seedBudgetJobs(db, projectId, settings) {
  if (!settings.cumulativeBudgetStartedAt) return;
  const jobs = db.prepare(`SELECT * FROM generation_jobs WHERE project_id = ?
    AND (status IN ('queued', 'running', 'reconciling') OR provider_status = 'released_unknown')`).all(projectId);
  for (const job of jobs) {
    const attempt = job.status === 'queued' ? job.attempts + 1 : Math.max(1, job.attempts);
    reserveBudgetEntry(db, projectId, job.id, attempt, JSON.parse(job.input_json).costEstimate, settings);
    db.prepare(`UPDATE generation_budget_entries SET budget_window = coalesce(budget_window, ?),
      state = CASE WHEN ? = 'queued' THEN state ELSE 'charged' END WHERE project_id = ? AND job_id = ? AND attempt = ?`)
      .run(settings.cumulativeBudgetStartedAt, job.status, projectId, job.id, attempt);
    budgetBilling(db, projectId, job.id, attempt, JSON.parse(job.result_json || '{}')?.billing);
  }
}

function cumulativeState(db, projectId, settings) {
  const entries = settings.cumulativeBudgetStartedAt ? db.prepare(`SELECT * FROM generation_budget_entries
    WHERE project_id = ? AND budget_window = ? AND state <> 'released'`).all(projectId, settings.cumulativeBudgetStartedAt) : [];
  let charged = 0, reserved = 0, unknownCount = 0, mismatchedCount = 0;
  for (const entry of entries) {
    if (entry.quote_mode === 'unknown' || entry.billing_unknown) unknownCount++;
    if (entry.quote_mode !== 'none' && entry.currency && entry.currency !== settings.currency) { mismatchedCount++; continue; }
    if (entry.state === 'charged') charged += entry.amount_micros;
    else reserved += entry.amount_micros;
  }
  const total = charged + reserved;
  const valid = Number.isSafeInteger(total) && !unknownCount && !mismatchedCount;
  const limit = settings.cumulativeBudget === null ? null : Math.floor(settings.cumulativeBudget * 1_000_000);
  return { startedAt: settings.cumulativeBudgetStartedAt, currency: settings.currency, charged: charged / 1_000_000,
    reserved: reserved / 1_000_000, total: total / 1_000_000, unknownCount, mismatchedCount,
    remaining: limit === null || !valid ? null : Math.max(0, limit - total) / 1_000_000, exceeded: limit !== null && total > limit };
}

function assertCumulativeBudget(db, projectId, settings, quotes = []) {
  if (settings.cumulativeBudget === null) return;
  const state = cumulativeState(db, projectId, settings);
  let proposed = 0, quoteIssue = null;
  for (const quote of quotes) {
    if (quote?.mode === 'none') continue;
    const units = quote?.mode === 'estimated' ? quoteMicros(quote.amount) : null;
    if (units === null) quoteIssue = '本次任务费用未知，不能在累计预算内准备或提交；请先配置计价';
    else if (quote.currency !== settings.currency) quoteIssue = '任务币种与累计预算不一致，不能自动换算';
    else proposed += units;
  }
  const message = state.unknownCount ? '累计预算中存在未知费用，不能提交新任务；请先核对计价和费用'
    : state.mismatchedCount ? '任务币种与累计预算不一致，不能自动换算'
    : quoteIssue || (!Number.isSafeInteger(proposed) || !Number.isFinite(state.total) || state.exceeded
      || Math.round(state.total * 1_000_000) + proposed > Math.floor(settings.cumulativeBudget * 1_000_000)
      ? '累计生成预算不足，已计账费用和待提交预留超过上限' : null);
  if (message) { const error = new Error(message); error.code = 'cumulative_budget'; throw error; }
}

module.exports = { queueSettingsSchema, readQueueSettings, reservations, assertReservations,
  reserveBudgetEntry, budgetBilling, seedBudgetJobs, cumulativeState, assertCumulativeBudget };
