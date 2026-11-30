const { z } = require('zod');
const semver = require('semver');

const platforms = ['mac-arm64', 'mac-x64', 'windows-x64'];
const artifact = z.object({
  platform: z.enum(platforms), format: z.enum(['dmg', 'zip', 'exe']),
  url: z.string().url().refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search;
  }, '下载链接必须是没有凭据或临时参数的 HTTPS 地址'),
  fileName: z.string().regex(/^DonoCraft[-\w. ]+\.(dmg|zip|exe)$/),
  sizeBytes: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict().superRefine((value, context) => {
  if (!value.fileName.endsWith(`.${value.format}`) || !new URL(value.url).pathname.endsWith(`.${value.format}`)) context.addIssue({ code: 'custom', message: '下载格式与文件名不符' });
  if (value.platform === 'windows-x64' ? value.format === 'dmg' : value.format === 'exe') context.addIssue({ code: 'custom', message: '平台与格式不符' });
});
const manifest = z.object({ schemaVersion: z.literal(1),
  version: z.string().max(100).refine(value => semver.valid(value) === value, '版本必须是规范语义版本').nullable(),
  publishedAt: z.iso.datetime().nullable(), notes: z.array(z.string().min(1).max(600)).max(20), artifacts: z.array(artifact).max(8),
}).strict().superRefine((value, context) => {
  const released = value.version !== null;
  if (released !== (value.publishedAt !== null) || released !== (value.artifacts.length > 0)) context.addIssue({ code: 'custom', message: '发布版本、日期和安装包必须一起提供' });
  if (!released && value.notes.length) context.addIssue({ code: 'custom', message: '未发布版本不能有发布记录' });
  const keys = value.artifacts.map(item => `${item.platform}:${item.format}`);
  if (new Set(keys).size !== keys.length) context.addIssue({ code: 'custom', message: '同一平台和格式不能重复' });
});

module.exports = { parseReleaseManifest: input => manifest.parse(input), platforms };
