export const customProtocols: Record<'agent' | 'image' | 'video' | 'audio', { id: string; name: string }[]>;
export function normalizeProtocol(kind: string, providerId: string, value?: string): string | undefined;
export function assertCustomVideoEndpoint(baseUrl: string): void;
