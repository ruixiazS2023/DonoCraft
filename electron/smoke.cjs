// Launch with Electron, using a temporary app profile. Never opens user projects.
const { app, BrowserWindow, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.DONOCRAFT_DESKTOP_SMOKE_ROOT;
if (!root) throw new Error('请通过 npm run desktop:smoke 启动');
const profile = path.join(root, 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
fs.mkdirSync(path.join(root, 'Documents'), { recursive: true });
app.setPath('documents', path.join(root, 'Documents'));
dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: path.join(path.dirname(options.defaultPath), '桌面验收') });
let phase = '创建窗口与加载首页';
function stage(value) { phase = value; console.log(`${new Date().toISOString()} Desktop smoke: ${value}`); }
const timeout = setTimeout(() => {
  console.error(`Desktop smoke timed out: ${phase}`);
  app.exit(1);
}, process.platform === 'win32' ? 60000 : 30000);
app.on("browser-window-created", (_event, window) => {
  window.webContents.once("did-finish-load", async () => {
    try {
      stage('核对运行信息、配置与静态路由');
      const result = await window.webContents.executeJavaScript(`(async () => {
        const runtime = await window.donocraftDesktop.getRuntimeInfo();
        const project = await window.donocraftDesktop.getActiveProject();
        const providerSettings = await window.donocraftDesktop.getProviderSettings();
        const routes = await Promise.all(['/agent', '/projects', '/', '/overview', '/agent.txt'].map(async route => {
          const response = await fetch(route);
          return { route, status: response.status, bytes: (await response.text()).length };
        }));
        return { runtime, project, providerSettings, routes, nodeExposed: typeof window.require !== 'undefined', title: document.title };
      })()`);
      if (result.runtime.mode !== "production" || result.nodeExposed || result.project !== null ||
          result.providerSettings.configured || result.providerSettings.agent.hasApiKey || result.providerSettings.image.hasApiKey || result.providerSettings.video.hasApiKey ||
          Object.prototype.hasOwnProperty.call(result.providerSettings, "apiKey") ||
          result.routes.some((route) => route.status !== 200 || route.bytes === 0)) {
        throw new Error(JSON.stringify(result));
      }
      stage('核对供应商列表与配置编辑');
      await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="全局设置"]').click()`);
      for (let i = 0; i < 100; i++) {
        if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('.model-provider-card'))`)) break;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const settingsList = await window.webContents.executeJavaScript(`({
        cards: document.querySelectorAll('.model-provider-card').length,
        addProvider: Boolean(document.querySelector('.model-add-provider')),
        hasGptImage2: /gpt-image-2/i.test(document.body.innerText),
        hasDemo: [...document.querySelectorAll('.model-provider-card')].some(card => /本地演示|demo-v1/.test(card.innerText)),
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      })`);
      if (settingsList.cards !== 3 || settingsList.hasDemo || !settingsList.addProvider || !settingsList.hasGptImage2 || settingsList.overflows) {
        throw new Error(`Provider list regression: ${JSON.stringify(settingsList)}`);
      }
      await window.webContents.executeJavaScript(`document.querySelector('.model-provider-card button[title="编辑配置"]')?.click()`);
      for (let i = 0; i < 100; i++) {
        if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('.model-provider-editor'))`)) break;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const agentEditor = await window.webContents.executeJavaScript(`({
        editor: Boolean(document.querySelector('.model-provider-editor')),
        fields: ['connection-provider', 'agent-model', 'connection-base-url', 'connection-api-key'].every(id => Boolean(document.getElementById(id))),
        capabilityCount: document.querySelectorAll('.model-capability').length,
        capabilityScope: document.querySelectorAll('.model-capability-scope input[type="checkbox"]').length,
        hasBack: Boolean(document.querySelector('.model-editor-heading button[aria-label="返回供应商列表"]')),
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      })`);
      if (!agentEditor.editor || !agentEditor.fields || agentEditor.capabilityCount !== 1 || agentEditor.capabilityScope !== 4 || !agentEditor.hasBack || agentEditor.overflows) {
        throw new Error(`Provider editor regression: ${JSON.stringify(agentEditor)}`);
      }
      await window.webContents.executeJavaScript(`document.querySelectorAll('.model-capability-scope input[type="checkbox"]')[1]?.click()`);
      for (let i = 0; i < 100; i++) {
        if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('#image-model'))`)) break;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const dualCapabilityEditor = await window.webContents.executeJavaScript(`({
        imageFields: ['connection-provider', 'image-model', 'connection-base-url', 'connection-api-key'].every(id => Boolean(document.getElementById(id))),
        keyCount: document.querySelectorAll('#connection-api-key').length,
        capabilityCount: document.querySelectorAll('.model-capability').length,
        overflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      })`);
      if (!dualCapabilityEditor.imageFields || dualCapabilityEditor.keyCount !== 1 || dualCapabilityEditor.capabilityCount !== 2 || dualCapabilityEditor.overflows) {
        throw new Error(`Dual capability editor regression: ${JSON.stringify(dualCapabilityEditor)}`);
      }
      await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="关闭设置"]').click()`);
      stage('核对统一工作区的未打开项目状态');
      const workspaceLoaded = new Promise(resolve => window.webContents.once('did-finish-load', resolve));
      await window.loadURL('donocraft://app/agent'); await workspaceLoaded;
      for (let i = 0; i < 100; i++) {
        if (await window.webContents.executeJavaScript(`document.body.innerText.includes('打开项目')`)) break;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      const unopened = await window.webContents.executeJavaScript(`({nodes:document.querySelectorAll('.production-node').length,text:document.body.innerText})`);
      if (unopened.nodes || !unopened.text.includes('打开项目') || /雪麒麟案|第一章/.test(unopened.text)) throw new Error('未打开项目状态异常');
      stage('核对创作画布和桌面窗口缩放');
      await window.webContents.executeJavaScript(`window.donocraftDesktop.createProject()`);
      for (let i = 0; i < 100; i++) {
        if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('button[aria-label="制作画布"]'))`)) break;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      await window.webContents.executeJavaScript(`document.querySelector('button[aria-label="制作画布"]').click()`);
      for (let i = 0; i < 100; i++) {
        if (await window.webContents.executeJavaScript(`Boolean(document.querySelector('.production-center'))`)) break;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      const readStudioLayout = () => window.webContents.executeJavaScript(`(() => {
        const page = document.querySelector('.workbench');
        const main = document.querySelector('.production-center');
        const progress = document.querySelector('.workbench-content');
        if (!page || !main || !progress) return null;
        return {
          document: [document.documentElement.clientHeight, document.documentElement.scrollHeight, document.documentElement.scrollTop, getComputedStyle(document.documentElement).overflowY],
          body: [document.body.clientHeight, document.body.scrollHeight, document.body.scrollTop, getComputedStyle(document.body).overflowY],
          page: [page.clientHeight, page.scrollHeight, page.scrollTop, getComputedStyle(page).overflowY],
          main: [main.clientHeight, main.scrollHeight, main.scrollTop, getComputedStyle(main).overflowY],
          progress: [progress.clientHeight, progress.scrollHeight, progress.scrollTop, getComputedStyle(progress).overflowY],
        };
      })()`);

      const layout = await readStudioLayout();
      if (!layout || layout.document[1] > layout.document[0] || layout.body[1] > layout.body[0] ||
          layout.page[1] > layout.page[0] || layout.main[1] > layout.main[0] ||
          layout.document[2] !== 0 || layout.body[2] !== 0 || layout.page[2] !== 0 ||
          layout.main[2] !== 0 || layout.progress[2] !== 0 ||
          layout.page[3] !== "hidden" || layout.main[3] !== "hidden" || layout.progress[3] !== "hidden") {
        throw new Error(`Studio default viewport scroll regression: ${JSON.stringify(layout)}`);
      }

      window.setSize(980, 680);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const bounds = window.getContentBounds();
      window.webContents.sendInputEvent({
        type: "mouseWheel",
        x: Math.floor(bounds.width * 0.65),
        y: Math.floor(bounds.height * 0.5),
        deltaY: -720,
        canScroll: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const minimumLayout = await readStudioLayout();
      if (!minimumLayout ||
          minimumLayout.document[2] !== 0 || minimumLayout.body[2] !== 0 || minimumLayout.page[2] !== 0 ||
          minimumLayout.main[2] !== 0 || minimumLayout.progress[2] !== 0 ||
          minimumLayout.document[1] > minimumLayout.document[0] || minimumLayout.body[1] > minimumLayout.body[0] ||
          minimumLayout.page[3] !== "hidden" || minimumLayout.main[3] !== "hidden" ||
          minimumLayout.progress[3] !== "hidden") {
        throw new Error(`Studio minimum desktop viewport scroll regression: ${JSON.stringify(minimumLayout)}`);
      }
      console.log("Desktop smoke passed:", JSON.stringify({
        ...result,
        studioLayout: layout,
        studioMinimumLayout: minimumLayout,
      }));
      clearTimeout(timeout);
      for (const item of BrowserWindow.getAllWindows()) item.destroy();
      app.quit();
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
require("./main.cjs");
