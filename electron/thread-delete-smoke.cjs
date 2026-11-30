const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-thread-delete-'));
  const screenshots = path.resolve('test-results/thread-delete');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root }, timeout: 20000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const nav = page.getByRole('navigation', { name: '对话', exact: true });
  const openNav = () => page.getByRole('button', { name: '打开对话列表', exact: true }).click();
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await app.evaluate((_electron, current) => globalThis.agentSmokeSeedProduction(current), project);
    const send = async text => {
      const sent = await bridge('sendAgentMessage', project.sessionId, { text, mode: 'auto' });
      await expect.poll(async () => (await bridge('listAgentRuns', project.sessionId)).find(run => run.id === sent.run.id)?.status).toBe('completed');
      return sent;
    };
    const first = await send('记住：第一条对话保持冷色');
    const second = await send('记住：第二条对话保持暖色');
    const shots = await bridge('listShots', project.sessionId);
    await openNav();
    await nav.getByRole('button', { name: /第二条对话保持暖色/ }).filter({ has: page.locator('strong') }).click();
    await page.getByRole('textbox', { name: '消息', exact: true }).fill('应一并移除的草稿');
    await openNav();
    await nav.getByRole('button', { name: '对话操作：记住：第二条对话保持暖色', exact: true }).click();
    await page.getByRole('menuitem', { name: '删除对话', exact: true }).click();
    await nav.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await bridge('listAgentThreads', project.sessionId)).length, 2);
    await nav.getByRole('button', { name: '对话操作：记住：第二条对话保持暖色', exact: true }).click();
    await page.getByRole('menuitem', { name: '删除对话', exact: true }).click();
    await nav.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(nav.getByRole('button', { name: '对话操作：记住：第二条对话保持暖色', exact: true })).toHaveCount(0);
    await expect(page.locator('.agent-conversation-heading')).toContainText('第一条对话保持冷色');
    assert.deepEqual((await bridge('listAgentThreads', project.sessionId)).map(thread => thread.id), [first.threadId]);
    assert.deepEqual(await bridge('listShots', project.sessionId), shots);
    assert.equal(await page.evaluate(id => JSON.stringify(localStorage).includes(id), second.threadId), false);
    await page.screenshot({ path: path.join(screenshots, 'history-desktop.png') });
    await nav.getByRole('button', { name: '对话操作：记住：第一条对话保持冷色', exact: true }).click();
    await page.getByRole('menuitem', { name: '删除对话', exact: true }).click();
    await nav.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(nav).toContainText('还没有对话');
    await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveValue('');
    await page.reload();
    assert.deepEqual(await bridge('listAgentThreads', project.sessionId), []);
    assert.deepEqual(errors, []);
    console.log('Thread deletion passed: cancellation, current thread fallback, draft cleanup, final thread deletion, project shots retained and reload. No paid calls.');
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
