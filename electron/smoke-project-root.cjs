const fs = require('node:fs');
const path = require('node:path');

function assertIsolatedProject(projectPath, root = process.env.DONOCRAFT_SMOKE_ROOT) {
  if (!root) throw new Error('Expected isolated smoke project: missing fixture root');
  const fixtureRoot = fs.realpathSync.native(root);
  const projectRoot = fs.realpathSync.native(projectPath);
  const relative = path.relative(fixtureRoot, projectRoot);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Expected isolated smoke project: ${JSON.stringify({ fixtureRoot, projectRoot, relative })}`);
  }
}

module.exports = { assertIsolatedProject };
