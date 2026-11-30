const { revealModelField } = require('./smoke-model-fields.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-model-connections-'));
  const screenshots = path.resolve('test-results/model-connections');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await bridge('createProject');
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    await modal.getByRole('tab', { name: '模型服务' }).click();
    const addModel = async model => {
      await revealModelField(modal, '#agent-model'); await modal.locator('#agent-model').fill(model);
      assert.ok((await modal.locator('#agent-model').boundingBox()).width > 100, 'model suggestion input retains its usable width');
      await modal.getByRole('button', { name: '添加', exact: true }).click();
    };
    const beforeEmptyName = await bridge('getProviderSettings');
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await expect(modal.locator('#connection-provider')).toContainText('自定义服务');
    await expect(modal.locator('#provider-profile-name')).toHaveValue('自定义服务');
    assert.equal(await modal.locator('#provider-profile-name').evaluate(el => el.required), true);
    assert.equal(await modal.locator('#connection-provider').evaluate(el => Boolean(el.compareDocumentPosition(document.getElementById('provider-profile-name')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
    await modal.locator('#connection-provider').click();
    await expect(modal.getByRole('option').first()).toContainText('自定义服务');
    await expect(modal.locator('#provider-option-deepseek img')).toBeVisible();
    assert.equal(await modal.locator('#provider-option-deepseek img').evaluate(el => el.complete && el.naturalWidth > 0), true);
    await page.screenshot({ path: path.join(screenshots, 'supplier-dropdown.png') });
    await modal.locator('#provider-option-deepseek').click();
    await expect(modal.locator('#provider-profile-name')).toHaveValue('DeepSeek');
    await modal.locator('#connection-provider').focus(); await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home'); await page.keyboard.press('Enter');
    await expect(modal.locator('#provider-profile-name')).toHaveValue('自定义服务');
    await modal.locator('#connection-provider').click(); await page.keyboard.press('Escape');
    await expect(modal.locator('#connection-provider')).toBeFocused();
    const assertConnectionLayout = async theme => {
      for (const width of [980, 1440]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
        await page.setViewportSize({ width, height: 900 });
        await revealModelField(modal, '#connection-base-url');
        await expect(modal.locator('#connection-base-url')).toBeVisible();
        await expect(modal.getByRole('textbox', { name: 'API 地址', exact: true })).toBeVisible();
        const layout = await modal.locator('.model-shared-connection').evaluate(section => {
          const key = section.querySelector('.model-key-field').getBoundingClientRect();
          const address = section.querySelector('.model-address-fields').getBoundingClientRect();
          const controls = [...section.querySelectorAll('.model-key-input input, .model-input-with-icon input')];
          return {
            stacked: address.top >= key.bottom && Math.abs(address.left - key.left) < 2,
            unframed: controls.every(input => getComputedStyle(input).borderWidth === '0px' && getComputedStyle(input).boxShadow === 'none'),
            fits: controls.every(input => input.getBoundingClientRect().right <= section.getBoundingClientRect().right),
            eyeWidth: section.querySelector('.model-key-input button').getBoundingClientRect().width,
            helpBackground: getComputedStyle(section.querySelector('.model-provider-help')).backgroundColor,
          };
        });
        assert.equal(layout.stacked, true, 'address follows key without an empty grid column');
        assert.equal(layout.unframed, true, 'composite inputs have only one border');
        assert.equal(layout.fits, true, 'connection inputs fit the desktop panel');
        assert.equal(layout.eyeWidth, 42);
        assert.equal(layout.helpBackground, 'rgba(0, 0, 0, 0)');
        await modal.locator('.model-shared-connection').screenshot({ path: path.join(screenshots, `connection-layout-${theme}-${width}.png`) });
      }
    };
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-aliyun-wan').click();
    await assertConnectionLayout('dark');
    await modal.locator('#connection-api-key').fill('fixture-layout-key');
    await modal.getByRole('button', { name: '显示正在输入的 API Key', exact: true }).click();
    await expect(modal.locator('#connection-api-key')).toHaveAttribute('type', 'text');
    await modal.getByRole('button', { name: '隐藏正在输入的 API Key', exact: true }).click();
    await expect(modal.locator('#connection-api-key')).toHaveAttribute('type', 'password');
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-custom').click();
    await revealModelField(modal, '#provider-profile-name'); await modal.locator('#provider-profile-name').fill('   ');
    await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect(modal.locator('#provider-profile-name')).toHaveAttribute('aria-invalid', 'true');
    assert.deepEqual(await bridge('getProviderSettings'), beforeEmptyName);
    await modal.getByRole('button', { name: '返回供应商列表', exact: true }).click();
    for (const [name, providerId, model] of [['团队阿里云', 'aliyun', 'shared-model'], ['个人 DeepSeek', 'deepseek', 'shared-model'], ['备用 DeepSeek', 'deepseek', 'backup-model']]) {
      await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
      await revealModelField(modal, '#provider-profile-name'); await modal.locator('#provider-profile-name').fill(name);
      await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + providerId).click();
      assert.equal(await modal.locator('.model-selected-list > div').count(), 0);
      await modal.locator('#connection-api-key').fill(`fixture-${name === '团队阿里云' ? 'aliyun' : name === '个人 DeepSeek' ? 'personal' : 'backup'}-key`);
      await expect(modal.getByRole('status').filter({ hasText: '列表已更新' })).toBeVisible();
      await modal.getByRole('button', { name: '展开模型建议', exact: true }).click();
      await page.getByRole('option', { name: 'smoke-planner-v2', exact: true }).click();
      await modal.getByRole('button', { name: '添加', exact: true }).click();
      await addModel(model);
      await modal.locator('.model-selected-list > div').filter({ hasText: model }).getByRole('button', { name: '设为默认', exact: true }).click();
      await modal.locator('.model-selected-list').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(screenshots, `${providerId}-${model}-editor.png`) });
      await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
      await expect(modal.locator('.model-provider-card').filter({ hasText: name })).toBeVisible();
    }
    const settings = await bridge('getProviderSettings');
    assert.equal(Object.keys(settings.agentConnections).length, 3);
    await page.screenshot({ path: path.join(screenshots, 'connections.png') });
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    const picker = page.getByRole('region', { name: 'Dono 模型选择', exact: true });
    const trigger = page.getByRole('button', { name: '选择 Dono 模型', exact: true });
    for (const name of ['个人 DeepSeek', '团队阿里云']) {
      await trigger.click();
      await picker.getByRole('region', { name, exact: true }).getByRole('button', { name: 'shared-model', exact: true }).click();
      const current = await bridge('getProviderSettings');
      assert.equal(current.agent.profileName, name);
      await expect(trigger).toContainText(`${name} / shared-model`);
    }
    await page.reload();
    await expect(trigger).toContainText('团队阿里云 / shared-model');
    await trigger.click();
    await expect(picker).toBeVisible();
    await expect(picker).toHaveCSS('opacity', '1');
    const bounds = await picker.boundingBox();
    assert.ok(bounds.y >= 0 && bounds.x >= 0);
    assert.ok(bounds.y + bounds.height <= await page.evaluate(() => innerHeight));
    await expect(picker.getByRole('region', { name: '团队阿里云', exact: true })).toBeVisible();
    await expect(picker.getByRole('button', { name: 'qwen-plus', exact: true })).toHaveCount(0);
    await page.screenshot({ path: path.join(screenshots, 'grouped-picker.png') });
    await picker.getByRole('button', { name: '配置自定义模型', exact: true }).click();
    await modal.locator('.model-provider-card').filter({ hasText: '备用 DeepSeek' }).getByRole('button', { name: /^停用/ }).click();
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    await trigger.click();
    await expect(picker.getByRole('region', { name: '备用 DeepSeek', exact: true })).toHaveCount(0);
    await picker.getByRole('button', { name: '配置自定义模型', exact: true }).click();
    await app.evaluate(() => { process.env.DONOCRAFT_AGENT_MODEL_LIST_FAIL = '1'; });
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-openai').click();
    await modal.locator('#connection-api-key').fill('fixture-failed-catalog-key');
    await expect(modal.getByRole('status').filter({ hasText: '手动添加' })).toBeVisible();
    await addModel('manual-fallback');
    await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: 'manual-fallback' })).toBeVisible();
    await modal.getByRole('tab', { name: '外观', exact: true }).click();
    await modal.getByRole('radio', { name: /明亮/ }).check();
    await modal.getByRole('tab', { name: '模型服务', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({ path: path.join(screenshots, 'connections-light.png') });
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-aliyun-wan').click();
    await assertConnectionLayout('light');
    assert.deepEqual(errors, []);
    console.log('Model connections UI passed: curated lists, duplicate provider/model IDs, defaults, grouped switching, restart, disable and manual fallback.');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
