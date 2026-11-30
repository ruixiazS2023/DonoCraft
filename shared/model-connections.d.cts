export const modelConnections: Record<string, {
  name: string;
  baseUrl: string;
  capabilities: readonly ('agent' | 'image' | 'video' | 'audio')[];
}>;
