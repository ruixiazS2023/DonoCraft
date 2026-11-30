const { z } = require('zod');

const generationParameterChangesSchema = z.object({
  prompt: z.string().trim().min(1, '请输入生成内容').max(4000, '生成内容最多 4000 字')
    .refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), '生成内容包含无效字符').optional(),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'], { error: '请选择有效画幅' }).optional(),
  durationSeconds: z.number({ error: '请输入有效时长' }).int('时长须为整数').min(2, '时长至少 2 秒').max(30, '时长最多 30 秒').optional(),
  seed: z.number({ error: '请输入有效种子' }).int('种子须为整数').min(0, '种子不能为负数').max(2147483647, '种子最多为 2147483647').nullable().optional(),
}).strict().refine(value => Object.keys(value).length > 0 && Object.values(value).every(item => item !== undefined), '请指定有效的生成参数');

function parseGenerationParameterChanges(kind, input) {
  const result = generationParameterChangesSchema.safeParse(input);
  if (!result.success) throw new Error(result.error.issues[0].message);
  if (kind === 'audio' && Object.keys(result.data).some(key => key !== 'prompt')) throw new Error('配音确认卡只能调整台词文本');
  if (kind === 'image' && 'durationSeconds' in result.data) throw new Error('图片确认卡不能调整视频时长');
  if (kind === 'image' && result.data.aspectRatio && !['16:9', '9:16', '1:1'].includes(result.data.aspectRatio)) throw new Error('图片确认卡请选择有效画幅');
  return result.data;
}

module.exports = { generationParameterChangesSchema, parseGenerationParameterChanges };
