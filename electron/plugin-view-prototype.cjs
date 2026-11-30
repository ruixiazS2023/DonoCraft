// Reproducible P1 carrier comparison. No project or desktop preload is loaded.
const { app, BrowserWindow, WebContentsView } = require('electron');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 720, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const editor = '<style>body{margin:0;background:#eee;color:#222;font:16px sans-serif}textarea{width:90%;height:180px}</style><h2>剧本编辑 / Script</h2><textarea aria-label="剧本">第一场 夜 老宅门口\n林夏：有人吗？</textarea>';
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<style>body{background:#222;color:white}iframe{width:450px;height:330px}#overlay{position:fixed;z-index:999999;top:200px;left:0;width:100%;height:100px;background:#246;color:white}</style><h1>iframe（左） / WebContentsView（右）</h1><iframe sandbox="allow-scripts" srcdoc="${editor.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></iframe><div id="overlay">宿主弹层 / Host overlay</div>`));
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.contentView.addChildView(view); view.setBounds({ x: 520, y: 100, width: 450, height: 330 });
  await view.webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(editor));
  global.prototypeWindow = win; global.prototypeView = view;
});
app.on('window-all-closed', () => app.quit());
