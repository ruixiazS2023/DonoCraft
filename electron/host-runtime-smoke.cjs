const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-host-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'host-runtime-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  let closed = false;
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    await page.addInitScript(() => {
      const seen = new WeakSet();
      document.addEventListener('load', event => {
        const element = event.target;
        if (!(element instanceof HTMLIFrameElement) || seen.has(element)) return;
        seen.add(element);
        queueMicrotask(() => element.dispatchEvent(new Event('load')));
      }, true);
    });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => window.donocraftDesktop);
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    const original = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...original, script: '林夏：连线验收。' }, original);
    await page.reload();
    assert.equal(await app.evaluate(() => global.hostCompositionSmoke.instances), 1);
    const send = async text => {
      await page.getByLabel('消息', { exact: true }).fill(text);
      await page.getByRole('button', { name: /^(发送|排队发送)$/ }).click();
    };
    await send('做一个检查对白长度的插件');
    await expect(page.getByRole('region', { name: '插件草稿' }).last()).toContainText('在示例项目上 1/1 通过');
    await page.getByRole('button', { name: '安装并启用', exact: true }).last().click();
    await send('检查对白长度');
    await expect(page.locator('.agent-exchange').last()).toContainText('句超过 10 字');
    await send('做一个角色关系面板和编剧布局');
    await expect(page.locator('.agent-exchange').last()).toContainText('已读取模板、修复语法错误');
    assert.ok((await app.evaluate(() => global.hostCompositionSmoke.sources)).includes('template:screenwriter'));
    await bridge('installStudioPlugin', project.sessionId);
    await page.reload();
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await page.getByRole('button', { name: '打开工作内容', exact: true }).click();
    const catalog = await bridge('pluginCatalog', project.sessionId);
    await page.getByLabel('选择工作区', { exact: true }).selectOption(catalog.workspaces.find(item => item.title === '编剧工作室').id);
    await expect(page.locator('#structured-script-body')).toBeVisible();
    const frame = page.locator('.plugin-workspace-secondary').frameLocator('iframe');
    await expect(frame.locator('#cast')).toContainText('林夏');
    const isolation = await frame.locator('#cast').evaluate(() => ({ node: typeof require, desktop: typeof window.donocraftDesktop }));
    assert.deepEqual(isolation, { node: 'undefined', desktop: 'undefined' });
    await page.locator('.plugin-workspace-secondary iframe').evaluate(element => element.dispatchEvent(new Event('load')));
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    await page.locator('#structured-script-body').fill('周明：重新载入后的对白。');
    await expect(frame.locator('#cast')).toContainText('周明');
    const other = await bridge('createProject');
    assert.notEqual(other.sessionId, project.sessionId);
    await assert.rejects(bridge('pluginCatalog', project.sessionId), /会话已失效/);
    assert.equal(await app.evaluate(() => global.hostCompositionSmoke.instances), 2);
    const reopened = await bridge('openRecentProject', project.id);
    assert.equal(reopened.rootPath, project.rootPath);
    assert.notEqual(reopened.sessionId, project.sessionId);
    await assert.rejects(bridge('pluginCatalog', project.sessionId), /会话已失效/);
    await assert.rejects(bridge('pluginCatalog', other.sessionId), /会话已失效/);
    await send('检查对白长度');
    await expect(page.locator('.agent-exchange').last()).toContainText('句超过 10 字');
    assert.equal(await app.evaluate(() => global.hostCompositionSmoke.instances), 2);
    const hooks = await app.evaluate(() => global.hostCompositionSmoke.hooks);
    for (const point of ['context','beforeTool','afterTool','turnEnd']) assert.ok(hooks.some(event=>event.point===point),point);
    const ended = hooks.filter(event=>event.point==='turnEnd');assert.ok(ended.every(event=>event.projectId===project.id&&event.status==='completed'));
    assert.equal(new Set(ended.map(event=>event.runId)).size,ended.length);
    const firstRun=ended[0].runId,sequence=hooks.filter(event=>event.runId===firstRun).map(event=>event.point);
    assert.ok(sequence.indexOf('context')<sequence.indexOf('beforeTool'));assert.ok(sequence.indexOf('beforeTool')<sequence.indexOf('afterTool'));assert.equal(sequence.at(-1),'turnEnd');
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.addEventListener('donocraft:flush-draft', event => event.preventDefault(), {once:true}));
    await app.evaluate(({app}) => app.quit());
    assert.equal((await bridge('getActiveProject')).sessionId, reopened.sessionId);
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    const finalScript = '林夏：退出前最后一笔。';
    await page.locator('#structured-script-body').fill(finalScript);
    await app.close(); closed = true;
    assert.ok(require('./workspace-store.cjs').readWorkspace(reopened).script.includes(finalScript));
    console.log(JSON.stringify({ passed: true, realDonoComposition: true, sandboxTool: true, studioSource: true, studioView: true, projectIsolation: true, paidCalls: 0 }));
  } finally { if (!closed) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
