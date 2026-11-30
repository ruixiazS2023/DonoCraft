const { parseWorkbench } = require('../shared/official-workbench.cjs');
function workbenchPlugin(manifest) {
  const value = parseWorkbench(manifest);
  return { name: 'donocraft.workbench', apply(ctx) { ctx.provide('workbench', value); } };
}
module.exports = { workbenchPlugin };
