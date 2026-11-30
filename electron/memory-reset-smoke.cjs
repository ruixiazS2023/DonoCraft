const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UserMemoryStore } = require('./user-memory.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-memory-reset-'));
  const screenshots = path.resolve('test-results/memory-reset');
  await fs.mkdir(screenshots, { recursive: true });
  new UserMemoryStore(path.join(root, 'profile', 'user-memory.json')).learn({ text: '我习惯竖屏', via: 'remember' });
  const app = await _electron.launch({ args: [path.join(__dirname, 'global-settings-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root }, timeout: 20000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await modal.getByRole('tab', { name: '个人偏好', exact: true }).click();
  };
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await page.goto('donocraft://app/projects');
    await open();
    await expect(modal).not.toContainText('我习惯竖屏');
    await expect(modal.getByRole('button', { name: '清除 Dono 记忆', exact: true })).toBeVisible();
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    const project = await bridge('createProject');
    await expect(page).toHaveURL('donocraft://app/agent');
    const sent = await bridge('sendAgentMessage', project.sessionId, { text: '记住：本项目夜景保持冷色', mode: 'auto' });
    await expect.poll(async () => (await bridge('listAgentRuns', project.sessionId)).find(run => run.id === sent.run.id)?.status).toBe('completed');
    await expect(page.getByRole('navigation', { name: '创作快捷入口', exact: true }).getByRole('button', { name: '项目记忆', exact: true })).toHaveCount(0);
    assert.equal((await bridge('listMemories', project.sessionId)).length, 1);
    assert.ok((await bridge('getConversation', project.sessionId, sent.threadId)).messages.length);
    await open();
    await expect(modal).not.toContainText('本项目夜景保持冷色');
    await modal.getByRole('button', { name: '清除 Dono 记忆', exact: true }).click();
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await bridge('listUserMemories')).length, 1);
    assert.equal((await bridge('listMemories', project.sessionId)).length, 1);
    await modal.getByRole('button', { name: '清除 Dono 记忆', exact: true }).click();
    await app.evaluate(() => globalThis.holdSettingsDelete());
    await modal.getByRole('button', { name: '确认清除', exact: true }).click();
    await expect(modal.getByRole('button', { name: '关闭设置', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(modal).toBeVisible();
    await app.evaluate(() => globalThis.releaseSettingsDelete());
    await expect(modal).toContainText('Dono 记忆已清除');
    assert.deepEqual(await bridge('listUserMemories'), []);
    assert.deepEqual(await bridge('listMemories', project.sessionId), []);
    assert.deepEqual(await bridge('getConversation', project.sessionId, sent.threadId), { summary: null, messages: [] });
    assert.ok((await bridge('listAgentRuns', project.sessionId)).some(run => run.id === sent.run.id), 'historical transcript survives');
    await page.screenshot({ path: path.join(screenshots, 'settings-desktop.png') });
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
    const history = page.getByRole('button', { name: /^记住：本项目夜景保持冷色/ });
    await expect(history).toBeVisible();
    await history.click();
    await expect(page.locator('.agent-exchange').first()).toContainText('本项目夜景保持冷色');
    await page.reload();
    assert.deepEqual(await bridge('listMemories', project.sessionId), []);
    assert.deepEqual(await bridge('listUserMemories'), []);
    assert.deepEqual(errors, []);
    console.log('Memory reset passed: hidden memory navigation and lists, confirmation, cancellation, busy modal, project/global reset, history retained and reload. No paid calls.');
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
