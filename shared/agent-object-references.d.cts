import { z } from 'zod';
export type AgentObjectReference = { projectId: string } & ({ kind: 'node' | 'shot' | 'media'; id: string } | { kind: 'asset'; id: string; versionId: string });
export const objectReferenceSchema: z.ZodType<AgentObjectReference>;
export const objectReferencesSchema: z.ZodType<AgentObjectReference[]>;
export const MAX_OBJECT_REFERENCES: number;
export function objectReferenceKey(ref: AgentObjectReference): string;
