const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-node-editor-'));
  const screenshots = path.resolve('test-results/canvas-node-editor');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root, DONOCRAFT_SMOKE_VIDEO_ONLY: '1' } });
  let stage = 'open project';
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const saved = () => expect(page.getByText('已保存', { exact: true })).toBeVisible();
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(860, 600); window.setContentSize(size.width, size.height);
    }, { width, height });
    await page.setViewportSize({ width, height });
  };
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const settings = await bridge('getProviderSettings');
    await bridge('saveProviderSettings', { agent: settings.agent, image: { providerId: 'local-demo' }, video: { providerId: 'local-demo' } });
    const initial = await bridge('getWorkflow', project.sessionId);
    const video = { ...initial.nodes.find(node => node.data.kind === 'video'), position: { x: 20, y: 20 } };
    const review = { ...initial.nodes.find(node => node.data.kind === 'review'), position: { x: 330, y: 20 } };
    const graph = { nodes: [video, review], edges: [{ id: 'video-review', source: video.id, target: review.id,
      sourceHandle: 'video:out', targetHandle: 'review:in' }] };
    await bridge('writeWorkflow', project.sessionId, graph);
    await page.goto('donocraft://app/agent');
    await openProduction(page);
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    const node = page.locator(`.react-flow__node[data-id="${video.id}"]`);
    const editor = node.locator('.canvas-node-editor');
    const run = editor.getByRole('button', { name: '运行当前节点', exact: true });
    const expand = node.locator('.production-node');
    const toggleEditor = async () => {
      if (await expand.getAttribute('aria-expanded') === 'true') await editor.getByRole('button', { name: '收起编辑', exact: true }).click();
      else await node.locator('.node-caption').click();
    };
    await expect(editor).toHaveCount(0);
    await expect(node.getByText('添加提示词', { exact: true })).toHaveCount(0);
    stage = 'drag collapsed card without opening editor';
    await page.locator('.react-flow__controls-fitview').click();
    // Let the initial canvas/focus resize measurements settle before choosing drag coordinates.
    await page.waitForTimeout(300);
    const collapsedHeader = await node.locator('.node-caption').boundingBox();
    await page.mouse.move(collapsedHeader.x + 190, collapsedHeader.y + 10);
    await page.mouse.down();
    await page.mouse.move(collapsedHeader.x + 230, collapsedHeader.y + 30, { steps: 8 });
    await page.mouse.up();
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await saved();
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.find(item => item.id === video.id).position).not.toEqual(video.position);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await saved();
    assert.equal(await node.locator('.production-node').evaluate(element => element.offsetWidth), 300);
    await node.locator('.node-media').click();
    await expect.poll(() => node.locator('.production-node').evaluate(element => element.offsetWidth)).toBe(640);
    await expect(editor.getByLabel('节点提示词', { exact: true })).toBeEnabled();
    await expect.poll(() => node.evaluate(element => {
      const card = element.getBoundingClientRect();
      const canvas = element.closest('.react-flow').getBoundingClientRect();
      return card.left >= canvas.left && card.right <= canvas.right && card.top >= canvas.top && card.bottom <= canvas.bottom;
    })).toBe(true);
    await expect(page).toHaveURL('donocraft://app/agent');
    stage = 'outside click collapses editor without losing input';
    await editor.getByLabel('节点提示词', { exact: true }).fill('点击外部后保留的草稿');
    await editor.getByLabel('选择节点模型', { exact: true }).click();
    await expect(expand).toHaveAttribute('aria-expanded', 'true');
    await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
    await page.locator('.react-flow__pane').click({ position: { x: 10, y: 10 } });
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await toggleEditor();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue('点击外部后保留的草稿');
    await page.locator('.creation-focus-save').click();
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await expand.focus();
    await expand.press('Enter');
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue('点击外部后保留的草稿');
    stage = 'edit and persist before any shot exists';
    await editor.getByLabel('节点提示词', { exact: true }).fill('先写提示词，再选镜头');
    await editor.getByLabel('选择节点模型', { exact: true }).click();
    await editor.getByLabel('节点模型', { exact: true }).selectOption('demo-v1');
    await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
    await editor.getByRole('button', { name: '生成设置', exact: true }).click();
    await editor.getByLabel('节点画幅', { exact: true }).selectOption('9:16');
    await editor.getByLabel('节点时长', { exact: true }).selectOption('4');
    await editor.getByRole('button', { name: '关闭生成设置', exact: true }).click();
    await expect(run).toBeDisabled();
    await saved();
    const draft = (await bridge('getWorkflow', project.sessionId)).nodes.find(item => item.id === video.id).data.generationDraft;
    assert.deepEqual(draft, { prompt: '先写提示词，再选镜头', model: 'demo-v1', aspectRatio: '9:16', durationSeconds: 4 });
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await toggleEditor();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(draft.prompt);
    await expect(run).toBeDisabled();
    const shot = await bridge('createShot', project.sessionId, { title: '海边日出' });
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await toggleEditor();
    await editor.getByLabel('节点所属镜头', { exact: true }).selectOption(shot.id);
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(draft.prompt);
    await expect(editor.getByLabel('节点画幅', { exact: true })).toHaveValue(draft.aspectRatio);
    await expect(editor.getByLabel('节点时长', { exact: true })).toHaveValue('4');
    await expect(run).toBeEnabled();
    await editor.getByLabel('节点提示词', { exact: true }).fill('清晨海边，镜头缓慢推进，柔和的自然光');
    assert.ok(await editor.getByLabel('节点提示词', { exact: true }).evaluate(element => element.clientWidth >= 580 && element.clientHeight >= 140), 'wide composer provides writing space without a tall form');
    await editor.getByLabel('节点提示词', { exact: true }).press('Backspace');
    await editor.getByLabel('选择节点模型', { exact: true }).click();
    await editor.getByLabel('节点模型', { exact: true }).selectOption('demo-v1');
    await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
    await editor.getByRole('button', { name: '生成设置', exact: true }).click();
    await editor.getByLabel('节点画幅', { exact: true }).selectOption('9:16');
    await editor.getByLabel('节点时长', { exact: true }).selectOption('4');
    await editor.getByRole('button', { name: '关闭生成设置', exact: true }).click();
    await saved();
    await expect(page).toHaveURL('donocraft://app/agent');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    const persisted = await bridge('readWorkspace', project.sessionId);
    assert.equal(persisted.selectedNodeId, video.id, 'editing selects the same node for the workspace inspector');
    const config = persisted.configs[video.id];
    assert.equal(config.model, 'demo-v1');
    assert.equal(config.durationSeconds, 4);
    assert.equal(config.aspectRatio, '9:16');
    assert.equal(config.prompt, '清晨海边，镜头缓慢推进，柔和的自然');
    const savedGraph = await bridge('getWorkflow', project.sessionId);
    assert.deepEqual(savedGraph.nodes.map(item => item.position), graph.nodes.map(item => item.position));
    assert.deepEqual(savedGraph.edges, graph.edges);
    await toggleEditor();
    assert.equal(await node.locator('.production-node').evaluate(element => element.offsetWidth), 300);
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveCount(0);
    await toggleEditor();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(config.prompt);
    await page.locator('.react-flow__controls-fitview').click();
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await toggleEditor();
    const header = await node.locator('.node-caption').boundingBox();
    await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
    await page.mouse.down();
    await page.mouse.move(header.x + header.width / 2 - 30, header.y + header.height / 2 + 20, { steps: 8 });
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await page.mouse.up();
    await saved();
    const moved = await bridge('getWorkflow', project.sessionId);
    assert.notDeepEqual(moved.nodes.find(item => item.id === video.id).position, video.position);
    assert.deepEqual(moved.edges, graph.edges);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await saved();
    assert.deepEqual((await bridge('getWorkflow', project.sessionId)).nodes.map(item => item.position), savedGraph.nodes.map(item => item.position));
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '按制作关系整理', exact: true }).click();
    const layoutPreview = page.getByRole('region', { name: '整理预览', exact: true });
    await expect(layoutPreview).toBeVisible();
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), savedGraph, 'preview does not save positions');
    await expect(page.locator('.canvas-run-controls')).toHaveAttribute('inert', '');
    await expect(page.locator('.canvas-tool-controls')).toHaveAttribute('inert', '');
    await layoutPreview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(layoutPreview).toHaveCount(0);
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), savedGraph);
    await expect(page.getByRole('button', { name: '更多画布工具', exact: true })).toBeFocused();
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '按制作关系整理', exact: true }).click();
    await layoutPreview.getByRole('button', { name: '应用整理', exact: true }).click();
    await saved();
    await page.locator('.react-flow__controls-fitview').click();
    await expect.poll(() => page.locator('.react-flow__node').evaluateAll(elements => {
      const boxes = elements.map(element => element.getBoundingClientRect());
      return boxes.every((box, index) => boxes.slice(index + 1).every(other =>
        box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top));
    })).toBe(true);
    await page.screenshot({ path: path.join(screenshots, 'dono-card.png') });
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await saved();
    assert.deepEqual((await bridge('getWorkflow', project.sessionId)).nodes.map(item => item.position), savedGraph.nodes.map(item => item.position));

    stage = 'cancel and submit only current node';
    await toggleEditor();
    await run.click();
    const videoLabel = (await bridge('getWorkflow', project.sessionId)).nodes.find(item => item.id === video.id).data.label;
    const confirmation = page.getByRole('region', { name: `确认运行${videoLabel}`, exact: true });
    await expect(confirmation).toContainText('1 个 · 当前节点');
    const submit = confirmation.getByRole('button', { name: /确认提交\s*1 个任务/ });
    await expect(submit).toBeEnabled();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await confirmation.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(run).toBeFocused();
    await run.click();
    await expect(submit).toBeEnabled();
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await expect(expand).toBeFocused();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await toggleEditor();
    await run.click();
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.length).toBe(1);
    const jobs = (await bridge('listJobs', project.sessionId)).jobs;
    assert.equal(jobs[0].kind, 'video');
    assert.equal(jobs[0].model, 'demo-v1');
    await expect.poll(async () => (await bridge('listWorkflowRuns', project.sessionId))[0]?.status).toBe('failed');
    // local-demo intentionally has no real artifact. The downstream review must never start.
    const runs = await bridge('listWorkflowRuns', project.sessionId);
    assert.equal(runs[0].scope, 'node');
    assert.equal(runs[0].nodes.length, 1);

    stage = 'reload and manual editor';
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await toggleEditor();
    await editor.getByLabel('选择节点模型', { exact: true }).click();
    await expect(editor.getByLabel('节点模型', { exact: true })).toHaveValue(config.model);
    await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await toggleEditor();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(config.prompt);
    await page.locator('.canvas-commandbar').click({ position: { x: 4, y: 4 } });
    await toggleEditor();
    await editor.getByLabel('节点所属镜头', { exact: true }).selectOption('');
    await page.locator('.canvas-commandbar').click({ position: { x: 4, y: 4 } });
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await toggleEditor();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toBeEnabled();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(config.prompt);
    await expect(run).toBeDisabled();
    await saved();
    await page.locator('.canvas-commandbar').click({ position: { x: 4, y: 4 } });
    await toggleEditor();
    await editor.getByLabel('节点所属镜头', { exact: true }).selectOption(shot.id);
    await page.locator('.canvas-commandbar').click({ position: { x: 4, y: 4 } });
    await toggleEditor();
    await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(config.prompt);
    await saved();
    for (const [name, width, height] of [['desktop', 1440, 900], ['compact', 980, 780], ['compact-desktop', 980, 844]]) {
      await resize(width, height);
      await page.locator('.react-flow__controls-fitview').click();
      await toggleEditor();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      assert.equal(await editor.evaluate(element => {
        const parent = element.getBoundingClientRect();
        return [...element.querySelectorAll('input, select, textarea, button, summary')].filter(control => control.getClientRects().length).every(control => {
          const bounds = control.getBoundingClientRect();
          return bounds.left >= parent.left - 1 && bounds.right <= parent.right + 1;
        });
      }), true, `${name}: inline fields fit inside the card`);
      const cardSize = await node.locator('.production-node').evaluate(element => ({ width: element.offsetWidth,
        textareaHeight: element.querySelector('textarea').clientHeight }));
      assert.ok(cardSize.width >= 320 && cardSize.textareaHeight >= 140, `${name}: wide composer remains readable`);
      await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
    }

    stage = 'zoom beyond 200 percent and retain viewport';
    await resize(1440, 900);
    const zoomControl = page.getByLabel('画布缩放', { exact: true });
    await expect(page.locator('.react-flow__controls .canvas-zoom')).toHaveCount(1);
    await expect(page.locator('.canvas-commandbar .canvas-zoom')).toHaveCount(0);
    assert.ok(await zoomControl.evaluate(element => {
      const canvas = element.closest('.react-flow').getBoundingClientRect(), box = element.getBoundingClientRect();
      const controls = element.closest('.canvas-viewport-controls').getBoundingClientRect();
      return box.left >= controls.left && box.right <= controls.right && controls.left >= canvas.left
        && controls.right <= canvas.right && box.bottom <= canvas.bottom && box.bottom >= canvas.bottom - 60;
    }), 'zoom percentage stays inside the current bottom canvas controls');
    await zoomControl.click();
    await expect(zoomControl.getByRole('option', { name: '1000%', exact: true })).toBeVisible();
    await expect.poll(() => zoomControl.evaluate(element => getComputedStyle(element, '::picker(select)').opacity)).toBe('1');
    assert.ok(await zoomControl.getByRole('option', { name: '1000%', exact: true }).evaluate(element => {
      const box = element.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
    }), 'bottom-left zoom menu stays inside the desktop window');
    await page.screenshot({ path: path.join(screenshots, 'zoom-bottom-left-menu.png') });
    await zoomControl.getByRole('option', { name: '200%', exact: true }).click();
    await page.locator('.react-flow__controls-zoomin').click();
    await expect.poll(async () => Number(await zoomControl.inputValue())).toBeGreaterThan(200);
    await zoomControl.selectOption('400');
    await expect(zoomControl).toHaveValue('400');
    await saved();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).viewports.all.zoom).toBe(4);
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(zoomControl).toHaveValue('400');
    assert.ok(Math.abs((await node.boundingBox()).width - 1200) < 2, 'card renders at the persisted 400 percent zoom');
    await zoomControl.selectOption('1000');
    await expect(zoomControl).toHaveValue('1000');
    await expect(page.locator('.react-flow__controls-zoomin')).toBeDisabled();
    await zoomControl.selectOption('100');
    await expect(zoomControl).toHaveValue('100');
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).viewports.all.zoom).toBe(1);
    await page.locator('.react-flow__controls-fitview').click();

    stage = 'missing upstream blocks generation';
    const image = { ...initial.nodes.find(item => item.data.kind === 'image'), shotId: shot.id,
      position: { x: -280, y: 20 }, data: { ...initial.nodes.find(item => item.data.kind === 'image').data, configId: `${shot.id}:image` } };
    const workspace = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...workspace, configs: { ...workspace.configs,
      [`${shot.id}:image`]: { ...config, id: `${shot.id}:image`, kind: 'image' } } }, workspace);
    await bridge('writeWorkflow', project.sessionId, { ...savedGraph, nodes: [image, ...savedGraph.nodes],
      edges: [{ id: 'image-video', source: image.id, target: video.id }, ...savedGraph.edges] });
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await page.locator('.react-flow__controls-fitview').click();
    await toggleEditor();
    const upstreamLabel = await page.locator(`.react-flow__node[data-id="${image.id}"] .node-caption strong`).innerText();
    await expect(editor.getByRole('list', { name: '本次引用素材' })).toContainText(upstreamLabel);
    await run.click();
    await expect(confirmation).toContainText('尚无当前配置的已完成图片');
    await expect(submit).toBeDisabled();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 1);
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();

    stage = 'compact audio placeholder and single model label';
    const audioConfigId = `${shot.id}:audio`;
    const audioState = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...audioState, configs: { ...audioState.configs,
      [audioConfigId]: { ...config, id: audioConfigId, kind: 'audio', model: 'speech-2.8-hd', prompt: 'An unmarked truck.' } } }, audioState);
    const audioNode = { id: 'audio-layout', type: 'media', shotId: shot.id, position: { x: 650, y: 20 },
      data: { kind: 'audio', kindLabel: '音频生成', label: '英文旁白', meta: '', configId: audioConfigId, status: '待配置', tone: 'amber' } };
    const unconfiguredAudio = { ...audioNode, id: 'audio-empty', position: { x: 650, y: 210 }, data: { ...audioNode.data, configId: null } };
    const audioGraph = await bridge('getWorkflow', project.sessionId);
    await bridge('writeWorkflow', project.sessionId, { ...audioGraph, nodes: [...audioGraph.nodes, audioNode, unconfiguredAudio] });
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await page.locator('.react-flow__controls-fitview').click();
    const audioCard = page.locator('.react-flow__node[data-id="audio-layout"]');
    await expect(audioCard.getByText('speech-2.8-hd', { exact: true })).toHaveCount(1);
    await expect(audioCard.locator('.node-empty-state small')).toHaveCount(0);
    await expect(audioCard.locator('.node-brief > span')).toHaveAttribute('title', 'speech-2.8-hd');
    const contained = () => page.locator('.production-node.kind-audio').evaluateAll(cards => cards.every(card => {
      const media = card.querySelector('.node-media').getBoundingClientRect();
      const empty = card.querySelector('.node-empty-state').getBoundingClientRect();
      const brief = card.querySelector('.node-brief').getBoundingClientRect();
      return empty.left >= media.left && empty.right <= media.right && empty.top >= media.top && empty.bottom <= media.bottom && brief.top >= media.bottom;
    }));
    await expect.poll(contained).toBe(true);
    await page.screenshot({ path: path.join(screenshots, 'audio-layout.png') });
    const longModel = 'speech-model-with-a-long-name-'.repeat(4);
    const longState = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...longState, configs: { ...longState.configs,
      [audioConfigId]: { ...longState.configs[audioConfigId], model: longModel } } }, longState);
    await page.reload();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(audioCard.locator('.node-brief > span')).toHaveAttribute('title', longModel);
    await expect.poll(contained).toBe(true);
    await resize(980, 812);
    await page.locator('.react-flow__controls-fitview').click();
    await expect.poll(contained).toBe(true);
    await page.screenshot({ path: path.join(screenshots, 'audio-layout-compact-desktop.png') });
    assert.deepEqual(errors, []);
    console.log('Canvas inline editor smoke passed: editing, confirmation, upstream validation, zoom, contained audio placeholders and single/long model labels on desktop/compact-desktop.');
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw new Error(`${stage}: ${error.message}`, { cause: error });
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
