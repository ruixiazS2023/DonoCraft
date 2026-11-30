const { expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { agentLayoutKey } = require('../app/lib/agent-layout.ts');

async function assertAgentComposer(page) {
  await expect.poll(() => page.locator('.agent-composer-area').evaluate(element => element.getAnimations().length),
    { message: 'measure the composer after its entry transition' }).toBe(0);
  const editor = page.getByRole('textbox', { name: '消息', exact: true });
  const form = await page.locator('.agent-composer').boundingBox();
  const input = await editor.boundingBox();
  const footer = await page.locator('.agent-composer-footer').boundingBox();
  const conversation = await page.locator('.agent-conversation').boundingBox();
  const inside = (child, parent, label) => {
    assert.ok(child.x >= parent.x - 1 && child.x + child.width <= parent.x + parent.width + 1, `${label} stays within horizontal bounds`);
    assert.ok(child.y >= parent.y - 1 && child.y + child.height <= parent.y + parent.height + 1, `${label} stays within vertical bounds`);
  };
  inside(form, conversation, 'composer');
  inside(footer, form, 'footer');
  assert.ok(input.y + input.height <= footer.y, 'editor cannot overlap footer');
  assert.ok(form.y + form.height <= await page.evaluate(() => innerHeight), 'composer remains in viewport');
  assert.equal(await editor.evaluate(element => getComputedStyle(element).outlineStyle), 'none');
  const controls = page.locator('.agent-composer-footer select, .agent-composer-footer input[type=checkbox], .agent-composer-footer button');
  let previous;
  for (const control of await controls.all()) {
    const box = await control.boundingBox();
    inside(box, footer, await control.getAttribute('aria-label'));
    if (previous) assert.ok(previous.x + previous.width <= box.x + 1, 'composer controls cannot overlap');
    previous = box;
  }
  await expect(page.locator('.agent-composer-notes, .agent-composer-context, .agent-attachment-notice')).toHaveCount(0);
  await expect(page.locator('.agent-composer-footer .agent-model-trigger')).toBeVisible();
  await expect(page.locator('.agent-collaboration')).toHaveCount(0);
  await expect(page.locator('.agent-mode > :not(option)')).toHaveCount(0);
  await expect(page.locator('.agent-mode-icon svg')).toBeVisible();
  assert.equal(await page.locator('.agent-composer form').count(), 0, 'model picker cannot nest a form inside the message form');
}

async function verifyAgentLayout({ page, resize, screenshots }) {
  const sidebar = page.locator('.agent-task-sidebar');
  const conversation = page.locator('.agent-conversation');
  const work = page.locator('.agent-work-surface');
  const sidebarHandle = page.getByRole('separator', { name: '侧栏宽度', exact: true });
  const conversationHandle = page.getByRole('separator', { name: '对话栏宽度', exact: true });
  const editor = page.getByRole('textbox', { name: '消息', exact: true });
  const reset = async () => {
    await conversationHandle.press('Home');
    await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
  };
  await expect(page.getByRole('button', { name: '调整分栏', exact: true })).toHaveCount(0);
  const savedLayout = () => page.evaluate(key => localStorage.getItem(key), agentLayoutKey);
  const width = async locator => { const box = await locator.boundingBox(); return Math.round(box.width); };
  const dragBy = async (handle, distance) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + distance, box.y + 100, { steps: 12 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    await page.mouse.move(box.x + box.width / 2 + distance, box.y + 100);
    await page.mouse.up();
  };
  const assertSplit = async () => {
    const left = await conversation.boundingBox(), right = await work.boundingBox();
    const gutter = await page.locator('.agent-workspace').evaluate(element => parseFloat(getComputedStyle(element).columnGap));
    assert.ok(left.width >= 0 && right.width >= 0, 'both work areas remain bounded without a minimum width');
    assert.ok(Number.isFinite(gutter) && gutter > 0);
    assert.ok(Math.abs(right.x - left.x - left.width - gutter) <= 1, 'work areas retain the declared desktop gutter without overlap');
    assert.ok(right.x + right.width <= await page.evaluate(() => innerWidth) + 1);
  };
  const assertComposer = () => assertAgentComposer(page);

  await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
  await expect(sidebarHandle).toBeVisible();
  await expect(conversationHandle).toBeVisible();
  await dragBy(sidebarHandle, 72);
  await expect.poll(() => width(sidebar)).toBe(288);
  await page.getByRole('button', { name: '关闭对话列表', exact: true }).click();
  const previousConversation = await width(conversation);
  await dragBy(conversationHandle, 120);
  await expect.poll(() => width(conversation)).toBe(previousConversation + 120);
  await assertSplit();
  await editor.focus();
  await assertComposer();
  await expect(page.locator('.agent-composer')).toHaveCSS('border-top-color', await page.locator('.agent-presence-label').evaluate(element => getComputedStyle(element).color));
  assert.ok((await page.locator('.agent-composer').boundingBox()).height <= 225, 'short input stays compact with explicit scope, controls and notes');
  await page.screenshot({ path: path.join(screenshots, 'composer-focused-desktop.png') });
  await page.locator('.agent-composer-area').screenshot({ path: path.join(screenshots, 'composer-detail-desktop.png') });

  const stored = await savedLayout();
  const adjustedConversation = await width(conversation);
  await page.reload();
  await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
  await expect.poll(() => width(sidebar)).toBe(288);
  await page.getByRole('button', { name: '关闭对话列表', exact: true }).click();
  await expect.poll(() => width(conversation)).toBe(adjustedConversation);
  await expect(editor).toHaveValue('尚未发送的目标');
  await page.getByRole('button', { name: '项目剧本', exact: true }).click();
  await page.getByRole('button', { name: '制作画布', exact: true }).click();
  await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
  await expect(page).toHaveURL('donocraft://app/agent');
  await expect.poll(() => width(conversation)).toBe(adjustedConversation);
  assert.equal(await savedLayout(), stored);

  await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
  await sidebarHandle.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => width(sidebar)).toBe(280);
  await page.keyboard.press('End');
  await expect.poll(() => width(sidebar)).toBe(360);
  await page.keyboard.press('Home');
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
  await expect.poll(() => width(sidebar)).toBe(216);
  await dragBy(sidebarHandle, 600);
  await expect.poll(() => width(sidebar)).toBe(360);
  await page.getByRole('button', { name: '关闭对话列表', exact: true }).click();
  await conversationHandle.focus();
  await page.keyboard.press('Home');
  await expect(conversation).toBeHidden();
  await conversationHandle.press('End');
  await expect(work).toBeHidden();
  await dragBy(conversationHandle, -3000);
  await expect(conversation).toBeHidden();
  await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
  await assertSplit();
  await assertComposer();

  await conversationHandle.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => width(conversation)).toBeGreaterThan(320);
  await page.screenshot({ path: path.join(screenshots, 'layout-divider-desktop.png') });
  await reset();
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)).sidebar, agentLayoutKey)).toBe(216);

  const resetLayout = await savedLayout();
  await editor.fill('保持人物外观，调整镜头节奏。\n'.repeat(35));
  await assertComposer();
  assert.ok(await editor.evaluate(element => element.scrollHeight > element.clientHeight), 'long input scrolls inside editor');
  await resize(980, 680);
  await expect(sidebarHandle).toBeHidden();
  await expect(conversationHandle).toBeVisible();
  await assertSplit();
  await dragBy(conversationHandle, 50);
  await assertSplit();
  await reset();
  await editor.focus();
  await assertComposer();
  await page.screenshot({ path: path.join(screenshots, 'composer-long-minimum.png') });
  await resize(844, 600);
  await assertSplit();
  await assertComposer();
  await editor.fill('尚未发送的目标');
  await assertComposer();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await resize(1440, 900);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)).sidebar, agentLayoutKey)).toBe(216);
  assert.equal(await savedLayout(), resetLayout, 'viewport changes do not overwrite preferences');
  await page.getByRole('button', { name: '画布专注' }).click();
  await expect(conversationHandle).toBeHidden();
  await page.getByRole('button', { name: '退出画布专注' }).click();
  await expect(conversationHandle).toBeVisible();
  await assertSplit();

  await page.evaluate(key => {
    window.restoreLayoutStorage = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new Error('isolated storage failure');
      return window.restoreLayoutStorage.call(this, name, value);
    };
  }, agentLayoutKey);
  await conversationHandle.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText('分栏设置未能保存到本机')).toBeVisible();
  await page.evaluate(() => { Storage.prototype.setItem = window.restoreLayoutStorage; delete window.restoreLayoutStorage; });

  await page.evaluate(key => localStorage.setItem(key, '{'), agentLayoutKey);
  await page.reload();
  await expect(page.getByText('分栏设置读取失败，已使用默认布局')).toBeVisible();
  await reset();
  await expect(page.getByText('分栏设置读取失败，已使用默认布局')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveValue('尚未发送的目标');
}

module.exports = { verifyAgentLayout, assertAgentComposer };
