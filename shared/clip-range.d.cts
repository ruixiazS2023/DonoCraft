export type ClipTrim = { shotId: string; startSeconds: number; endSeconds: number };
export function clipRange(duration: number, requestedDuration?: number | null, trim?: Pick<ClipTrim, 'startSeconds' | 'endSeconds'> | null): { startSeconds: number; endSeconds: number; playbackDuration: number };
