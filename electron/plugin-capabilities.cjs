const { z } = require('zod');
const empty = z.object({}).strict();
const resourceInput = z.object({ path: z.string().min(1).max(120) }).strict();
// Only these host-owned operations exist in P0. The caller supplies session/lifetime validation.
function callCapability(entry, method, args, snapshot, canvas) {
  const contribution = entry.tool || entry.command;
  if (method === 'package.read') {
    const { path } = resourceInput.parse(args);
    if (!entry.manifest.resources.includes(path)) throw new Error('未声明这个包资源');
    return entry.files[path];
  }
  empty.parse(args);
  if (!['project.read', 'canvas.read'].includes(method) || !contribution.permissions.includes(method)) throw new Error('插件没有这项宿主能力');
  return method === 'project.read' ? snapshot : canvas;
}
module.exports = { callCapability };
