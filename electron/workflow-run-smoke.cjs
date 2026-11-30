const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { openDatabase, createShot, workflowState, saveWorkflow } = require("./project-store.cjs");
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-workflow-run-ui-"));
  const screenshots = path.resolve(process.env.DONOCRAFT_SCREENSHOTS || "test-results/workflow-run");
  await fs.mkdir(screenshots, { recursive: true });
  await fs.mkdir(path.join(root, "delivery"));
  const app = await _electron.launch({
    args: [path.join(__dirname, "workspace-smoke-bootstrap.cjs")],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(
    async ({ method, args }) => window.donocraftDesktop[method](...args),
    { method, args },
  );
  const snapshot = async (name, width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(860, 600);
      window.setContentSize(size.width, size.height);
    }, { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight }))).toEqual({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, `${name}: horizontal overflow`);
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
  };
  let stage = "create project";
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge("createProject");
    assert.ok(project?.sessionId);
    await page.goto("donocraft://app/agent"); await openProduction(page, 'shot');
    await expect(page.getByRole('region', { name: '分镜板', exact: true })).toBeVisible();
    await bridge("getWorkflow", project.sessionId);

    stage = "seed waiting review";
    const runId = randomUUID();
    const now = new Date().toISOString();
    const shot = createShot(project, { title: '冻结镜头' });
    const imported = await new (require('./asset-reference-library.cjs').AssetReferenceLibrary)(project)
      .importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference' }, { shotId: shot.id });
    assert.equal(imported.failures.length, 0);
    const configs = Object.fromEntries(['image', 'video'].map(kind => [`${shot.id}:${kind}`, {
      id: `${shot.id}:${kind}`, shotId: shot.id, kind, name: `${kind} 配置`, prompt: `${kind} 测试提示词`,
      model: '', aspectRatio: '16:9', durationSeconds: 8, seed: '', parentJobId: null, changeNote: '', revision: 0,
    }]));
    writeWorkspace(project, { ...readWorkspace(project), script: '冻结剧本', configs });
    const graph = workflowState(project);
    saveWorkflow(project, { ...graph, nodes: graph.nodes.map(node => ({ ...node, shotId: shot.id,
      data: { ...node.data, configId: node.data.kind === 'review' ? null : `${shot.id}:${node.data.kind}` } })) });
    const queue = new JobQueue(project), runner = new WorkflowRunner(project, queue);
    let preview;
    try { preview = runner.preview({ scope: 'all' }); } finally { runner.stop(); queue.stop(); }
    const nodes = preview.snapshot.nodes;
    const imageOutput = {
      artifactId: randomUUID(), jobId: randomUUID(), kind: "image", mimeType: "image/png",
      width: 1280, height: 720, duration: 0, sizeBytes: 2048, sha256: "a".repeat(64),
    };
    const videoOutput = {
      artifactId: randomUUID(), jobId: randomUUID(), kind: "video", mimeType: "video/mp4",
      width: 1280, height: 720, duration: 8, sizeBytes: 4096, sha256: "b".repeat(64),
    };
    const mediaInput = (output, sourceNodeId, sourcePort, targetPort) => ({ ...output, sourceNodeId, sourcePort, targetPort });
    const db = openDatabase(project.rootPath);
    try {
      db.transaction(() => {
        db.prepare(`INSERT INTO workflow_runs
          (id, project_id, scope, status, snapshot_json, workspace_revision, created_at, updated_at)
          VALUES (?, ?, 'all', 'waiting_review', ?, 17, ?, ?)`).run(
          runId,
          project.id,
          JSON.stringify(preview.snapshot),
          now,
          now,
        );
        const insert = db.prepare(`INSERT INTO workflow_run_nodes
          (run_id, node_id, node_snapshot_json, input_snapshot_json, output_artifact_id, output_json,
            status, attempt_count, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        insert.run(runId, "image-1", JSON.stringify(nodes.find(node => node.id === 'image-1')), JSON.stringify(preview.inputs.get('image-1')), imageOutput.artifactId, JSON.stringify(imageOutput), "succeeded", 1, now);
        insert.run(runId, "video-1", JSON.stringify(nodes.find(node => node.id === 'video-1')), JSON.stringify({ ...preview.inputs.get('video-1'), mediaInputs: [mediaInput(imageOutput, "image-1", "image:out", "video:in")] }), videoOutput.artifactId, JSON.stringify(videoOutput), "succeeded", 1, now);
        insert.run(runId, "review-1", JSON.stringify(nodes.find(node => node.id === 'review-1')), JSON.stringify({ kind: "review", workspaceRevision: preview.snapshot.workspaceRevision, mediaInputs: [mediaInput(videoOutput, "video-1", "video:out", "review:in")] }), null, null, "waiting_review", 0, now);
      })();
    } finally {
      db.close();
    }

    stage = "review controls";
    await page.goto("donocraft://app/agent"); await openProduction(page, 'canvas');
    const panel = page.getByRole("region", { name: "流程待处理" });
    await expect(panel).toBeVisible();
    await expect(page.locator('.workflow-run-panel, .workflow-run-nodes')).toHaveCount(0);
    await expect(panel.getByText(/^人工审核\s*·\s*镜头审核$/)).toBeVisible();
    const approve = panel.getByRole("button", { name: "审核通过", exact: true });
    const reject = panel.getByRole("button", { name: "退回修改", exact: true });
    for (const control of [approve, reject]) {
      const box = await control.boundingBox();
      assert.ok(box && box.height >= 44, "review controls use a 44px target");
    }
    await snapshot("review-desktop", 1440, 900);
    assert.ok(await panel.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [...element.querySelectorAll(".workflow-review-actions button")].every((button) => {
        const box = button.getBoundingClientRect();
        return box.top >= bounds.top && box.bottom <= bounds.bottom && box.left >= bounds.left && box.right <= bounds.right;
      });
    }), "desktop review actions remain inside the visible run panel");
    await snapshot("review-compact", 980, 680);
    assert.ok(await panel.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [...element.querySelectorAll(".workflow-review-actions button")].every((button) => {
        const box = button.getBoundingClientRect();
        return box.top >= bounds.top && box.bottom <= bounds.bottom && box.left >= bounds.left && box.right <= bounds.right;
      });
    }), "compact review actions remain inside the visible run panel");
    await snapshot("review-compact-desktop", 980, 844);
    assert.ok(await panel.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [...element.querySelectorAll(".workflow-review-actions button")].every((button) => {
        const box = button.getBoundingClientRect();
        return box.top >= bounds.top && box.bottom <= bounds.bottom && box.left >= bounds.left && box.right <= bounds.right;
      });
    }), "compact-desktop review actions remain inside the visible run panel");

    stage = "review validation and recovery";
    await reject.click();
    await expect(page.locator(".workbench-error")).toContainText("退回流程时需要填写修改要求");
    await page.getByRole("button", { name: "关闭消息" }).click();
    await panel.getByLabel(/审核说明/).fill("保持人物服装连续，并修正最后一帧闪烁");
    await reject.click();
    await expect(panel.getByLabel(/审核说明/)).toHaveCount(0);
    const resume = page.getByRole('button').and(page.getByTitle('从冻结输入恢复流程', { exact: true }));
    await expect(resume).toBeVisible();
    assert.ok((await resume.boundingBox()).height >= 30, 'resume remains a full desktop toolbar button');
    assert.ok(await resume.evaluate(button => {
      const bounds = button.closest('.canvas-commandbar').getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return box.top >= bounds.top && box.bottom <= bounds.bottom && box.left >= bounds.left && box.right <= bounds.right;
    }), 'resume stays inside the visible canvas toolbar');
    await resume.click();
    await expect(approve).toBeVisible();
    await approve.click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('.production-canvas > .react-flow')).toBeVisible();
    await snapshot('completed-desktop', 1440, 900);

    stage = "detached work disclosure";
    const stoppedRunId = randomUUID();
    const stoppedAt = new Date(Date.now() + 1000).toISOString();
    const stoppedDb = openDatabase(project.rootPath);
    try {
      stoppedDb.transaction(() => {
        stoppedDb.prepare(`INSERT INTO workflow_runs
          (id, project_id, scope, status, snapshot_json, workspace_revision, error_message, created_at, updated_at, completed_at)
          VALUES (?, ?, 'all', 'stopped', ?, 18, ?, ?, ?, ?)`).run(
          stoppedRunId,
          project.id,
          JSON.stringify({ version: 1, workspaceRevision: 18, nodes: nodes.filter(node => node.id === 'video-1'), edges: [] }),
          "流程已停止；已提交的生成任务会独立继续",
          stoppedAt,
          stoppedAt,
          stoppedAt,
        );
        stoppedDb.prepare(`INSERT INTO workflow_run_nodes
          (run_id, node_id, node_snapshot_json, input_snapshot_json, status, attempt_count, error_message, updated_at)
          VALUES (?, 'video-1', ?, ?, 'detached', 1, ?, ?)`).run(
          stoppedRunId,
          JSON.stringify(nodes.find(node => node.id === 'video-1')),
          JSON.stringify({ kind: "video", mediaInputs: [] }),
          "流程已停止；生成任务独立继续，请在任务面板核对",
          stoppedAt,
        );
      })();
    } finally {
      stoppedDb.close();
    }
    await page.reload();
    await expect(panel).toContainText('已提交的生成任务会独立继续');
    await expect(resume).toBeVisible();
    await snapshot("detached-desktop", 1440, 900);
    assert.deepEqual(errors, []);
    console.log("Workflow run UI smoke passed:", JSON.stringify({ screenshots }));
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, "failure.png") }).catch(() => {});
    console.error(`Workflow run UI smoke failed at: ${stage}`);
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
