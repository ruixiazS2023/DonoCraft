const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-plugin-workbench-'));
  const screenshots = path.resolve('test-results/plugin-p0');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const lastTurn = () => page.locator('.agent-exchange').last().locator('.agent-turn:not(.is-user)');
  const send = async text => {
    await page.getByRole('textbox', { name: '消息', exact: true }).fill(text);
    await page.getByRole('button', { name: /^(发送|排队发送)$/ }).click();
    await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveValue('');
  };
  const settings = async () => {
    await page.getByRole('button', { name: '插件', exact: true }).click();
    const installed = page.getByRole('region', { name: '已安装的插件' });
    await installed.locator('.plugin-entry > summary').first().click();
    return installed;
  };
  const closeSettings = () => page.getByRole('button', { name: '关闭插件面板', exact: true }).click();
  let stage = 'initialize';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload();
    stage = 'Donut drafts and installs a format-2 tool package';
    await send('做一个检查对白长度的插件');
    const draft = lastTurn().getByRole('region', { name: '插件草稿' });
    await expect(draft).toContainText('在示例项目上 1/1 通过');
    assert.equal((await bridge('listPlugins', project.sessionId))[0].enabledVersion, null);
    await draft.getByRole('button', { name: '安装并启用' }).click();
    await expect(draft.getByRole('status')).toHaveText('已安装并启用');
    await send('检查对白长度');
    await expect(lastTurn()).toContainText('句超过 10 字');
    const runs = await bridge('listAgentRuns', project.sessionId);
    assert.ok(runs.some(run => run.events.some(event => event.type === 'tool_completed' && event.payload.plugin?.id === 'local.dialogue-check')));
    stage = 'project-scoped settings, disable, upgrade and rollback';
    let installed = await settings();
    assert.equal((await bridge('listPlugins',project.sessionId)).find(p=>p.id==='local.dialogue-check').enabledVersion,'0.1.0');
    await installed.getByRole('button', { name: '停用', exact: true }).click();
    await expect(installed).toContainText('未启用');
    await closeSettings();
    await send('检查对白长度');
    await expect(lastTurn()).toContainText('现在没有可用的对白长度检查插件');
    await send('做一个检查对白长度的插件 0.2.0');
    await lastTurn().getByRole('button', { name: '安装并启用', exact: true }).click();
    installed = await settings();
    assert.equal((await bridge('listPlugins',project.sessionId)).find(p=>p.id==='local.dialogue-check').enabledVersion,'0.2.0');
    await bridge('rollbackPlugin',project.sessionId,'local.dialogue-check');
    assert.equal((await bridge('listPlugins',project.sessionId)).find(p=>p.id==='local.dialogue-check').enabledVersion,'0.1.0');
    await page.screenshot({ path: path.join(screenshots, 'project-plugins.png') });
    await closeSettings();
    stage = 'Donut drafts a canvas command and real workbench applies/undoes it';
    await send('做一个整理画布的插件');
    await lastTurn().getByRole('button', { name: '安装并启用', exact: true }).click();
    await expect(lastTurn().getByRole('region', { name: '插件草稿' }).getByRole('status')).toHaveText('已安装并启用');
    const before = await bridge('getWorkflow', project.sessionId);
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '扩展命令', exact: true }).click();
    await page.locator('.canvas-plugin-library').getByRole('button', { name: /整理画布/ }).click();
    await expect(page.locator('.canvas-plugin-proposal')).toBeVisible();
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), before);
    await page.locator('.canvas-plugin-proposal').getByRole('button', { name: '应用修改', exact: true }).click();
    await expect.poll(async () => JSON.stringify(await bridge('getWorkflow', project.sessionId))).not.toBe(JSON.stringify(before));
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '撤销扩展修改', exact: true }).click();
    await expect.poll(async () => await bridge('getWorkflow', project.sessionId)).toEqual(before);
    stage = 'new project has the packages but no activation; reopening preserves selection';
    const other = await bridge('createProject');
    await expect.poll(async () => (await bridge('listPlugins', other.sessionId)).every(plugin => !plugin.enabledVersion)).toBe(true);
    await assert.rejects(bridge('listPluginCommands', project.sessionId), /会话已失效/);
    installed = await settings();
    await expect(installed.locator('.agent-plugin-state').filter({ hasText: '未启用' })).toHaveCount(2);
    await closeSettings();
    await bridge('openRecentProject', project.id);
    const reopened = await bridge('getActiveProject');
    assert.notEqual(reopened.sessionId, project.sessionId);
    assert.equal((await bridge('listPluginCommands', reopened.sessionId)).length, 1);
    assert.equal((await bridge('listPlugins', reopened.sessionId)).find(plugin => plugin.id === 'local.dialogue-check').enabledVersion, '0.1.0');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, scope: 'P0 Donut draft/install/tool, project settings, upgrade/rollback, workbench command preview/apply/undo and project isolation', screenshots, paidCalls: 0 }));
  } catch (error) {
    console.error('Plugin workbench failed at:', stage);
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
