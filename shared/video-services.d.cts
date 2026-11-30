export const videoServices: Record<string, { name: string; defaultBaseUrl: string; models: readonly string[]; suggestions: readonly string[] }>;
export const videoFrameCapabilities: (providerId: string | undefined, model: string) => { firstFrame: boolean; lastFrame: boolean };
export function runtimeVideoProviderId(id: string): string;
export function videoResolutions(providerId: string, model: string): string[];
export function videoDurations(providerId: string, model: string, resolution: string): number[];
export function validateCloudVideoInput(providerId: string, input: { durationSeconds: number; seed?: number | null; audioReference?: unknown; assetRefs?: unknown[]; mediaInputs?: unknown[]; pendingImageRoles?: string[]; aspectRatio: string }, model: string, resolution: string): void;

export function normalizeWanBaseUrl(value: string): string;

export type VideoCapabilities = { model: string; resolutions: string[]; durations: number[]; firstFrame: boolean; lastFrame: boolean; videoInput: boolean; audioReference: boolean; maxVideos: number; maxAudios: number; maxImages: number; referenceDurationLimit: number; singleLastFrame: boolean; aspectRatios: string[]; audioToggle: boolean; negativePrompt: number; multiShot: boolean; taskTypes: string[]; preservesVideoDuration: boolean; frameRatio: string };
export function videoCapabilities(providerId: string | undefined, model: string, resolution?: string): VideoCapabilities;
export function validateArkVideoInput(input: unknown, model: string, resolution: string): void;
