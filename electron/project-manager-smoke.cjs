const { app, dialog, shell } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.DONOCRAFT_DESKTOP_SMOKE_ROOT;
if (!root) throw new Error('请通过 npm run desktop:project-smoke 启动');
app.setPath("userData", path.join(root, "profile"));
app.setPath("documents", path.join(root, "Documents"));
const sourceProject = path.join(root, "自选项目目录", "六月霜");
let createDefaultPath = "", openPath;
const backupProject = path.join(root, "六月霜-备份");
const restoredProject = path.join(root, "六月霜-恢复");
dialog.showSaveDialog = async (_window, options) => {
  if (!options.title.includes("备份") && !options.title.includes("恢复")) createDefaultPath = options.defaultPath;
  return { canceled: false, filePath: options.title.includes("备份") ? backupProject : options.title.includes("恢复") ? restoredProject : sourceProject };
};
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [openPath || backupProject] });
let revealed = "";
shell.showItemInFolder = (target) => { revealed = target; };
const timeout = setTimeout(() => app.exit(1), 30000);
app.once("browser-window-created", (_event, window) => window.webContents.once("did-finish-load", async () => {
  try {
    assert.equal(app.getName(), "DonoCraft");
    assert.equal(window.getTitle(), "DonoCraft | AI 视频制作台");
    const created = await window.webContents.executeJavaScript(`window.donocraftDesktop.createProject()`);
    assert.equal(createDefaultPath, path.join(await fs.promises.realpath(path.join(root, "Documents", "DonoCraftProjects")), "新建项目"));
    assert.equal(created.name, "六月霜");
    assert.equal(created.rootPath, await fs.promises.realpath(sourceProject));
    assert.ok(fs.existsSync(path.join(created.rootPath, "donocraft.db")));
    const workflow = await window.webContents.executeJavaScript(`window.donocraftDesktop.getWorkflow(${JSON.stringify(created.sessionId)})`);
    assert.equal(workflow.nodes.length, 3);
    assert.deepEqual(workflow.nodes.map((node) => node.data.label), ["图片生成", "视频生成", "镜头审核"]);
    const recent = await window.webContents.executeJavaScript(`window.donocraftDesktop.listRecentProjects()`);
    assert.equal(recent.length, 1);
    for (let i = 0; i < 100; i++) {
      if (await window.webContents.executeJavaScript(`location.pathname === '/agent' && document.querySelector('button[aria-label="项目内查找"]') !== null`)) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    await window.webContents.executeJavaScript(`document.querySelector('.local-project-picker-trigger').click()`);
    for (let i = 0; i < 100; i++) {
      if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('.local-project-menu'))`)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.local-project-menu button')).find(button => button.textContent.includes('项目库')).click()`);
    for (let i = 0; i < 100; i++) {
      if (await window.webContents.executeJavaScript(`document.querySelectorAll('.project-card').length === 1`)) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const ui = await window.webContents.executeJavaScript(`({ text: document.body.innerText, cards: document.querySelectorAll('.project-card').length })`);
    assert.equal(ui.cards, 1); assert.match(ui.text, /六月霜/); assert.match(ui.text, /当前项目/);
    const workflowLoaded = new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
    await window.loadURL("donocraft://app/agent"); await workflowLoaded;
    for (let i = 0; i < 100; i++) {
      if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('button[aria-label="制作画布"]'))`)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="制作画布"]').click()`);
    for (let i = 0; i < 100; i++) {
      if (await window.webContents.executeJavaScript(`document.querySelectorAll('.production-node').length === 3`)) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const persistedWorkflow = await window.webContents.executeJavaScript(`(async () => {
      const flow = await window.donocraftDesktop.getWorkflow(${JSON.stringify(created.sessionId)});
      flow.nodes[0].data.label = '入口镜头';
      const saved = await window.donocraftDesktop.saveWorkflow(${JSON.stringify(created.sessionId)}, flow);
      return saved.nodes[0].data.label;
    })()`);
    assert.equal(persistedWorkflow, "入口镜头");
    openPath = sourceProject;
    const reopened = await window.webContents.executeJavaScript(`window.donocraftDesktop.openProject()`);
    assert.equal(reopened.id, created.id);
    assert.equal(reopened.rootPath, await fs.promises.realpath(sourceProject));
    const reopenedWorkflow = await window.webContents.executeJavaScript(`window.donocraftDesktop.getWorkflow(${JSON.stringify(reopened.sessionId)})`);
    assert.equal(reopenedWorkflow.nodes[0].data.label, '入口镜头');
    created.sessionId = reopened.sessionId;
    openPath = undefined;
    const renamed = await window.webContents.executeJavaScript(`window.donocraftDesktop.renameProject(${JSON.stringify(created.sessionId)}, '大明宫')`);
    assert.equal(renamed.name, "大明宫");
    const backup = await window.webContents.executeJavaScript(`window.donocraftDesktop.backupProject(${JSON.stringify(renamed.sessionId)})`);
    assert.equal(backup.rootPath, await fs.promises.realpath(backupProject));
    const restored = await window.webContents.executeJavaScript(`window.donocraftDesktop.restoreProject()`);
    assert.equal(restored.rootPath, await fs.promises.realpath(restoredProject));
    await window.webContents.executeJavaScript(`window.donocraftDesktop.revealRecentProject(${JSON.stringify(created.id)})`);
    assert.match(revealed, /donocraft\.project\.json$/);
    await window.webContents.executeJavaScript(`window.donocraftDesktop.removeRecentProject(${JSON.stringify(created.id)})`);
    assert.equal((await window.webContents.executeJavaScript(`window.donocraftDesktop.listRecentProjects()`)).length, 0);
    assert.equal(fs.existsSync(path.join(created.rootPath, "donocraft.project.json")), true);
    assert.equal(fs.existsSync(path.join(restoredProject, "donocraft.backup.json")), true);
    console.log("Project manager smoke passed: default creation location, create/open outside default folder, preserved workflow, list, rename, backup, restore, reveal and remove without deleting project");
    clearTimeout(timeout); window.close(); app.quit();
  } catch (error) { console.error(error); app.exit(1); }
}));
require("./main.cjs");
