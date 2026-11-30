export type AudioPlacement = { shotId: string; videoArtifactId: string; audioArtifactId: string; startSeconds: number; offsetSeconds: number };
export function audioPlacement(duration: number, range: { startSeconds: number; playbackDuration: number }, originalOffset: number, placement?: Pick<AudioPlacement, 'startSeconds' | 'offsetSeconds'>): { offsetSeconds: number; issue: string };
