import type { ZodType } from 'zod';

export type GenerationParameterChanges = {
  prompt?: string;
  aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | 'adaptive';
  durationSeconds?: number;
  seed?: number | null;
};
export const generationParameterChangesSchema: ZodType<GenerationParameterChanges>;
export function parseGenerationParameterChanges(kind: 'image' | 'video' | 'audio', input: unknown): GenerationParameterChanges;
