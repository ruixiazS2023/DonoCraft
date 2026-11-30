export type AgentProviderId = 'custom' | 'openai' | 'aliyun' | 'deepseek' | 'zhipu' | 'kimi' | 'anthropic' | 'volcengine-ark' | 'minimax';
export const AGENT_PROVIDERS: Readonly<Record<AgentProviderId, {
  name: string;
  baseUrl: string;
  protocol: 'responses' | 'chat' | 'messages';
  models: readonly string[];
}>>;
