// Isolated local graph: exercise the real layout buttons without model calls.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { openProduction, selectCanvasOption } = require('./unified-smoke-navigation.cjs');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-horizontal-'));
  const out = path.resolve('test-results/canvas-horizontal'); await fs.mkdir(out, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'canvas-horizontal-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const preview = page.getByRole('region', { name: '整理预览', exact: true });
  const setScope = value => selectCanvasOption(page, '流程范围', value);
  const arrange = async label => {
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: label, exact: true }).click(); await expect(preview).toBeVisible();
    // The preview fits asynchronously; verify cards are visible, not just present offscreen.
    await expect.poll(() => page.locator('.react-flow__node').evaluateAll(elements => elements.every(el => {
      const r = el.getBoundingClientRect(); const canvas = el.closest('.react-flow').getBoundingClientRect();
      return r.width > 0 && r.left >= canvas.left && r.right <= canvas.right && r.top >= canvas.top && r.bottom <= canvas.bottom;
    }))).toBe(true);
  };
  const savedGraph = async graph => expect.poll(() => call('getWorkflow', project.sessionId)).toEqual(graph);
  let project, stage = 'fixture';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    project = await call('createProject');
    const a = await call('createShot', project.sessionId, { title: '第一组' }), b = await call('createShot', project.sessionId, { title: '第二组' });
    const defaults = await call('getWorkflow', project.sessionId);
    const node = (id, kind, shotId) => ({ ...defaults.nodes.find(node => node.data.kind === kind), id, shotId, position: { x: 100, y: 0 }, data: { ...defaults.nodes.find(node => node.data.kind === kind).data, label: id } });
    const nodes = [node('public', 'image', null), node('a1', 'image', a.id), node('a2', 'image', a.id), node('av', 'video', a.id), node('bi', 'image', b.id), node('bv', 'video', b.id), node('gate', 'review', null)];
    await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), path.join(project.rootPath, 'reference.png'));
    const imported = await call('importCanvasImage', project.sessionId, 'reference.png');
    nodes[1].data.referenceVersionId = imported.versionId;
    nodes.forEach((node, index) => node.position.y = 100 + index * 350);
    const edge = (source, target) => ({ id: `${source}-${target}`, source, target, sourceHandle: 'image:out', targetHandle: target === 'a2' ? 'image:in' : 'video:in' });
    const original = { nodes, edges: [edge('a1', 'a2'), edge('a2', 'av'), edge('bi', 'bv')] };
    await call('writeWorkflow', project.sessionId, original);
    const state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, activeShotId: a.id, shotOrder: [b.id, a.id], currentCut: [b.id, a.id] });
    await page.goto('donocraft://app/agent'); await openProduction(page);
    await page.locator('.agent-work-heading').getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(nodes.length);
    await page.waitForTimeout(400);
    stage = 'preview and horizontal geometry';
    await arrange('按制作关系整理');
    assert.deepEqual(await call('getWorkflow', project.sessionId), original, 'preview is read-only');
    const rendered = await page.locator('.react-flow__node').evaluateAll(elements => Object.fromEntries(elements.map(element => {
      const m = new DOMMatrix(getComputedStyle(element).transform); return [element.dataset.id, { x: m.e, y: m.f, width: element.offsetWidth, height: element.offsetHeight }];
    })));
    assert.ok(rendered.bi.x + rendered.bi.width <= rendered.bv.x);
    assert.ok(rendered.bv.x + rendered.bv.width < rendered.a1.x, 'story order B then A must progress right');
    assert.ok(rendered.a1.x + rendered.a1.width <= rendered.a2.x, 'same-kind refinement follows the edge right');
    assert.ok(rendered.a2.x + rendered.a2.width <= rendered.av.x);
    for (const [id, a] of Object.entries(rendered)) for (const [other, b] of Object.entries(rendered)) if (id !== other) {
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${id}/${other} overlap`);
    }
    await page.screenshot({ path: path.join(out, 'horizontal-preview.png') });
    await preview.getByRole('button', { name: '取消', exact: true }).click(); await savedGraph(original);
    stage = 'apply undo and redo';
    await arrange('按制作关系整理');
    const points = await page.locator('.react-flow__node').evaluateAll(elements => Object.fromEntries(elements.map(el => {
      const m = new DOMMatrix(getComputedStyle(el).transform); return [el.dataset.id, { x: m.e, y: m.f }];
    })));
    const applied = { ...original, nodes: original.nodes.map(node => ({ ...node, position: points[node.id] })) };
    await preview.getByRole('button', { name: '应用整理', exact: true }).click();
    await savedGraph(applied);
    assert.deepEqual(applied.edges, original.edges);
    assert.deepEqual(applied.nodes.map(node => ({ ...node, position: null })), original.nodes.map(node => ({ ...node, position: null })));
    const workspace = await call('readWorkspace', project.sessionId);
    assert.deepEqual(workspace.shotOrder, [b.id, a.id]); assert.deepEqual(workspace.currentCut, [b.id, a.id]); assert.deepEqual(workspace.configs, state.configs);
    await expect(preview).toHaveCount(0);
    // Hold one background read at the applied graph, then save undo before releasing it.
    await app.evaluate(() => { globalThis.horizontalRefresh.holdNext = true; });
    // Resume uses the real refresh path without assuming the current idle polling interval.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => app.evaluate(() => globalThis.horizontalRefresh.held)).toBe(true);
    assert.deepEqual(await app.evaluate(() => globalThis.horizontalRefresh.graph), applied);
    await page.getByRole('button', { name: '撤销', exact: true }).click(); await savedGraph(original);
    await app.evaluate(() => globalThis.horizontalRefresh.release());
    await page.waitForTimeout(600); await savedGraph(original);
    await page.getByRole('button', { name: '重做', exact: true }).click(); await savedGraph(applied);
    stage = 'reload';
    await page.reload(); await openProduction(page); await savedGraph(applied);
    stage = 'partial layout and desktop bounds';
    await setScope('shot');
    await arrange('按制作关系整理'); await preview.getByRole('button', { name: '应用整理', exact: true }).click();
    await expect(preview).toHaveCount(0); await page.waitForTimeout(600);
    const partial = await call('getWorkflow', project.sessionId);
    assert.deepEqual(partial.nodes.filter(node => node.shotId !== a.id), applied.nodes.filter(node => node.shotId !== a.id));
    await setScope('all');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 812));
    await arrange('按制作关系整理');
    assert.equal(await preview.evaluate(element => element.scrollWidth > element.clientWidth), false);
    await page.screenshot({ path: path.join(out, 'horizontal-preview-1024.png') });
    await preview.getByRole('button', { name: '取消', exact: true }).click(); await savedGraph(partial);
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0); assert.equal((await call('listAgentRuns', project.sessionId)).length, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, out, checks: ['horizontal shots and same-kind chain', 'no overlap', 'read-only preview/cancel', 'apply/undo/redo/reload', 'delayed background read cannot overwrite saved undo', 'partial isolation', 'preserved bindings/edges/configs/story order/cut', '1024 desktop'] }));
  } catch (error) { console.error('Horizontal layout failure at:', stage); await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {}); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
