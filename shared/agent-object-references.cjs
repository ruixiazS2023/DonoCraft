const { z } = require('zod');
const identity = { projectId: z.uuid() };
const objectReferenceSchema = z.discriminatedUnion('kind', [
  z.object({ ...identity, kind: z.literal('node'), id: z.string().regex(/^[\w:-]{1,128}$/) }).strict(),
  z.object({ ...identity, kind: z.literal('shot'), id: z.uuid() }).strict(),
  z.object({ ...identity, kind: z.literal('asset'), id: z.uuid(), versionId: z.uuid() }).strict(),
  z.object({ ...identity, kind: z.literal('media'), id: z.uuid() }).strict(),
]);
const MAX_OBJECT_REFERENCES = 12;
const objectReferencesSchema = z.array(objectReferenceSchema).max(MAX_OBJECT_REFERENCES);
const objectReferenceKey = ref => `${ref.kind}/${ref.id}${ref.kind === 'asset' ? `/${ref.versionId}` : ''}`;
module.exports = { objectReferenceSchema, objectReferencesSchema, objectReferenceKey, MAX_OBJECT_REFERENCES };
