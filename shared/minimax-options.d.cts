export const baseUrl: string;
export const videoModels: string[];
export const audioModels: string[];
export function isH3(model: string): boolean;
export function videoResolutions(model: string): string[];
export function videoDurations(model: string, resolution: string): number[];
export function validateVideoInput(input: { durationSeconds: number; seed?: number | null; assetRefs?: unknown[]; mediaInputs?: unknown[]; audioReference?: unknown; aspectRatio: string }, model: string, resolution: string): void;
