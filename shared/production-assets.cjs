const { z } = require('zod');

const assetViews = { front: '正面', side: '侧面', back: '背面', expression: '表情', outfit: '服装', scene: '场景全景', detail: '细节' };
const assetTargetSchema = z.object({ entityId: z.string().regex(/^[\w:-]{1,128}$/), view: z.enum(Object.keys(assetViews)) });
const assetSnapshotSchema = assetTargetSchema.extend({ type: z.enum(['character', 'scene', 'prop']),
  name: z.string().min(1).max(80), description: z.string().max(1000) });

module.exports = { assetViews, assetTargetSchema, assetSnapshotSchema };
