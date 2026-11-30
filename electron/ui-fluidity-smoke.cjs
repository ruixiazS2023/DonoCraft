// Real Electron, isolated local project and synthetic jobs. No model submission.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('./project-store.cjs');
const { openProduction, openNodeVersions } = require('./unified-smoke-navigation.cjs');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-fluidity-'));
  const out = path.resolve('test-results/ui-fluidity'); await fs.mkdir(out, { recursive: true });
  const label = process.env.DONOCRAFT_PERF_LABEL || 'current';
  const dragOnly = process.env.DONOCRAFT_PERF_DRAG_ONLY === '1';
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const timeDomain = process.env.DONOCRAFT_PERF_CPU_CLOCK === '1' ? 'threadTicks' : 'timeTicks';
  const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable', { timeDomain });
  if (dragOnly) await page.addInitScript(() => {
    window.dragBenchmarkClock = { serial: 0, lastPoll: 0 };
    for (const name of ['setInterval', 'setTimeout']) {
      const schedule = window[name].bind(window);
      window[name] = (callback, delay, ...args) => schedule(typeof callback === 'function' ? (...values) => {
        if ([1800, 6000, 15000].includes(delay)) {
          window.dragBenchmarkClock.serial++; window.dragBenchmarkClock.lastPoll = performance.now(); window.dragBenchmarkClock.interval = delay;
          if (window.fluiditySample?.active) window.fluiditySample.polls++;
        }
        return callback(...values);
      } : callback, delay, ...args);
    }
  });
  const countJSON = process.env.DONOCRAFT_PERF_JSON_COUNTS === '1';
  if (countJSON) await page.addInitScript(() => {
    const stringify = JSON.stringify;
    JSON.stringify = function(value, ...args) {
      const sample = window.fluiditySample;
      const graph = sample?.active && Array.isArray(value?.nodes) && Array.isArray(value?.edges);
      const start = graph ? performance.now() : 0;
      const result = stringify.call(JSON, value, ...args);
      if (graph) { sample.graphSerializations++; sample.graphSerializationMs += performance.now() - start; }
      return result;
    };
  });
  const withEdges = process.env.DONOCRAFT_PERF_EDGES === '1';
  const result = { label, timeDomain, countJSON, fixture: { nodes: 100, edges: withEdges ? 99 : 0 }, scenarios: [], errors, paidRequests: 0 };
  const measure = async (name, action) => {
    const before = (await cdp.send('Performance.getMetrics')).metrics;
    await page.evaluate(recordMouseEvents => {
      const sample = window.fluiditySample = { frames: [], longTasks: [], frame: 0, previous: performance.now(), active: true,
        moves: 0, transforms: [], polls: 0, graphSerializations: 0, graphSerializationMs: 0,
        pollIntervalMs: window.dragBenchmarkClock?.interval,
        pollPhaseMs: window.dragBenchmarkClock ? performance.now() - window.dragBenchmarkClock.lastPoll : null };
      sample.started = performance.now();
      sample.wheels = [];
      sample.wheel = event => sample.wheels.push({ delta: event.deltaY, time: event.timeStamp });
      window.addEventListener('wheel', sample.wheel, { capture: true, passive: true });
      const scroll = document.querySelector('.tasks-dialog[open] .dialog-body');
      sample.scrollStart = scroll?.scrollTop; sample.scrollMax = scroll?.scrollTop;
      sample.scroll = () => { sample.scrollMax = Math.max(sample.scrollMax, scroll.scrollTop); };
      scroll?.addEventListener('scroll', sample.scroll, { passive: true }); sample.scroller = scroll;
      sample.mouse = event => { sample.moves++; if (recordMouseEvents) (sample.mouseEvents ||= []).push({ x: event.clientX, y: event.clientY, buttons: event.buttons }); };
      // D3 stops the drag event at window capture; listen there before mouseDown.
      window.addEventListener('mousemove', sample.mouse, true);
      const node = document.querySelector('.react-flow__node[data-id="perf-44"]');
      sample.transform = node?.style.transform;
      sample.mutations = new MutationObserver(() => {
        if (node?.style.transform !== sample.transform) { sample.transform = node?.style.transform; sample.transforms.push(sample.transform); }
      });
      if (node) sample.mutations.observe(node, { attributes: true, attributeFilter: ['style'] });
      sample.observer = new PerformanceObserver(list => sample.longTasks.push(...list.getEntries().map(entry => entry.duration)));
      sample.observer.observe({ type: 'longtask', buffered: false });
      const tick = time => { sample.frames.push(time - sample.previous); sample.previous = time; sample.frame = requestAnimationFrame(tick); };
      sample.frame = requestAnimationFrame(tick);
    }, process.env.DONOCRAFT_PERF_MOUSE_EVENTS === '1');
    await action(); await page.waitForTimeout(100);
    const sample = await page.evaluate(() => {
      const s = window.fluiditySample; s.active = false; cancelAnimationFrame(s.frame); s.observer.disconnect(); s.mutations.disconnect();
      window.removeEventListener('mousemove', s.mouse, true);
      window.removeEventListener('wheel', s.wheel, true); s.scroller?.removeEventListener('scroll', s.scroll);
      return { frames: s.frames, longTasks: s.longTasks, elapsedMs: performance.now() - s.started, moves: s.moves,
        transformUpdates: s.transforms.length, polls: s.polls, pollPhaseMs: s.pollPhaseMs, pollIntervalMs: s.pollIntervalMs, focused: document.hasFocus(),
        graphSerializations: s.graphSerializations, graphSerializationMs: s.graphSerializationMs, mouseEvents: s.mouseEvents,
        wheels: s.wheels, scrollStart: s.scrollStart, scrollMax: s.scrollMax, scrollEnd: s.scroller?.scrollTop };
    });
    const after = (await cdp.send('Performance.getMetrics')).metrics;
    const delta = key => ((after.find(item => item.name === key)?.value || 0) - (before.find(item => item.name === key)?.value || 0)) * 1000;
    const sorted = sample.frames.slice(1).sort((a, b) => a - b);
    const metric = { name, frames: sorted.length, p95FrameMs: +sorted[Math.floor(sorted.length * .95)].toFixed(2), worstFrameMs: +Math.max(...sorted).toFixed(2), framesOver33Ms: sorted.filter(value => value > 33.4).length,
      longTasks: sample.longTasks.length, longestTaskMs: +Math.max(0, ...sample.longTasks).toFixed(2), scriptMs: +delta('ScriptDuration').toFixed(2), layoutMs: +delta('LayoutDuration').toFixed(2), styleMs: +delta('RecalcStyleDuration').toFixed(2) };
    if (dragOnly) Object.assign(metric, { elapsedMs: +sample.elapsedMs.toFixed(2), moves: sample.moves, transformUpdates: sample.transformUpdates,
      polls: sample.polls, pollIntervalMs: sample.pollIntervalMs, pollPhaseMs: +sample.pollPhaseMs.toFixed(2), focused: sample.focused });
    if (dragOnly) Object.assign(metric, { threadMs: +delta('ThreadTime').toFixed(2), taskMs: +delta('TaskDuration').toFixed(2) });
    if (countJSON) Object.assign(metric, { graphSerializations: sample.graphSerializations, graphSerializationMs: +sample.graphSerializationMs.toFixed(2) });
    if (process.env.DONOCRAFT_PERF_MOUSE_EVENTS === '1') metric.mouseEvents = sample.mouseEvents;
    if (name.startsWith('tasks-')) Object.assign(metric, { elapsedMs: +sample.elapsedMs.toFixed(2),
      wheels: sample.wheels.length, positiveWheels: sample.wheels.filter(v => v.delta > 0).length, negativeWheels: sample.wheels.filter(v => v.delta < 0).length,
      wheelDeltaSum: sample.wheels.reduce((a, b) => a + b.delta, 0), scrollStart: sample.scrollStart, scrollMax: sample.scrollMax, scrollEnd: sample.scrollEnd,
      wheelEventTimes: sample.wheels.map(event => +(event.time - sample.wheels[0].time).toFixed(2)) });
    if (process.env.DONOCRAFT_PERF_TASK_CADENCE) metric.wheelDeltaValues = sample.wheels.map(event => event.delta);
    result.scenarios.push(metric); console.log(JSON.stringify(metric));
    return metric;
  };
  const wheel = async (locator, count = 80, delta = 35) => {
    const box = await locator.boundingBox(); assert.ok(box);
    await page.mouse.move(box.x + box.width * .65, box.y + box.height * .5);
    for (let i = 0; i < count; i++) { await page.mouse.wheel(0, i < count / 2 ? delta : -delta); await page.waitForTimeout(16); }
  };
  const command = name => require('./unified-smoke-navigation.cjs').workspaceCommand(page, name);
  let stage = 'fixtures';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('provider-settings:agent-models');
      ipcMain.handle('provider-settings:agent-models', () => []);
    });
    await app.evaluate(({ BrowserWindow }, dragOnly) => {
      const w = BrowserWindow.getAllWindows()[0];
      if (dragOnly) w.setContentBounds({ x: 20, y: 60, width: 1280, height: 720 }); else w.setContentSize(1440, 900);
      // OS mouse motion can mix with CDP's virtual pointer during a drag.
      // Ignore native input only in this isolated fixture, as other smokes do.
      w.setIgnoreMouseEvents(true);
      w.webContents.setBackgroundThrottling(false); w.focus();
    }, dragOnly);
    const project = await call('createProject'), shot = await call('createShot', project.sessionId, { title: '流畅度夹具' });
    const original = await call('getWorkflow', project.sessionId), template = original.nodes.find(node => node.data.kind === 'video');
    const nodes = Array.from({ length: 100 }, (_, i) => ({ ...template, id: `perf-${i}`, position: { x: 60 + (i % 10) * 340, y: 60 + Math.floor(i / 10) * 240 }, data: { ...template.data, label: `镜头夹具 ${i + 1}` } }));
    if (withEdges) nodes[0].data = { ...original.nodes.find(node => node.data.kind === 'image').data, label: '连线来源夹具' };
    const edges = withEdges ? nodes.slice(1).map(node => ({ id: `perf-edge-${node.id.slice(5)}`, source: nodes[0].id, target: node.id,
      sourceHandle: 'image:out', targetHandle: 'video:in' })) : [];
    nodes[44].shotId = shot.id;
    await call('writeWorkflow', project.sessionId, { nodes, edges });
    const state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, activeShotId: shot.id, viewports: { all: { x: 0, y: 0, zoom: dragOnly ? .25 : .35 } } });
    const db = openDatabase(project.rootPath);
    try {
      const insert = db.prepare("INSERT INTO generation_jobs(id, project_id, shot_id, status, idempotency_key, input_json, source_type, error_message, created_at, updated_at) VALUES (?, ?, ?, 'failed', ?, ?, 'demo', '本地性能夹具', ?, ?)");
      for (let i = 0; i < 100; i++) { const id = randomUUID(), now = new Date().toISOString(); insert.run(id, project.id, shot.id, id, JSON.stringify({ kind: nodes[i].data.kind, shotId: shot.id, nodeId: nodes[i].id, shot: shot.shotNumber, script: '性能夹具', prompt: `性能夹具 ${i}`, aspectRatio: '16:9', durationSeconds: 3 }), now, now); }
    } finally { db.close(); }
    const models = Array.from({ length: 100 }, (_, i) => `fixture-model-${String(i).padStart(3, '0')}`);
    await call('saveProviderSettings', { agent: { providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', protocol: 'chat', model: models[0], models, apiKey: 'local-fixture-key' }, image: { providerId: 'local-demo' }, video: { providerId: 'local-demo' },
      profile: { id: 'fluidity-profile', name: '流畅度模型夹具', connection: { providerId: 'custom', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'local-fixture-key' } }, profileCapabilities: ['agent'] });
    await page.goto('donocraft://app/agent'); await openProduction(page);
    await page.locator('.agent-work-heading').getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(100); await page.waitForTimeout(1200);
    if (withEdges) {
      await page.getByRole('combobox', { name: '连线显示', exact: true }).selectOption('all');
      await expect(page.locator('.react-flow__edge')).toHaveCount(99);
    }
    if (dragOnly) {
      stage = 'controlled repeated drag';
      result.environment = await app.evaluate(({ BrowserWindow, screen }) => {
        const w = BrowserWindow.getAllWindows()[0];
        return { contentBounds: w.getContentBounds(), windowBounds: w.getBounds(), zoomFactor: w.webContents.getZoomFactor(),
          scaleFactor: screen.getDisplayMatching(w.getBounds()).scaleFactor, electron: process.versions.electron, nativeMouseIgnored: true };
      });
      result.viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio }));
      assert.equal(result.viewport.width, 1280); assert.equal(result.viewport.height, 720);
      assert.equal(result.environment.zoomFactor, 1);
      result.warmups = 2;
      const trials = Number(process.env.DONOCRAFT_PERF_TRIALS || 7);
      assert.ok(Number.isInteger(trials) && trials >= 1 && trials <= 30, 'trial count must be an integer from 1 to 30');
      const caption = page.locator('.react-flow__node[data-id="perf-44"] .node-caption');
      const edgePath = page.locator('.react-flow__edge[data-id="perf-edge-44"] .react-flow__edge-path');
      for (let trial = -result.warmups; trial < trials; trial++) {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
        await expect(page.getByRole('combobox', { name: '画布缩放', exact: true })).toHaveValue('25');
        const saved = await call('getWorkflow', project.sessionId);
        assert.deepEqual(saved.nodes.find(item => item.id === 'perf-44').position, nodes[44].position);
        const box = await caption.boundingBox(), pane = await page.locator('.react-flow__pane').boundingBox();
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        assert.ok(point.x > pane.x && point.x < pane.x + pane.width && point.y > pane.y && point.y < pane.y + pane.height);
        const previousPath = withEdges ? await edgePath.getAttribute('d') : null;
        await page.mouse.move(point.x, point.y);
        // Start every drag 150 ms after a real periodic poll. Do not suppress
        // polling; record its actual count instead of assuming equal workloads.
        const serial = await page.evaluate(() => window.dragBenchmarkClock.serial);
        await page.waitForFunction(serial => window.dragBenchmarkClock.serial > serial, serial);
        await page.waitForTimeout(150);
        if (process.env.DONOCRAFT_PERF_PROFILE === '1' && trial >= 0) {
          await cdp.send('Profiler.enable'); await cdp.send('Profiler.start');
        }
        const metric = await measure(trial < 0 ? `warmup-${trial + result.warmups + 1}` : `drag-${trial + 1}`, async () => {
          await page.mouse.down();
          for (let i = 1; i <= 65; i++) { await page.mouse.move(point.x + i, point.y + i / 3); await page.waitForTimeout(16); }
          await page.mouse.up();
        });
        metric.warmup = trial < 0;
        if (process.env.DONOCRAFT_PERF_PROFILE === '1' && trial >= 0) {
          const { profile } = await cdp.send('Profiler.stop'); metric.profiled = true;
          await fs.writeFile(path.join(out, `${label}-${trial + 1}.cpuprofile`), JSON.stringify(profile));
        }
        await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true })));
        const moved = (await call('getWorkflow', project.sessionId)).nodes.find(item => item.id === 'perf-44').position;
        // The 4px drag threshold establishes the anchor at move 4; the
        // remaining 61 moves travel 244 canvas units at 25% zoom.
        assert.equal(moved.x - nodes[44].position.x, 244);
        if (withEdges) await expect(edgePath).not.toHaveAttribute('d', previousPath);
        assert.equal(metric.moves, 65, 'each sample must deliver the same mouse moves');
        assert.equal(metric.polls, Math.floor((metric.pollPhaseMs + metric.elapsedMs) / metric.pollIntervalMs),
          'poll count matches the observed idle/active cadence');
        assert.equal(metric.focused, true);
        await page.getByRole('button', { name: '撤销', exact: true }).click();
        await expect.poll(async () => (await call('getWorkflow', project.sessionId)).nodes.find(item => item.id === 'perf-44').position).toEqual(nodes[44].position);
      }
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(out, `${label}.json`), JSON.stringify(result, null, 2));
      console.log(JSON.stringify({ passed: true, label, trials, paidRequests: 0 }));
      return;
    }
    stage = 'canvas gestures';
    await measure('idle-refresh-4s', () => page.waitForTimeout(4000));
    await measure('canvas-wheel-zoom', () => wheel(page.locator('.react-flow__pane'), 80, 12));
    await page.waitForTimeout(700);
    const viewport = (await call('readWorkspace', project.sessionId)).viewports.all;
    assert.equal(await page.getByRole('combobox', { name: '画布缩放', exact: true }).inputValue(), String(Math.round(viewport.zoom * 100)));
    const pane = await page.locator('.react-flow__pane').boundingBox();
    await measure('canvas-pan', async () => { const x = pane.x + 15, y = pane.y + 15; await page.mouse.move(x, y); await page.mouse.down(); for (let i = 0; i < 70; i++) { await page.mouse.move(x + Math.sin(i / 12) * 70, y + i / 2); await page.waitForTimeout(16); } await page.mouse.up(); });
    await page.getByRole('combobox', { name: '画布缩放', exact: true }).selectOption('100');
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    await page.getByRole('combobox', { name: '画布缩放', exact: true }).selectOption('25');
    const caption = page.locator('.react-flow__node[data-id="perf-44"] .node-caption'); await caption.scrollIntoViewIfNeeded();
    const captionBox = await caption.boundingBox();
    const edgePath = page.locator('.react-flow__edge[data-id="perf-edge-44"] .react-flow__edge-path');
    const previousPath = withEdges ? await edgePath.getAttribute('d') : undefined;
    await measure('canvas-node-drag', async () => { const x = captionBox.x + captionBox.width - 10, y = captionBox.y + 6; await page.mouse.move(x, y); await page.mouse.down(); for (let i = 0; i < 65; i++) { await page.mouse.move(x + i, y + i / 3); await page.waitForTimeout(16); } await page.mouse.up(); });
    await page.waitForTimeout(700);
    const draggedPosition = (await call('getWorkflow', project.sessionId)).nodes.find(node => node.id === 'perf-44').position;
    assert.notDeepEqual(draggedPosition, nodes[44].position);
    if (withEdges) {
      await expect(edgePath).not.toHaveAttribute('d', previousPath);
      assert.deepEqual((await call('getWorkflow', project.sessionId)).edges, edges, 'dragging preserves saved connections');
    }
    if (label !== 'before') {
      await page.getByRole('button', { name: '撤销', exact: true }).click(); await page.waitForTimeout(700);
      assert.deepEqual((await call('getWorkflow', project.sessionId)).nodes.find(node => node.id === 'perf-44').position, nodes[44].position);
      await page.getByRole('button', { name: '重做', exact: true }).click(); await page.waitForTimeout(700);
      assert.deepEqual((await call('getWorkflow', project.sessionId)).nodes.find(node => node.id === 'perf-44').position, draggedPosition);
    }
    await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    stage = 'settings and dropdown scrolling';
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
    await settings.getByRole('tab', { name: '模型服务', exact: true }).click();
    await settings.getByRole('button', { name: '编辑流畅度模型夹具', exact: true }).click();
    await expect(settings.locator('.model-selected-list > div')).toHaveCount(100);
    const scroll = page.locator('.global-settings-content');
    await measure('model-settings-wheel', () => wheel(scroll, 100, 80));
    await settings.locator('#connection-provider').click();
    await expect(settings.locator('.provider-options')).toBeVisible();
    await measure('supplier-dropdown-wheel', () => wheel(settings.locator('.provider-options'), 80, 18));
    await page.keyboard.press('Escape'); await expect(settings.locator('#connection-provider')).toBeFocused();
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    stage = 'tasks and generation form scrolling';
    await command('任务中心');
    const tasks = page.getByRole('dialog', { name: '任务中心', exact: true });
    await expect(tasks.locator('article')).toHaveCount(50);
    await expect(tasks.getByRole('group', { name: '列表分页' })).toContainText('1–50 / 100');
    await tasks.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(tasks.locator('article')).toHaveCount(50);
    await expect(tasks.getByRole('group', { name: '列表分页' })).toContainText('51–100 / 100');
    await tasks.getByRole('button', { name: '上一页', exact: true }).click();
    result.environment = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]; return { contentBounds: w.getContentBounds(), zoomFactor: w.webContents.getZoomFactor(), nativeMouseIgnored: true, electron: process.versions.electron };
    });
    result.viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio }));
    await tasks.locator('.dialog-body').evaluate(element => { element.scrollTop = 0; });
    await page.waitForTimeout(300);
    const traceTasks = process.env.DONOCRAFT_PERF_TASK_TRACE === '1';
    const taskCadenceMs = Number(process.env.DONOCRAFT_PERF_TASK_CADENCE || 0);
    assert.ok(taskCadenceMs === 0 || (Number.isInteger(taskCadenceMs) && taskCadenceMs >= 8 && taskCadenceMs <= 100));
    result.taskCadenceMs = taskCadenceMs;
    const taskWheel = async () => {
      if (!taskCadenceMs) return wheel(tasks.locator('.dialog-body'), 80, 65);
      const box = await tasks.locator('.dialog-body').boundingBox();
      const x = box.x + box.width * .65, y = box.y + box.height * .5;
      await page.mouse.move(x, y);
      const started = performance.now(), pending = [];
      for (let i = 0; i < 80; i++) {
        await new Promise(resolve => setTimeout(resolve, Math.max(0, started + i * taskCadenceMs - performance.now())));
        // Keep the sender's cadence independent of Chromium's wheel acknowledgement.
        pending.push(cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: i < 40 ? 65 : -65 }));
      }
      await Promise.all(pending);
    };
    if (traceTasks) await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.animations', transferMode: 'ReturnAsStream' });
    await measure('tasks-wheel', taskWheel);
    const taskTrials = Number(process.env.DONOCRAFT_PERF_TASK_TRIALS || 1);
    assert.ok(Number.isInteger(taskTrials) && taskTrials >= 1 && taskTrials <= 10);
    for (let trial = 1; trial < taskTrials; trial++) {
      await tasks.locator('.dialog-body').evaluate(element => { element.scrollTop = 0; });
      await page.waitForTimeout(300);
      await measure(`tasks-wheel-${trial + 1}`, taskWheel);
    }
    const variants = {
      baseline: '.tasks-dialog .task-summary { transition: background-color var(--wb-motion), border-color var(--wb-motion), color var(--wb-motion); }',
      'summary-no-transition': '.tasks-dialog .task-summary { transition: none; }',
    };
    for (const variant of (process.env.DONOCRAFT_PERF_TASK_VARIANTS || '').split(',').filter(Boolean)) {
      assert.ok(Object.hasOwn(variants, variant));
      const style = await page.addStyleTag({ content: variants[variant] });
      for (let trial = 1; trial <= taskTrials; trial++) {
        await tasks.locator('.dialog-body').evaluate(element => { element.scrollTop = 0; });
        await page.waitForTimeout(300);
        await measure(`tasks-${variant}-${trial}`, taskWheel);
      }
      await style.evaluate(element => element.remove());
    }
    if (traceTasks) {
      const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end'); const { stream } = await complete;
      let data = '', part;
      do { part = await cdp.send('IO.read', { handle: stream }); data += part.base64Encoded ? Buffer.from(part.data, 'base64').toString() : part.data; } while (!part.eof);
      await cdp.send('IO.close', { handle: stream });
      await fs.writeFile(path.join(out, `${label}-tasks.trace.json`), data);
    }
    if (process.env.DONOCRAFT_PERF_TASK_ONLY === '1') {
      for (const metric of result.scenarios.filter(item => item.name.startsWith('tasks-'))) {
        assert.equal(metric.wheels, 80); assert.equal(metric.positiveWheels, 40); assert.equal(metric.negativeWheels, 40);
        assert.equal(metric.wheelDeltaSum, 0); assert.equal(metric.scrollStart, 0); assert.equal(metric.scrollEnd, 0); assert.equal(metric.scrollMax, 2600);
      }
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(out, `${label}.json`), JSON.stringify(result, null, 2));
      console.log(JSON.stringify({ passed: true, label, scope: 'task-scroll', paidRequests: 0 })); return;
    }
    await tasks.getByRole('button', { name: '关闭', exact: true }).click();
    await page.locator('.react-flow__controls-fitview').click();
    await caption.dblclick();
    await page.getByRole('region', { name: '镜头制作', exact: true }).getByRole('tab', { name: '生成', exact: true }).click();
    await measure('generation-form-wheel', () => wheel(page.locator('.shot-workspace-content'), 80, 60));
    if (label !== 'before') {
      stage = 'scroll and persistence regressions';
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      await settings.getByRole('tab', { name: '模型服务', exact: true }).click();
      await settings.getByRole('button', { name: '编辑流畅度模型夹具', exact: true }).click();
      await settings.locator('#connection-provider').click();
      const menu = settings.locator('.provider-options');
      await menu.evaluate(list => { list.scrollTop = list.children[3].offsetTop + 22; });
      const top = await menu.evaluate(list => list.scrollTop), box = await menu.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + 10);
      await page.waitForTimeout(2200);
      assert.equal(await menu.evaluate(list => list.scrollTop), top, 'hover and unchanged poll must not reset wheel position');
      const outerTop = await scroll.evaluate(list => list.scrollTop);
      await expect(menu.locator('#provider-option-local-demo')).toHaveCount(0);
      const lastProvider = await menu.getByRole('option').last().getAttribute('id');
      await page.keyboard.press('End');
      await expect(menu).toHaveAttribute('aria-activedescendant', lastProvider);
      assert.equal(await scroll.evaluate(list => list.scrollTop), outerTop, 'keyboard reveal scrolls only the dropdown');
      await page.keyboard.press('Home'); await page.keyboard.press('Escape');
      await expect(settings.locator('#connection-provider')).toBeFocused();
      await page.getByRole('button', { name: '关闭设置', exact: true }).click();
      await page.reload(); await openProduction(page);
      assert.deepEqual((await call('getWorkflow', project.sessionId)).nodes.find(node => node.id === 'perf-44').position, draggedPosition);
      const job = (await call('listJobs', project.sessionId)).jobs.find(job => job.nodeId === 'perf-44');
      const updateDb = openDatabase(project.rootPath);
      try { updateDb.prepare("UPDATE generation_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?").run(new Date().toISOString(), job.id); }
      finally { updateDb.close(); }
      await expect(caption.locator('..')).toContainText('已取消', { timeout: 10000 });
      await openNodeVersions(page.locator('.react-flow__node[data-id="perf-44"]'));
      const candidate = page.locator('.react-flow__node[data-id="perf-44"] .canvas-candidates');
      await expect(candidate.getByRole('button')).toContainText('已取消', { timeout: 10000 });
      await expect(candidate.getByRole('button')).toBeDisabled();
      stage = 'cached content editing and shot binding';
      await page.locator('.react-flow__controls-fitview').click();
      const node = page.locator('.react-flow__node[data-id="perf-44"]');
      // The drag fixture deliberately overlaps its neighbour. Use the card's
      // keyboard entry so the editing regression does not depend on stacking.
      await node.locator('.production-node').focus();
      await node.locator('.production-node').press('Enter');
      const editor = node.locator('.canvas-node-editor');
      const prompt = '缓存验证：修改提示词后，卡片与持久化配置立即更新';
      await editor.getByLabel('节点提示词', { exact: true }).fill(prompt);
      await editor.getByRole('button', { name: '收起编辑', exact: true }).click();
      await expect(node.locator('.node-brief p')).toHaveText(prompt);
      await expect.poll(async () => (await call('readWorkspace', project.sessionId)).configs['perf-44']?.prompt).toBe(prompt);
      await node.locator('.production-node').focus();
      await node.locator('.production-node').press('Enter');
      await editor.getByLabel('节点所属镜头', { exact: true }).selectOption('');
      await expect(editor.getByRole('button', { name: '运行当前节点', exact: true })).toBeDisabled();
      await expect.poll(async () => (await call('getWorkflow', project.sessionId)).nodes.find(item => item.id === 'perf-44').shotId).toBe(null);
      await expect(editor.getByLabel('节点提示词', { exact: true })).toHaveValue(prompt);
      await editor.getByLabel('节点所属镜头', { exact: true }).selectOption(shot.id);
      await expect(editor.getByRole('button', { name: '运行当前节点', exact: true })).toBeEnabled();
      await expect.poll(async () => (await call('getWorkflow', project.sessionId)).nodes.find(item => item.id === 'perf-44').shotId).toBe(shot.id);
      await page.reload(); await openProduction(page);
      await expect(node.locator('.node-brief p')).toHaveText(prompt);
      stage = 'external updates and save merge';
      const remoteBase = await call('readWorkspace', project.sessionId);
      const remotePrompt = '外部配置修改仍需使缓存失效';
      await call('writeWorkspace', project.sessionId, { ...remoteBase, configs: { ...remoteBase.configs,
        'perf-44': { ...remoteBase.configs['perf-44'], prompt: remotePrompt } } }, remoteBase);
      await expect(node.locator('.node-brief p')).toHaveText(remotePrompt, { timeout: 10000 });
      const mergeBase = await call('readWorkspace', project.sessionId);
      await node.locator('.production-node').focus(); await node.locator('.production-node').press('Enter');
      const localPrompt = '本地编辑与外部说明都要保留';
      await editor.getByLabel('节点提示词', { exact: true }).fill(localPrompt);
      await call('writeWorkspace', project.sessionId, { ...mergeBase,
        reviewNotes: { ...mergeBase.reviewNotes, [shot.id]: '外部新增说明' } }, mergeBase);
      await expect.poll(async () => {
        const saved = await call('readWorkspace', project.sessionId);
        return [saved.configs['perf-44']?.prompt, saved.reviewNotes[shot.id]];
      }).toEqual([localPrompt, '外部新增说明']);
      await page.reload(); await openProduction(page);
      await expect(node.locator('.node-brief p')).toHaveText(localPrompt);
      stage = 'late graph read after workspace-only save';
      await page.waitForTimeout(700);
      const stableTransform = await node.getAttribute('style');
      const stableGraph = await call('getWorkflow', project.sessionId);
      // Hold one periodic IPC response while a workspace-only save receives the
      // current graph. Equal graph references must not let this older read win.
      await app.evaluate(({ ipcMain }, { storePath, project, graph }) => {
        const { workflowState } = process.getBuiltinModule('module').createRequire(storePath)(storePath);
        globalThis.fluidityHeldRead = { calls: 0, release: null };
        ipcMain.removeHandler('workflow:get');
        ipcMain.handle('workflow:get', (_event, sessionId) => {
          if (sessionId !== project.sessionId) throw new Error('Unexpected fixture session');
          if (++globalThis.fluidityHeldRead.calls === 1) {
            const stale = { ...graph, nodes: graph.nodes.map(item => item.id === 'perf-44'
              ? { ...item, position: { x: item.position.x + 90, y: item.position.y + 90 } } : item) };
            return new Promise(resolve => { globalThis.fluidityHeldRead.release = () => resolve(stale); });
          }
          return workflowState(project);
        });
      }, { storePath: path.join(__dirname, 'project-store.cjs'), project, graph: stableGraph });
      await expect.poll(() => app.evaluate(() => Boolean(globalThis.fluidityHeldRead.release)), { timeout: 10000 }).toBe(true);
      const zoomControl = page.getByRole('combobox', { name: '画布缩放', exact: true });
      const nextZoom = await zoomControl.inputValue() === '50' ? '100' : '50';
      await zoomControl.selectOption(nextZoom);
      await expect.poll(async () => (await call('readWorkspace', project.sessionId)).viewports.all.zoom).toBe(Number(nextZoom) / 100);
      await app.evaluate(() => {
        if (globalThis.fluidityHeldRead.calls !== 1) throw new Error('Race fixture overlapped another refresh');
        globalThis.fluidityHeldRead.release();
      });
      await page.waitForTimeout(350);
      await expect(node).toHaveAttribute('style', stableTransform);
      assert.deepEqual(await call('getWorkflow', project.sessionId), stableGraph, 'late read cannot overwrite the saved graph');
      if (withEdges) {
        stage = 'shot topology and external connection updates';
        await page.getByRole('combobox', { name: '流程范围', exact: true }).selectOption('shot');
        await expect(page.locator('.react-flow__node')).toHaveCount(2);
        await expect(page.locator('.react-flow__edge')).toHaveCount(1);
        await expect.poll(async () => (await call('readWorkspace', project.sessionId)).scope).toBe('shot');
        const currentGraph = await call('getWorkflow', project.sessionId);
        const rebound = { ...currentGraph, nodes: currentGraph.nodes.map(item => item.id === 'perf-45' ? { ...item, shotId: shot.id } : item) };
        await call('writeWorkflow', project.sessionId, rebound);
        await expect(page.locator('.react-flow__node')).toHaveCount(3, { timeout: 10000 });
        await expect(page.locator('.react-flow__edge')).toHaveCount(2);
        await call('writeWorkflow', project.sessionId, { ...rebound, nodes: currentGraph.nodes,
          edges: rebound.edges.filter(edge => edge.target !== 'perf-44') });
        await expect(page.locator('.react-flow__node')).toHaveCount(1, { timeout: 10000 });
        await expect(page.locator('.react-flow__edge')).toHaveCount(0);
      }
    }
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 100);
    assert.equal((await call('listAgentRuns', project.sessionId)).length, 0);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(out, `${label}-desktop.png`) });
    await fs.writeFile(path.join(out, `${label}.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ passed: true, label, out, paidRequests: 0 }));
  } catch (error) {
    result.failure = { stage, message: error.message };
    await fs.writeFile(path.join(out, `${label}.json`), JSON.stringify(result, null, 2)).catch(() => {});
    await page.screenshot({ path: path.join(out, `${label}-failure.png`) }).catch(() => {}); console.error('Fluidity failure at:', stage); throw error;
  }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
