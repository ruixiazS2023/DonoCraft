const fs = require('node:fs/promises'), path = require('node:path');
const { dialog, shell } = require('electron');
const media = require('./media-library.cjs');
const runTool = media.runTool, copyFile = fs.copyFile, open = fs.open;
let active, pending, holds = new Set(), exportNumber = 0, lastOutput;
const gate = async phase => {
  if (!holds.delete(phase)) return;
  const signal = active?.controller?.signal;
  await new Promise((resolve, reject) => {
    const abort = () => { pending = null; reject(signal.reason); };
    const finish = () => { signal?.removeEventListener('abort', abort); pending = null; resolve(); };
    pending = { phase, release: finish };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
};
// Pause real local stages long enough to verify the polled UI; media execution is unchanged.
media.runTool = async (tool, args, options) => {
  if (tool === 'ffmpeg' && active?.controller) {
    const file = path.basename(args.at(-1));
    if (file.startsWith('segment-')) await gate('encoding');
    else if (file === 'movie.mp4') await gate('assembling');
  }
  return runTool(tool, args, options);
};
fs.copyFile = async (...args) => {
  if (active?.controller && path.basename(args[1]).startsWith('source-')) await gate('staging');
  return copyFile(...args);
};
fs.open = async (...args) => {
  if (active?.state.phase === 'publishing' && args[0] === lastOutput && args[1] === 'wx') await gate('publishing');
  return open(...args);
};
const { VideoExporter } = require('./video-exporter.cjs');
const exportVideo = VideoExporter.prototype.export;
VideoExporter.prototype.export = async function (...args) {
  require('./smoke-project-root.cjs').assertIsolatedProject(this.project.rootPath);
  active = this;
  try { return await exportVideo.apply(this, args); } finally { active = null; }
};
globalThis.reviewDeliverySmoke = {
  hold(phases) { holds = new Set(phases); },
  phase() { return pending?.phase || null; },
  release() { pending?.release(); },
  revealed: [],
};
require('./workspace-smoke-bootstrap.cjs');
const choose = dialog.showSaveDialog;
dialog.showSaveDialog = async (window, options) => {
  if (options.title !== '合成导出成片') return choose(window, options);
  await gate('choosing');
  const result = await choose(window, options);
  if (result.canceled) return result;
  if (process.env.DONOCRAFT_REUSE_EXPORT !== '1') lastOutput = path.join(await fs.realpath(process.env.DONOCRAFT_SMOKE_ROOT), 'delivery', `movie-${++exportNumber}.mp4`);
  return { ...result, filePath: lastOutput };
};
shell.showItemInFolder = file => globalThis.reviewDeliverySmoke.revealed.push(file);
