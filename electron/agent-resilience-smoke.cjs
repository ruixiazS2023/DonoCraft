const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-resilience-'));
  const screenshots = path.resolve('test-results/agent-resilience');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const lastTurn = () => page.locator('.agent-exchange').last().locator('.agent-turn:not(.is-user)');
  const send = async text => {
    await page.getByLabel('消息', { exact: true }).fill(text);
    await page.getByRole('button', { name: '发送', exact: true }).click();
  };
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'resilience-test', apiKey: 'test-only' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    await page.goto('donocraft://app/agent');
    await page.getByLabel('权限模式', { exact: true }).selectOption('auto');
    const latestRun = async () => (await bridge('listAgentRuns', project.sessionId)).find(run => run.kind === 'turn');

    await send('异常验收：断流恢复');
    await expect(lastTurn().locator('.agent-running').getByRole('status')).toHaveText('模型回复中断，正在重试（1/2）');
    await expect(lastTurn().locator('.agent-turn-companion')).toHaveCount(0);
    await expect(lastTurn()).not.toContainText('损坏的半句回复');
    await page.screenshot({ path: path.join(screenshots, 'retrying.png') });
    await expect.poll(() => app.evaluate(() => Boolean(globalThis.agentSmokeRecovery))).toBe(true);
    await app.evaluate(() => globalThis.agentSmokeRecovery.release());
    await expect(lastTurn()).toContainText('连接已恢复，项目没有改动。');
    assert.equal((await latestRun()).status, 'completed');

    await send('异常验收：停止重试');
    await expect(lastTurn().locator('.agent-running').getByRole('status')).toHaveText('模型回复中断，正在重试（1/2）');
    await page.getByRole('button', { name: '停止这一轮', exact: true }).click();
    await expect(lastTurn()).toContainText('这一轮已停止');
    assert.equal((await latestRun()).status, 'stopped');

    for (const [fault, message, retries] of [
      ['权限拒绝', '语言模型拒绝了请求，请在模型配置里检查密钥和权限', 0],
      ['额度不足', '语言模型请求太频繁或额度不足，请稍后再试', 0],
      ['服务失败', '语言模型服务暂时出错（HTTP 503），请稍后再试', 2],
    ]) {
      await send(`异常验收：${fault}`);
      await expect(lastTurn().getByRole('alert')).toHaveText(message);
      const run = await latestRun();
      assert.equal(run.status, 'failed');
      assert.equal(run.events.filter(event => event.type === 'model_retried').length, retries);
      assert.ok(!JSON.stringify(run).includes('secret-key'));
    }
    await send('异常验收：参数错误');
    await expect(lastTurn()).toContainText('输入参数被拒绝，项目没有改动');
    assert.equal((await latestRun()).status, 'completed');
    assert.equal((await bridge('listShots', project.sessionId)).length, 0);

    await send('异常验收：写入后断流');
    await expect(lastTurn().getByRole('alert')).toContainText('已做的修改保留，可以撤销');
    const written = await latestRun();
    assert.equal(written.events.filter(event => event.type === 'model_retried').length, 0);
    assert.equal((await bridge('readWorkspace', project.sessionId)).script, '故障测试草稿');
    await page.screenshot({ path: path.join(screenshots, 'failed-with-undo.png') });
    const failedTurn = page.locator('.agent-exchange').filter({ has: page.locator('.agent-turn.is-user').filter({ hasText: '异常验收：写入后断流' }) });
    await send('异常验收：后续改稿');
    await expect(lastTurn()).toContainText('已修改测试草稿。');
    await failedTurn.getByRole('button', { name: '撤销这一轮的修改', exact: true }).click();
    await expect(page.locator('.agent-composer-area')).toContainText('没有撤销：剧本之后又被修改过');
    await expect(page.locator('.agent-composer-area')).toContainText('请先撤销后续对同一内容的修改，再重试');
    await expect(page.locator('.agent-composer-area')).not.toContainText('Error invoking remote method');
    assert.equal((await bridge('readWorkspace', project.sessionId)).script, '后续改稿');
    await lastTurn().getByRole('button', { name: '撤销这一轮的修改', exact: true }).click();
    assert.equal((await bridge('readWorkspace', project.sessionId)).script, '故障测试草稿');
    await failedTurn.getByRole('button', { name: '撤销这一轮的修改', exact: true }).click();
    await expect(failedTurn).toContainText('这一轮的修改已撤销');
    assert.equal((await bridge('readWorkspace', project.sessionId)).script, '');
    await send('核验验收：先写入甲，再补齐乙，不生成');
    await expect(lastTurn()).toContainText('逐项核对');
    await expect(lastTurn()).toContainText('补齐乙');
    const checked = await latestRun();
    assert.equal(checked.status, 'completed', JSON.stringify({ error: checked.error, output: checked.output, events: checked.events }));
    assert.equal(checked.events.filter(event => event.type === 'completion_repair_started').length, 1);
    assert.equal(checked.output.completion.requirements.length, 2);
    assert.equal((await bridge('readWorkspace', project.sessionId)).script, '甲乙');
    await lastTurn().getByRole('button', { name: '撤销这一轮的修改', exact: true }).click();
    await expect(lastTurn()).toContainText('这一轮的修改已撤销');
    assert.equal((await bridge('readWorkspace', project.sessionId)).script, '');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await send('你好');
    await expect(lastTurn()).toContainText('你好，我是 Dono');
    assert.deepEqual(errors, []);
    console.log('Dono resilience smoke passed: visible retry/recovery/stop, 401/429/503, invalid tools, partial-write undo, continued conversation and zero media jobs.');
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
