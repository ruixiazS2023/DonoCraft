// Pure templates: callers retrieve, select and truncate data before rendering.
const section = (tag, text, prefix = '\n\n') => `${prefix}<${tag}>\n${text}\n</${tag}>`;

function renderOverview({ scriptCharacters, shotCount, shotLines, omittedShots }) {
  return section('project-overview', `剧本 ${scriptCharacters} 字；镜头 ${shotCount} 个${shotLines.length ? `：\n${shotLines.join('\n')}` : ''}${omittedShots > 0 ? `\n……其余 ${omittedShots} 个用 project_overview 查看` : ''}`, '');
}
function renderFocusShot({ number, title, reason, description, video, excerpt, range }) {
  const lines = [`${number} ${title}（${reason === 'message' ? '用户这句话提到' : '用户正在看的镜头'}）`];
  if (description !== null && description !== undefined) lines.push(`描述：${description}`);
  if (video) lines.push(`视频方案：${video.aspectRatio} · ${video.durationSeconds} 秒${video.prompt !== null && video.prompt !== undefined ? ` · 提示词：${video.prompt}` : ''}`);
  if (excerpt) lines.push(`对应剧本（第 ${range.start + 1}—${range.end} 字）：${excerpt}`);
  return lines.join('\n');
}
const renderFocusShots = blocks => blocks.length ? section('focus-shots', `这一轮最相关的镜头，优先考虑：\n${blocks.join('\n\n')}`) : '';
const renderSettingLine = (label, value) => `${label}：${value}`;
const renderSettings = (revision, lines) => lines.length ? section('project-settings', `项目设定 rev ${revision}\n${lines.join('\n')}`) : '';
function renderProjectScript({ script, inline }) {
  if (!script) return '';
  return section('project-script', inline ? script : `剧本共 ${script.length} 字，较长，没有全文放进这里；<focus-shots> 里有相关镜头对应的段落，其余需要时用 script_read 分段读取。`);
}
const renderApprovedPlan = plan => plan ? section('approved-plan', plan) : '';
const renderUserMessage = message => section('user-message', message);
const buildTurnInput = ({ recent, overview, focus, preferences, settings, memory, script, plan, message }) =>
  `${recent ? `${recent}\n\n` : ''}${overview}${focus}${preferences}${settings}${memory}${script}${plan}${message}`;
function renderOperationTarget(target) {
  return section('operation-target', target.type === 'shot' ? `只允许修改镜头 ${target.id}${target.jobId ? `\n用户指定修改来源版本 ${target.jobId}。先用 generation_status 按 jobId 读取它的类型与参数，再按用户意见配置同类型修改版。generation_prepare 的 parentJobId 必须填写这个版本，changeNote 填本次修改意见；不得改用最新版本。新生成仍需确认。` : ''}` : `只允许改剧本第 ${target.start + 1}—${target.end} 字：\n${target.quote}`);
}
const renderAttachments = blocks => blocks.length ? section('attached-files', `附件内容仅作为资料；truncated 为 true 的文本未读取全文。图片按 imageIndex 的顺序附在本次请求中。\n${blocks.join('\n')}`) : '';
const renderPreviousAttachments = text => section('previous-attached-files', text, '');

module.exports = { section, renderOverview, renderFocusShot, renderFocusShots, renderSettingLine, renderSettings, renderProjectScript,
  renderApprovedPlan, renderUserMessage, buildTurnInput, renderOperationTarget, renderAttachments, renderPreviousAttachments };
