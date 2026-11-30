const { app, dialog } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = process.env.DONOCRAFT_DESKTOP_SMOKE_ROOT;
if (!root) throw new Error('请通过 npm run desktop:asset-smoke 启动');
const documents = path.join(root, "Documents");
fs.mkdirSync(documents, { recursive: true });
const source = path.join(root, "reference.png");
fs.copyFileSync(path.join(__dirname, "fixtures", "reference.png"), source);
app.setPath("userData", path.join(root, "profile"));
app.setPath("documents", documents);
let projectNumber = 0;
let stage = "等待窗口";
let selectedFiles = [source];
let cancelImport = false;
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(documents, "DonoCraftProjects", `project-${++projectNumber}`) });
dialog.showOpenDialog = async (_window, options) => {
  assert.match(options.title, /参考图|导入图片/);
  if (["导入图片", "选择参考图片"].includes(options.title)) assert.ok(options.properties.includes("multiSelections"));
  else assert.equal(options.properties.includes("multiSelections"), false);
  return { canceled: cancelImport, filePaths: cancelImport ? [] : selectedFiles };
};

const timeout = setTimeout(() => { console.error(`Asset reference UI smoke timed out: ${stage}`); app.exit(1); }, 30000);
app.once("browser-window-created", (_event, window) => {
  window.webContents.once("did-finish-load", async () => {
    const evaluate = (code) => window.webContents.executeJavaScript(code);
    const waitFor = async (expression) => {
      for (let index = 0; index < 180; index++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error(`Condition failed: ${expression}`);
    };
    const click = (label) => evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
    try {
      stage = "加载工作台";
      await window.loadURL("donocraft://app/agent");
      await waitFor(`document.querySelector('.workbench-header')`);
      stage = "创建项目";
      await evaluate(`window.donocraftDesktop.createProject()`);
      await waitFor(`document.querySelector('.local-project-picker-trigger')?.innerText.includes('project')`);
      stage = "建立镜头";
      await evaluate(`(async () => { const project = await window.donocraftDesktop.getActiveProject(); await window.donocraftDesktop.createShot(project.sessionId, { title: '雨夜站台' }); })()`);
      const reload = new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
      window.webContents.reload();
      await reload;
      await waitFor(`document.querySelector('button[aria-label="分镜板"]')`);
      await evaluate(`document.querySelector('button[aria-label="分镜板"]').click()`);
      await waitFor(`document.querySelector('.storyboard-open-production')`);
      await evaluate(`document.querySelector('.storyboard-open-production').click()`);
      await waitFor(`[...document.querySelectorAll('.shot-workspace-tabs [role="tab"]')].some(button => button.textContent.trim() === '生成')`);
      await evaluate(`[...document.querySelectorAll('.shot-workspace-tabs [role="tab"]')].find(button => button.textContent.trim() === '生成').click()`);
      await waitFor(`document.querySelector('.reference-images button')`);
      stage = "导入参考图";
      await click("选择图片");
      await waitFor(`document.querySelector('.reference-image-list img')?.complete && document.querySelector('.reference-image-list img')?.naturalWidth > 0`);

      stage = "验证预览协议";
      const result = await evaluate(`(async () => {
        const project = await window.donocraftDesktop.getActiveProject();
        const shot = (await window.donocraftDesktop.listShots(project.sessionId))[0];
        const state = await window.donocraftDesktop.getContinuityState(project.sessionId, shot.id, 'assets');
        const reference = state.references[0];
        const image = document.querySelector('.reference-image-list img');
        const head = await fetch(reference.image.previewUrl, { method: 'HEAD' });
        const get = await fetch(reference.image.previewUrl);
        const denied = await fetch(reference.image.previewUrl, { method: 'POST' });
        return {
          project,
          versionId: reference.versionId,
          previewUrl: reference.image.previewUrl,
          version: reference.version,
          imageMetadata: reference.image,
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
          headStatus: head.status,
          headLength: head.headers.get('content-length'),
          getStatus: get.status,
          getBytes: (await get.arrayBuffer()).byteLength,
          deniedStatus: denied.status,
          leaksSourcePath: JSON.stringify(state).includes(${JSON.stringify(root)}),
          acceptsRendererPath: typeof window.donocraftDesktop.importAssetReferencePath === 'function'
        };
      })()`);
      assert.equal(result.version, 1);
      assert.equal(result.imageMetadata.width, 1920);
      assert.equal(result.imageMetadata.height, 1080);
      assert.equal(result.naturalWidth, 1920);
      assert.equal(result.naturalHeight, 1080);
      assert.equal(result.headStatus, 200);
      assert.equal(Number(result.headLength), result.imageMetadata.sizeBytes);
      assert.equal(result.getStatus, 200);
      assert.equal(result.getBytes, result.imageMetadata.sizeBytes);
      assert.equal(result.deniedStatus, 405);
      assert.equal(result.leaksSourcePath, false);
      assert.equal(result.acceptsRendererPath, false);
      assert.ok(fs.existsSync(source));

      if (process.env.VCRAFT_ASSET_SMOKE_SCREENSHOT) {
        if (process.env.VCRAFT_SMOKE_NARROW === "1") {
          window.setMinimumSize(860, 600);
          window.setContentSize(980, 844);
          await evaluate(`document.querySelector('.reference-images').scrollIntoView({ block: 'center' })`);
        }
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(await evaluate(`document.documentElement.scrollWidth > document.documentElement.clientWidth`), false);
        fs.writeFileSync(process.env.VCRAFT_ASSET_SMOKE_SCREENSHOT, (await window.webContents.capturePage()).toPNG());
      }

      stage = "验证批量导入与取消";
      cancelImport = true;
      assert.equal(await evaluate(`(async () => {
        const project = await window.donocraftDesktop.getActiveProject();
        return window.donocraftDesktop.importAssets(project.sessionId, { type: 'scene' });
      })()`), null);
      cancelImport = false;
      const secondImage = path.join(root, "scene.png");
      const brokenImage = path.join(root, "broken.png");
      fs.copyFileSync(source, secondImage);
      fs.writeFileSync(brokenImage, "broken image");
      selectedFiles = [source, brokenImage, secondImage];
      const batch = await evaluate(`(async () => {
        const project = await window.donocraftDesktop.getActiveProject();
        return window.donocraftDesktop.importAssets(project.sessionId, { type: 'scene' });
      })()`);
      assert.equal(batch.assets.length, 2);
      assert.deepEqual(batch.assets.map(asset => asset.fileName), ["reference.png", "scene.png"]);
      assert.equal(batch.failures.length, 1);
      assert.equal(JSON.stringify(batch).includes(root), false);
      assert.ok(batch.assets.every(asset => asset.versionCount === 1 && asset.latestVersion.image.previewUrl));
      selectedFiles = [source];
      const named = await evaluate(`(async () => {
        const project = await window.donocraftDesktop.getActiveProject();
        return window.donocraftDesktop.importAssets(project.sessionId, { type: 'character', name: '角色设定', continuityNote: '灰色外套' });
      })()`);
      assert.equal(named.assets[0].latestVersion.continuityNote, "灰色外套");
      assert.equal(named.assets[0].latestVersion.version, 1);
      assert.equal(named.assets[0].fileName, null);

      stage = "验证项目隔离";
      const isolation = await evaluate(`(async () => {
        const next = await window.donocraftDesktop.createProject();
        const crossProjectUrl = 'donocraft-asset://app/' + next.sessionId + '/${result.versionId}';
        const crossProject = await fetch(crossProjectUrl);
        const staleSession = await fetch(${JSON.stringify(result.previewUrl)});
        return { crossProject: crossProject.status, staleSession: staleSession.status };
      })()`);
      assert.deepEqual(isolation, { crossProject: 404, staleSession: 404 });
      console.log("Asset reference UI smoke passed: native import, trusted metadata, preview protocol, HTTP methods, desktop layout and project isolation");
      clearTimeout(timeout);
      window.close();
      app.quit();
    } catch (error) { console.error(error); app.exit(1); }
  });
});

require("./main.cjs");
