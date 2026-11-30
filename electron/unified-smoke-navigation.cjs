// Tests use existing conversation commands instead of the retired search action list.
async function workspaceCommand(page, name) {
  if (name === '任务中心') { await page.getByRole('button').and(page.getByTitle('任务中心', { exact: true })).click(); return; }
  const ids = { '打开生成设置': 'config', '审核镜头': 'review', '导出清单': 'export', '新建镜头': 'new-shot', '分镜板': 'storyboard' };
  if (!ids[name]) throw new Error(`未知验收命令：${name}`);
  await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const draft = await input.inputValue();
  await input.fill(`/${ids[name]} ${draft}`);
  await page.locator(`#agent-command-${ids[name]}`).click();
}

// Tests enter production through the same single workspace controls as users.
async function openProduction(page, kind = 'canvas') {
  const rail = page.getByRole('navigation', { name: '创作快捷入口', exact: true });
  await rail.getByRole('button', { name: kind === 'shot' ? '分镜板' : '制作画布', exact: true }).click();
  if (kind === 'shot') {
    const shots = await page.evaluate(async () => {
      const b = window.donocraftDesktop, p = await b.getActiveProject();
      return p ? b.listShots(p.sessionId) : [];
    });
    if (shots.length) {
      await workspaceCommand(page, '打开生成设置');
    }
  }
}
async function selectCanvasOption(page, label, value) {
  const select = page.getByRole('combobox', { name: label, exact: true });
  const inMenu = !await select.isVisible();
  if (inMenu) await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
  await select.selectOption(value);
  if (inMenu) await page.keyboard.press('Escape');
}
async function openNodeVersions(node) {
  const card = node.locator('.production-node');
  await card.focus();
  await card.press('Enter');
}
module.exports = { openProduction, workspaceCommand, selectCanvasOption, openNodeVersions };
