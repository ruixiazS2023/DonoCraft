import { z } from 'zod';

export const agentLayoutKey = 'donocraft:agent-layout';
export const defaultAgentLayout = { sidebar: 216, conversationRatio: .85 / 2.05 };
const layoutSchema = z.object({
  sidebar: z.number().int().min(0).max(360),
  conversationRatio: z.number().min(0).max(1),
});
export type AgentLayout = z.infer<typeof layoutSchema>;

export function parseAgentLayout(raw: string): AgentLayout {
  if (raw.length > 1024) throw new Error('分栏设置过大');
  return layoutSchema.parse(JSON.parse(raw));
}

export function agentLayoutBounds(width: number, preferences: AgentLayout) {
  // 12px inset, 52px resource rail and two 8px gaps, plus the right inset.
  const available = Math.max(0, width - 92);
  const splitVisible = available >= 680;
  const sidebar = preferences.sidebar;
  const conversationMin = 0;
  const conversationMax = available;
  const conversation = splitVisible
    ? Math.round(Math.min(conversationMax, Math.max(conversationMin, available * preferences.conversationRatio)))
    : available;
  return { splitVisible, sidebar, available, conversation, conversationMin, conversationMax };
}
