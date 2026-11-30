// Real Electron pointer gestures and local references; no model or generation requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-floating-reference-'));
  const shots = path.resolve('test-results/floating-agent/references'); await fs.mkdir(shots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const ball = page.locator('.dono-floating-launcher'), panel = page.locator('#dono-conversation');
  const input = page.getByRole('textbox', { name: '消息', exact: true }), cards = panel.locator('.agent-composer .agent-object-card');
  const heading = panel.getByRole('group', { name: '移动 Dono 浮窗', exact: true });
  const hint = page.locator('.dono-reference-drop-hint');
  const node = i => page.locator(`.react-flow__node[data-id="drop-node-${i}"] .production-node`);
  const center = async locator => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const move = p => page.mouse.move(p.x, p.y, { steps: 3 });
  const close = async () => { if (await panel.isVisible()) { await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible(); } };
  const blank = () => page.locator('.react-flow__pane').evaluate(pane => {
    const r = pane.getBoundingClientRect();
    for (const y of [r.top + 20, r.top + 70, r.bottom - 100]) for (const x of [r.right - 30, r.left + 30, r.left + r.width / 2]) {
      const hit = document.elementsFromPoint(x, y).find(el => !el.closest('#dono-conversation,.dono-floating-launcher,.dono-reference-drop-hint'));
      if (hit === pane) return { x, y };
    }
    throw new Error('No unobstructed blank point');
  });
  const start = async (source, point) => {
    const b = await source.boundingBox(); await page.mouse.move(b.x + (source === heading ? 100 : b.width / 2), b.y + (source === heading ? 25 : b.height / 2));
    await page.mouse.down(); await move(await blank()); await move(point);
  };
  const hover = async (i, source = ball) => {
    const point = await center(node(i)); await start(source, point);
    await expect(node(i)).toHaveAttribute('data-dono-reference-drop', 'true'); await expect(hint).toContainText(`引用节点 ${i}`);
    return point;
  };
  const release = async () => { await page.mouse.up(); await expect(hint).toHaveCount(0); await expect(page.locator('[data-dono-reference-drop]')).toHaveCount(0); };
  const snapshot = async name => { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive()); try { await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }); } finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()); } };
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1440, 900); w.webContents.setBackgroundThrottling(false); w.hide(); });
    await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
    const project = await call('createProject'), initial = await call('getWorkflow', project.sessionId);
    const graph = { nodes: Array.from({ length: 13 }, (_, index) => ({ ...initial.nodes[0], id: `drop-node-${index + 1}`, position: { x: index % 5 * 350, y: Math.floor(index / 5) * 260 }, data: { ...initial.nodes[0].data, label: `引用节点 ${index + 1}` } })), edges: [] };
    await call('writeWorkflow', project.sessionId, graph); await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '制作画布', exact: true }).click(); await expect(node(1)).toBeVisible();
    await input.fill('保留这段文字，帮我看看引用的节点');
    await node(2).getByRole('button', { name: '交给 Dono：引用节点 2', exact: true }).press('Enter'); await expect(cards).toHaveCount(1);
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    await expect.poll(async () => (await node(1).boundingBox()).x).toBeGreaterThan(0);
    stage = 'orb picks node without changing draft or previous reference';
    await hover(1); await expect(cards).toHaveCount(1); await release();
    await expect(ball).toHaveAttribute('data-phase', 'open'); await expect(ball).toBeHidden(); await expect(input).toBeFocused(); await expect(cards).toHaveCount(2);
    await expect(input).toHaveValue('保留这段文字，帮我看看引用的节点'); await expect(page.locator('.canvas-node-editor')).toHaveCount(0);
    await snapshot('two-node-references');
    stage = 'duplicate and window title drag';
    await close(); await hover(1); await release(); await expect(cards).toHaveCount(2);
    await hover(3, heading); await release(); await expect(cards).toHaveCount(3); await expect(panel).toBeVisible();
    stage = 'resize, passing nodes and blank drop do not reference';
    const resizeGrip = panel.getByRole('button', { name: '调整 Dono 浮窗大小', exact: true });
    await start(resizeGrip, await center(node(4))); await expect(hint).toHaveCount(0); await release(); await expect(cards).toHaveCount(3);
    await close(); await hover(5); await move(await blank()); await release(); await expect(ball).toBeVisible(); await expect(cards).toHaveCount(3);
    stage = 'cancel, Escape, blur and lost capture';
    for (const cancellation of ['pointercancel', 'Escape', 'blur', 'lostpointercapture']) {
      await hover(6);
      if (cancellation === 'Escape') await page.keyboard.press('Escape');
      else if (cancellation === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      else await ball.dispatchEvent(cancellation, { pointerId: 1 });
      await expect(hint).toHaveCount(0); await release(); await expect(cards).toHaveCount(3); await expect(ball).toBeVisible(); await expect(page.locator('.agent-workspace')).toHaveClass(/work-expanded/);
    }
    stage = 'window resize cancels orb drag and its visual state';
    await hover(6); await expect(ball).toHaveAttribute('data-dragging', 'true');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(hint).toHaveCount(0); await expect(ball).toHaveAttribute('data-dragging', 'false');
    await release(); await expect(cards).toHaveCount(3); await expect(ball).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await page.setViewportSize({ width: 1440, height: 900 });
    stage = 'inert node and occluding document';
    await node(6).evaluate(el => { el.inert = true; }); await start(ball, await center(node(6))); await expect(hint).toHaveCount(0); await release(); await expect(cards).toHaveCount(3); await node(6).evaluate(el => { el.inert = false; });
    const r = await node(6).boundingBox(); await page.evaluate(r => { const overlay = document.createElement('div'); overlay.id = 'floating-test-occluder'; overlay.style.cssText = `position:fixed;z-index:85;left:${r.x}px;top:${r.y}px;width:${r.width}px;height:${r.height}px;background:white`; document.body.append(overlay); }, r);
    await start(ball, await center(node(6))); await expect(hint).toHaveCount(0); await release(); await expect(cards).toHaveCount(3); await page.locator('#floating-test-occluder').evaluate(el => el.remove());
    stage = 'node deleted while dragging';
    await hover(6); await call('saveWorkflow', project.sessionId, { ...graph, nodes: graph.nodes.filter(n => n.id !== 'drop-node-6') }); await expect(node(6)).toHaveCount(0);
    await release(); await expect(cards).toHaveCount(3); await expect(ball).toBeVisible();
    await call('saveWorkflow', project.sessionId, graph); await expect(node(6)).toBeVisible();
    stage = 'existing twelve-reference limit and keyboard alternative';
    const references = graph.nodes.slice(0, 12).map(n => ({ kind: 'node', id: n.id, projectId: project.id }));
    await page.evaluate(payload => window.dispatchEvent(new CustomEvent('donocraft:reference-object', { detail: JSON.stringify(payload) })), { sessionId: project.sessionId, references }); await expect(cards).toHaveCount(12);
    await hover(13); await release(); await expect(cards).toHaveCount(12); await expect(panel).toContainText('最多引用 12');
    const inputWithinPanel = () => input.evaluate(el => { const p = document.getElementById('dono-conversation').getBoundingClientRect(); return [el, document.querySelector('#dono-conversation .agent-composer-footer')].every(item => { const r = item.getBoundingClientRect(); return r.top >= p.top && r.bottom <= p.bottom && r.left >= p.left && r.right <= p.right; }); });
    assert.ok(await inputWithinPanel(), 'twelve references and cap notice leave input inside floating window');
    await panel.getByRole('button', { name: '移除引用：引用节点 1', exact: true }).click();
    await node(13).getByRole('button', { name: '交给 Dono：引用节点 13', exact: true }).press('Enter'); await expect(cards).toHaveCount(12); await expect(cards.locator('[title="引用节点 13"]')).toHaveCount(1);
    stage = 'canvas zoom, desktop scaling and themes';
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await close(); await page.getByLabel('画布缩放', { exact: true }).selectOption(theme === 'dark' ? '50' : '25');
      if (theme === 'light') await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
      // Desktop zoom updates CSS bounds through ResizeObserver; finish that cancellation before starting a new drag.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await hover(13); await release(); await expect(cards).toHaveCount(12); await expect(input).toHaveValue('保留这段文字，帮我看看引用的节点'); assert.ok(await inputWithinPanel(), 'input remains visible with twelve references'); await snapshot(`${theme}-scaled-reference`);
    }
    const positions = nodes => nodes.map(n => [n.id, n.position]).sort(([a], [b]) => a.localeCompare(b));
    assert.deepEqual(positions((await call('getWorkflow', project.sessionId)).nodes), positions(graph.nodes));
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0); assert.equal((await call('listAgentRuns', project.sessionId)).length, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, checks: ['orb and title-bar node pickup', 'hover highlight and release-only reference', 'draft preservation and deduplication', 'resize/blank/cancel do not reference', 'occlusion/inert/deleted targets', 'existing limit, compact reference row and keyboard alternative', 'canvas/desktop zoom and dark/light', 'no node movement or automatic requests'], screenshots: shots }));
  } catch (error) { await snapshot('failure').catch(() => {}); console.error('Floating reference stage:', stage); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
