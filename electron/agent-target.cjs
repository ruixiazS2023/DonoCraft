const { z } = require('zod');
const { readWorkspace } = require('./workspace-store.cjs');
const { listShots } = require('./project-store.cjs');

const targetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('shot'), id: z.uuid(), jobId: z.uuid().optional() }).strict(),
  z.object({ type: z.literal('script'), start: z.number().int().nonnegative(), end: z.number().int().positive(), quote: z.string().min(1).max(12000) }).strict(),
]);
function validateTarget(project, input, jobs = []) {
  if (input == null) return null;
  const target = targetSchema.parse(input);
  if (target.type === 'shot') {
    if (!listShots(project).some(shot => shot.id === target.id)) throw new Error('操作范围中的镜头已不存在');
    if (target.jobId) {
      const job = jobs.find(job => job.id === target.jobId);
      if (!job || job.shotId !== target.id || job.status !== 'succeeded' || !['image', 'video'].includes(job.kind)) throw new Error('操作范围中的版本不存在、尚未完成或不属于这个镜头');
    }
  } else if (target.end <= target.start || readWorkspace(project).script.slice(target.start, target.end) !== target.quote) throw new Error('选中的剧本已变化，请重新选择');
  return target;
}
function assertShotTarget(target, shotId) {
  if (target?.type === 'script') throw new Error('本轮范围是剧本选区，请取消局部编辑后再操作镜头');
  if (target?.type === 'shot' && target.id !== shotId) throw new Error('该镜头不在本轮操作范围内，请取消局部编辑后再修改');
}
module.exports = { validateTarget, assertShotTarget };

// A group-relative ordinal does not identify a shot unless that group is explicitly bound.
const scopedOrdinal = /(?:段|组|场景|场|部分|片段|成片|方案|序列|章节)(?:里|中|内)?(?:的)?\s*(?:第\s*[\d一二两三四五六七八九十]+\s*个?\s*(?:镜头|镜)|首个?镜头?|最后(?:一)?个?镜头?)/;
function shotScopeResolution(project, turn) {
  const messages = [turn.message, ...(turn.steering || []).map(item => item.text)];
  if (!messages.some(text => scopedOrdinal.test(String(text || '')))) return null;
  const shots = listShots(project);
  // An explicit operation selection is authorization; the open/active shot is deliberately not used.
  if (turn.target?.type === 'shot' && shots.some(shot => shot.id === turn.target.id)) return { status: 'resolved', target: turn.target };
  const clarification = messages.length > 1 ? String(messages.at(-1) || '') : '';
  const matches = !scopedOrdinal.test(clarification) ? shots.filter(shot => clarification.includes(shot.id)
    || new RegExp(`(?<![a-z\\d])${shot.shotNumber}(?!\\d)`, 'i').test(clarification)
    || (shot.title.length >= 2 && clarification.includes(shot.title))) : [];
  if (matches.length === 1) return { status: 'resolved', target: { type: 'shot', id: matches[0].id } };
  // ponytail: unbound groups stay read-only for this turn; named scene/cut membership can resolve groups later.
  return { status: 'needs_clarification', reason: '片段或分组没有唯一绑定，不能把局部序号当成当前镜头或全局镜号。请先核对镜头列表，再请用户用标题、编号或操作选区确认目标。',
    candidates: shots.map(shot => ({ id: shot.id, number: shot.shotNumber, title: shot.title })) };
}
module.exports.shotScopeResolution = shotScopeResolution;
