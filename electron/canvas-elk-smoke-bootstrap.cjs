const { app, dialog } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const root = process.env.DONOCRAFT_ELK_SMOKE_ROOT, project = process.env.DONOCRAFT_ELK_SMOKE_PROJECT;
if (!root || !project || !path.resolve(project).startsWith(path.resolve('test-results') + path.sep)) throw new Error('必须使用 test-results 内的隔离项目');
fs.mkdirSync(path.join(root, 'Documents'), { recursive: true });
app.setPath('userData', path.join(root, 'profile')); app.setPath('documents', path.join(root, 'Documents'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true));
require('./main.cjs');
