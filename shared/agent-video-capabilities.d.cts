export type AgentVideoCapability = { status: 'supported' | 'unknown'; model: string; provider?: 'aliyun' | 'zhipu'; mode?: 'native' | 'frames'; maxBytes?: number };
export function agentVideoCapability(channel?: { providerId?: string; baseUrl?: string; model?: string; protocol?: string }): AgentVideoCapability;
export function assertAgentVideoCapability(capability?: AgentVideoCapability): void;
export const VIDEO_MODEL_REQUIRED: string;
