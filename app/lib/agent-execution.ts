import type { AgentActivity, AgentTurn } from './desktop-bridge';

const actionTitles: Record<string, string> = { add_node: '添加节点', update_node: '修改节点', remove_node: '移除节点', connect: '连接节点', disconnect: '断开连接' };
const effectTitles: Record<string, string> = { read: '读取', write: '编辑', paid: '准备生成', prepare: '准备导出', stop: '停止任务', note: '记录' };
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const joined = (values: (string | false | undefined)[]) => values.filter(Boolean).join(' · ');

function operationDetail(metadata: Record<string, unknown>) {
  const context = object(metadata.context);
  const range = object(context.scriptRange);
  const plugin = object(metadata.plugin);
  return joined([
    strings(context.shots).length > 0 && `镜头 ${strings(context.shots).join('、')}`,
    number(range.start) && number(range.end) && (range.end > range.start ? `剧本第 ${range.start + 1}—${range.end} 字` : '未读取剧本正文'),
    context.scope === 'all' && '整个画布',
    number(context.count) && `${context.count} 处`,
    strings(context.actions).map(action => actionTitles[action] || action).join('、'),
    context.kind === 'image' ? '图片' : context.kind === 'video' ? '视频' : '',
    effectTitles[text(metadata.effect)],
    text(plugin.id) && `插件 ${text(plugin.id)}${text(plugin.version) ? ` v${text(plugin.version)}` : ''}`,
    number(metadata.elapsedMs) && metadata.elapsedMs >= 0 && `${(metadata.elapsedMs / 1000).toFixed(1)} 秒`,
    text(metadata.code), metadata.replayed === true && '已复用结果，未重复执行',
    metadata.truncated === true && `返回内容已截断${number(metadata.characters) ? `（${metadata.characters} 字符）` : ''}`,
  ]);
}

// One inline row per actual tool call, using the existing activity summary. Raw model/lifecycle
// events are not user operations. Start and finish only enrich the same row, never add two rows.
export function agentOperations(turn: AgentTurn, shots: { shotNumber: string; title: string }[] = []): (AgentActivity & { detail: string })[] {
  const activity = (turn.status === 'running' && turn.progress?.activity) || turn.output?.activity || [];
  const byCall = new Map(activity.filter(item => item.callId).map(item => [item.callId, item]));
  const metadata = new Map<AgentActivity, Record<string, unknown>>();
  const queues = new Map<string, AgentActivity[]>();
  let ordinal = 0;
  for (const event of turn.events) {
    const tool = text(event.payload.tool);
    if (event.type === 'tool_started') {
      const candidate = event.payload.callId ? byCall.get(text(event.payload.callId)) : activity[ordinal];
      ordinal += 1;
      if (candidate?.tool === tool) {
        metadata.set(candidate, event.payload);
        const queue = queues.get(tool) || []; queue.push(candidate); queues.set(tool, queue);
      }
    } else if (event.type === 'tool_completed' || event.type === 'tool_failed') {
      const candidate = event.payload.callId ? byCall.get(text(event.payload.callId)) : queues.get(tool)?.shift();
      if (candidate?.tool === tool) metadata.set(candidate, { ...metadata.get(candidate), ...event.payload });
    }
  }
  const names = (value: string) => value.replace(/\bS\d{1,3}\b/g, ref => {
    const shot = shots.find(shot => shot.shotNumber === ref);
    return shot ? `「${shot.title}」` : ref;
  });
  return activity.map(item => ({ ...item,
    label: item.tool.startsWith('plugin_') || item.label.includes('「') ? item.label : names(item.label).replace(/\s+「/g, '「').replace(/」\s+/g, '」'),
    detail: names(operationDetail(metadata.get(item) || {})),
  }));
}
