const { selectDefaultModel, revealModelField, selectModelCapabilities } = require('./smoke-model-fields.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UserMemoryStore } = require('./user-memory.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { RequestPatternStore } = require('./request-pattern-store.cjs');
const { dialoguePlugin } = require('./plugin-smoke-fixtures.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-global-settings-'));
  const screenshots = path.resolve('test-results/global-settings');
  await fs.mkdir(screenshots, { recursive: true });
  const preferences = new UserMemoryStore(path.join(root, 'profile', 'user-memory.json'));
  preferences.learn({ text: '我习惯竖屏', via: 'remember' });
  const plugins = new PluginStore(path.join(root, 'profile', 'plugin-packages'));
  const { manifest, code } = dialoguePlugin();
  plugins.saveDraft(manifest, { 'index.js': code });
  plugins.recordTest(manifest.id, manifest.version, [{ tool: 'dialogue_length_check', passed: true }], plugins.load(manifest.id, manifest.version).hashes);
  plugins.install(manifest.id, manifest.version);
  const patterns = new RequestPatternStore(path.join(root, 'profile', 'request-patterns.json'));
  for (let i = 0; i < 3; i++) patterns.note('检查对白长度');
  await fs.mkdir(path.join(root, 'profile'), { recursive: true });
  await fs.writeFile(path.join(root, 'profile', 'provider-settings.json'), JSON.stringify({ version: 5,
    encryptedApiKey: 'retired-key-fixture', updatedAt: '2026-10-01T00:00:00.000Z' }));
  let app = await _electron.launch({ args: [path.join(__dirname, 'global-settings-smoke-bootstrap.cjs')], timeout: 20000,
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  let page;
  try {
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const trigger = page.getByRole('button', { name: '全局设置', exact: true });
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    const close = () => modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    const resize = async (width, height) => {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    };
    const assertBounds = async () => {
      await expect(trigger).toBeVisible();
      await expect.poll(() => trigger.evaluate(element => {
        const box = element.getBoundingClientRect();
        return box.width >= 28 && box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      })).toBe(true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    };
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await page.goto('donocraft://app/projects');
    await expect(page).toHaveURL('donocraft://app/projects');
    assert.equal(await bridge('getActiveProject'), null);
    await resize(1440, 900);
    await assertBounds();
    await page.screenshot({ path: path.join(screenshots, 'projects-desktop.png') });
    await trigger.click();
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('tab', { name: '模型服务' })).toHaveAttribute('aria-selected', 'true');
    await expect(modal).toContainText('密钥保存方式已更新，请重新添加模型服务并填写 API Key');
    assert.equal((await bridge('getProviderSettings')).requiresKeyReentry, true);
    await expect(modal.locator('.model-provider-card')).toHaveCount(3);
    await expect(modal).toHaveCSS('opacity', '1');
    await page.screenshot({ path: path.join(screenshots, 'models-desktop.png') });
    await modal.locator('.model-provider-card').first().getByRole('button', { name: '编辑OpenAI', exact: true }).click();
    await revealModelField(modal, '#agent-model'); await modal.locator('#agent-model').fill('settings-custom-model');
    await modal.getByRole('button', { name: '添加', exact: true }).click();
    await modal.getByRole('tab', { name: '个人偏好' }).click();
    await expect(modal.getByRole('tabpanel', { name: '个人偏好' })).not.toContainText('我习惯竖屏');
    await modal.getByLabel('陪伴文案语气').selectOption('professional');
    await modal.getByLabel('显示陪伴文案').uncheck();
    await expect(modal.getByLabel('陪伴文案语气')).toBeDisabled();
    await modal.getByLabel('显示陪伴文案').check();
    await modal.getByRole('slider', { name: '默认侧栏宽度' }).fill('280');
    await page.screenshot({ path: path.join(screenshots, 'preferences-desktop.png') });
    await modal.getByRole('tab', { name: '个人偏好' }).focus();
    await page.keyboard.press('Home');
    await expect(modal.getByRole('tab', { name: '模型服务' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(modal.getByRole('tab', { name: '外观' })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(modal.getByRole('tab', { name: '模型服务' })).toBeFocused();
    await expect(modal.locator('.model-selected-list')).toContainText('settings-custom-model');
    await modal.locator('.model-selected-list > div').filter({ hasText: 'settings-custom-model' }).getByRole('button', { name: '设为默认', exact: true }).click();
    await modal.locator('#connection-api-key').fill('fixture-agent-settings');
    await modal.getByRole('button', { name: '保存已选能力' }).click();
    await expect.poll(async () => Object.values((await bridge('getProviderSettings')).agentConnections)[0].model).toBe('settings-custom-model');
    assert.equal((await bridge('getProviderSettings')).requiresKeyReentry, false);

    const audioCapability = modal.getByRole('checkbox', { name: /^音频生成/ });
    const videoCapability = modal.getByRole('checkbox', { name: /^视频生成/ });
    const beforeAudio = await bridge('getProviderSettings');
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + 'elevenlabs').click();
    await revealModelField(modal, '#provider-profile-name'); await modal.locator('#provider-profile-name').fill('ElevenLabs 配音');
    await selectDefaultModel(modal, 'audio', 'eleven_multilingual_v2');
    await revealModelField(modal, '#connection-base-url'); await modal.locator('#connection-base-url').fill('http://remote.example/v1');
    await modal.getByRole('button', { name: '保存已选能力' }).click();
    await expect(modal.locator('#connection-base-url')).toHaveAttribute('aria-invalid', 'true');
    assert.deepEqual(await bridge('getProviderSettings'), beforeAudio);
    await modal.locator('#connection-api-key').fill('fixture-elevenlabs-audio');
    await selectDefaultModel(modal, 'audio', 'eleven_flash_v2_5');
    const address = modal.locator('#connection-base-url');
    await revealModelField(modal, '#connection-base-url');
    await address.fill('https://api.elevenlabs.io/v1');
    await expect(address).toHaveAttribute('aria-invalid', 'false');
    await modal.getByRole('button', { name: '保存已选能力' }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: 'ElevenLabs 配音' })).toBeVisible();
    const savedAudio = await bridge('getProviderSettings');
    const eleven = Object.values(savedAudio.connections.audio).find(channel => channel.profileName === 'ElevenLabs 配音');
    assert.equal(eleven.model, 'eleven_flash_v2_5'); assert.equal(eleven.configured, true);
    await modal.locator('.model-provider-card').filter({ hasText: 'ElevenLabs 配音' }).getByRole('button', { name: /^编辑/ }).click();
    await expect(modal.locator('#connection-api-key')).toHaveValue('');
    await selectDefaultModel(modal, 'audio', 'eleven_multilingual_v2');
    await modal.getByRole('button', { name: '保存已选能力' }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: 'ElevenLabs 配音' })).toBeVisible();
    assert.equal((await bridge('getProviderSettings')).connections.audio[eleven.profileId].apiKeyHint, eleven.apiKeyHint);
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + 'minimax').click();
    await selectModelCapabilities(modal, ['video', 'audio']);
    await revealModelField(modal, '#provider-profile-name'); await modal.locator('#provider-profile-name').fill('MiniMax 统一配置');
    await modal.locator('#connection-api-key').fill('fixture-minimax-shared');
    await audioCapability.check();
    await selectDefaultModel(modal, 'video', 'MiniMax-H3');
    await selectDefaultModel(modal, 'audio', 'speech-2.8-hd');
    await modal.getByRole('button', { name: '保存已选能力' }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: 'MiniMax 统一配置' })).toBeVisible();
    const shared = await bridge('getProviderSettings'), profile = shared.profiles.find(item => item.name === 'MiniMax 统一配置');
    assert.equal(shared.connections.audio[profile.id].apiKeyHint, shared.connections.video[profile.id].apiKeyHint);
    const editShared = () => modal.locator('.model-provider-card').filter({ hasText: 'MiniMax 统一配置' }).getByRole('button', { name: /^编辑/ }).click();
    await editShared(); await expect(videoCapability).toBeChecked(); await expect(audioCapability).toBeChecked();
    await revealModelField(modal, '#connection-base-url'); await modal.locator('#connection-base-url').fill('https://api.minimax.io/v1');
    await modal.locator('#connection-api-key').fill('fixture-minimax-rotated');
    await modal.getByRole('button', { name: '保存已选能力' }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: 'MiniMax 统一配置' })).toBeVisible();
    const rotated = await bridge('getProviderSettings');
    for (const kind of ['video', 'audio']) { assert.equal(rotated.connections[kind][profile.id].baseUrl, 'https://api.minimax.io/v1'); assert.equal(rotated.connections[kind][profile.id].apiKeyHint, '••••ated'); }
    const sharedCard = modal.locator('.model-provider-card').filter({ hasText: 'MiniMax 统一配置' });
    await sharedCard.getByRole('button', { name: '停用MiniMax 统一配置', exact: true }).click();
    await expect(sharedCard).toHaveClass(/is-disabled/);
    await expect(sharedCard.getByRole('button', { name: '启用MiniMax 统一配置', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await sharedCard.getByRole('button', { name: '启用MiniMax 统一配置', exact: true }).click();
    await editShared(); await selectDefaultModel(modal, 'audio', 'speech-2.8-turbo');
    await modal.getByRole('button', { name: '保存已选能力' }).click(); await expect(sharedCard).toBeVisible();
    await editShared(); await audioCapability.uncheck(); await modal.getByRole('button', { name: '保存已选能力' }).click();
    const detached = await bridge('getProviderSettings'), detachedAudio = Object.values(detached.connections.audio).find(channel => channel.profileName === 'MiniMax 统一配置');
    assert.notEqual(detachedAudio.profileId, profile.id); assert.equal(detachedAudio.apiKeyHint, '••••ated');
    const audioCard = modal.locator('.model-provider-card').filter({ hasText: 'MiniMax 统一配置' }).filter({ hasText: '音频生成' });
    const editAudio = () => audioCard.getByRole('button', { name: /^编辑/ }).click();
    const disk = await fs.readFile(path.join(root, 'profile', 'provider-settings.json'), 'utf8');
    assert.match(disk, /fixture-minimax/); assert.doesNotMatch(JSON.stringify(detached), /fixture-(elevenlabs|minimax)/);

    await expect(modal.getByRole('tab', { name: '插件', exact: true })).toHaveCount(0);
    await expect(modal.getByRole('button', { name: '关闭设置', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await page.getByRole('button', { name: '插件', exact: true }).click();
    const manager = page.getByRole('complementary', { name: '插件', exact: true });
    const installed = manager.getByRole('region', { name: '已安装的插件' });
    await expect(installed).toContainText('未启用');
    await installed.locator('.plugin-entry > summary').first().click();
    await expect(installed.getByRole('button', { name: '启用', exact: true })).toBeDisabled();
    assert.equal((await bridge('listPlugins', null))[0].enabledVersion, null);
    await page.screenshot({ path: path.join(screenshots, 'plugins-desktop.png') });
    await expect(manager.getByText('高级选项', { exact: true })).toHaveCount(0);
    await expect(manager.getByRole('region', { name: '反复出现的需求' })).toHaveCount(0);
    await page.getByRole('button', { name: '关闭插件面板', exact: true }).click();
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await page.reload();
    await trigger.click();
    await modal.getByRole('tab', { name: '个人偏好' }).click();
    await expect(modal.getByRole('tabpanel', { name: '个人偏好' })).not.toContainText('我习惯竖屏');

    // Hold the real deletion to exercise the modal while an application setting is being saved.
    await expect(modal.getByLabel('陪伴文案语气')).toHaveValue('professional');
    await expect(modal.getByRole('slider', { name: '默认侧栏宽度' })).toHaveValue('280');
    await app.evaluate(() => globalThis.holdSettingsDelete());
    await modal.getByRole('button', { name: '清除 Dono 记忆', exact: true }).click();
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await bridge('listUserMemories')).length, 1);
    await modal.getByRole('button', { name: '清除 Dono 记忆', exact: true }).click();
    await modal.getByRole('button', { name: '确认清除', exact: true }).click();
    await expect(modal.getByRole('button', { name: '关闭设置' })).toBeDisabled();
    await expect(modal.getByRole('tab', { name: '模型服务' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(modal).toBeVisible();
    await app.evaluate(() => { globalThis.releaseSettingsDelete(); delete globalThis.releaseSettingsDelete; });
    await expect(modal.getByRole('tabpanel', { name: '个人偏好' })).toContainText('Dono 记忆已清除');
    assert.deepEqual(await bridge('listUserMemories'), []);
    await close();

    const pluginProject = await bridge('createProject');
    await bridge('enablePlugin', pluginProject.sessionId, manifest.id, manifest.version);
    await expect(page).toHaveURL('donocraft://app/agent');
    await expect(page.getByRole('button', { name: pluginProject.name, exact: true })).toBeVisible();
    if (!await page.locator('.agent-task-sidebar').isVisible()) await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await expect.poll(async () => Math.round((await page.locator('.agent-task-sidebar').boundingBox())?.width || 0)).toBe(280);
    await trigger.click();
    await modal.getByRole('tab', { name: '个人偏好' }).click();
    await modal.getByRole('slider', { name: '默认侧栏宽度' }).fill('300');
    await close();
    await expect.poll(async () => Math.round((await page.locator('.agent-task-sidebar').boundingBox())?.width || 0)).toBe(300);
    for (const route of ['agent', 'overview', 'projects']) {
      await page.goto(`donocraft://app/${route}`);
      await assertBounds();
      await trigger.click();
      await expect(modal.getByRole('tab', { name: '模型服务' })).toHaveAttribute('aria-selected', 'true');
      await expect(modal).toContainText('settings-custom-model');
      await close();
    }
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await page.getByRole('button', { name: '配置自定义模型', exact: true }).click();
    await expect(modal).toBeVisible();
    await expect(modal.getByRole('tab', { name: '模型服务' })).toHaveAttribute('aria-selected', 'true');
    await close();
    for (const [width, height] of [[980, 720], [1280, 800], [1920, 1080]]) {
      await resize(width, height);
      await assertBounds();
      await trigger.click();
      for (const name of ['模型服务', '个人偏好', '生成队列']) {
        await modal.getByRole('tab', { name, exact: true }).click();
        await expect(modal.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
        await expect(modal.getByRole('tab', { name, exact: true })).toHaveCSS('color', 'rgb(161, 223, 204)');
        await expect(modal.getByRole('tabpanel', { name, exact: true })).toBeVisible();
        const bounds = await modal.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height);
        assert.equal(await modal.locator('.global-settings-content').evaluate(element => element.scrollWidth <= element.clientWidth), true, `${name} fits at ${width}px`);
        await expect(modal).toHaveCSS('opacity', '1');
        await page.screenshot({ path: path.join(screenshots, `${name}-${width}.png`) });
        if (name === '模型服务') {
          await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
          await expect(modal.locator('.model-capability-scope input')).toHaveCount(4);
          await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + 'minimax').click();
          await audioCapability.check();
          assert.equal(await modal.locator('.global-settings-content').evaluate(element => element.scrollWidth <= element.clientWidth), true, `audio capability editor fits at ${width}px`);
          assert.equal(await modal.locator('.model-provider-editor').evaluate(element => {
            const box = element.getBoundingClientRect();
            return [...element.querySelectorAll('input, select, button')].filter(control => control.getClientRects().length).every(control => {
              const bounds = control.getBoundingClientRect();
              return bounds.left >= box.left - 1 && bounds.right <= box.right + 1;
            });
          }), true, `audio controls fit at ${width}px`);
          await page.screenshot({ path: path.join(screenshots, `audio-capability-${width}.png`) });
          await modal.getByRole('button', { name: '返回供应商列表', exact: true }).click();
        }
      }
      await close();
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await trigger.click();
    await expect(modal).toHaveCSS('animation-name', 'none');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    assert.deepEqual(errors, []);
    const saved = await bridge('getProviderSettings');
    await app.close();
    app = await _electron.launch({ args: [path.join(__dirname, 'global-settings-smoke-bootstrap.cjs')], timeout: 20000,
      env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const reopened = await bridge('getProviderSettings');
    assert.deepEqual(reopened, saved, 'cold startup reads the saved local connections without an OS password');
    assert.ok(await bridge('getActiveProject'), 'the last project reopens with configured model keys');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '全局设置', exact: true })).toContainText('settings-custom-model');
    await page.screenshot({ path: path.join(screenshots, 'local-keys-reopened.png') });
    console.log('Global settings passed: local keys, old configuration reentry, cold restart and project reopening, shared capabilities, validation, preferences, plugins and desktop layouts. No paid calls.');
  } catch (error) {
    await page?.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
