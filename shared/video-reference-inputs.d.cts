export function videoReferencesFor<T>(input?: { videoReference?: T | null; additionalVideoReferences?: T[] } | null): T[];
export function audioReferencesFor<T>(input?: { audioReference?: T | null; additionalAudioReferences?: T[] } | null): T[];
export function assertUniqueReferences(input: unknown): void;
