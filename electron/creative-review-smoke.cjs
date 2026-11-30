const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');

async function main() {
  const out = path.resolve(process.argv[2] || 'test-results/creative-density');
  if (!out.startsWith(path.resolve('test-results') + path.sep)) throw new Error('使用 test-results 内的隔离副本');
  const projectPath = path.join(out, 'desktop/project');
  if (fs.existsSync(projectPath)) throw new Error('桌面验收副本已存在，拒绝覆盖');
  fs.cpSync(path.join(out, 'project'), projectPath, { recursive: true });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-creative-smoke-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'creative-review-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_ELK_SMOKE_ROOT: root, DONOCRAFT_ELK_SMOKE_PROJECT: projectPath } });
  const page = await app.firstWindow(), errors = [];
  page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await call('openProject');
    await call('saveProviderSettings', { agent: { providerId: 'openai', model: 'creative-review-fixture', baseUrl: 'https://api.openai.com/v1', apiKey: 'local-fixture-only' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    const before = { graph: await call('getWorkflow', project.sessionId), workspace: await call('readWorkspace', project.sessionId), runs: await call('listAgentRuns', project.sessionId) };
    await page.goto('donocraft://app/agent');
    await page.getByLabel('权限模式', { exact: true }).selectOption('plan');
    await page.getByLabel('消息', { exact: true }).fill('走近桌面、抽出展开报告、翻页后抬头的信息量不足、搜索太久、转场突兀，只给建议，不改项目，不准备生成。');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const latest = async () => (await call('listAgentRuns', project.sessionId)).find(item => item.kind === 'turn' && !before.runs.some(old => old.id === item.id));
    await expect.poll(async () => (await latest())?.status).toBe('completed');
    const run = await latest();
    assert.equal(run.output.activity.filter(item => item.tool === 'media_review').length, 2);
    assert.equal(run.output.pending.length, 0);
    const newRuns = (await call('listAgentRuns', project.sessionId)).filter(item => !before.runs.some(old => old.id === item.id));
    assert.deepEqual(newRuns.map(item => item.kind), ['turn'], '没有新增生成确认卡');
    assert.equal(run.output.modelUsage.requests, 2, '画面观察与主轮用量均计入');
    assert.deepEqual(await call('getWorkflow', project.sessionId), before.graph);
    assert.deepEqual(await call('readWorkspace', project.sessionId), before.workspace);
    await expect(page.getByText(run.output.reply, { exact: true })).toBeVisible();
    const evidence = await app.evaluate(() => globalThis.creativeReviewEvidence);
    assert.deepEqual(evidence.titles, ['走近桌面', '抽出展开报告', '翻页后抬头']);
    await page.screenshot({ path: path.join(out, 'desktop-default.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 812));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(out, 'desktop-1024.png') });
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out, 'desktop-result.json'), JSON.stringify({ evidence, checks: ['ordinary feedback samples existing media', 'plan stays readonly', 'both model calls counted', 'reply visible', 'desktop 1024 has no overflow'], errors }, null, 2));
    console.log('创作复核原生桌面验收通过；使用已有媒体和模型夹具，没有云端请求。');
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
