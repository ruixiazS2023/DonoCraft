const fs = require('node:fs');
const path = require('node:path');
const OFFICIAL_DOWNLOAD_URL = 'https://vicraft-opal.vercel.app/';
async function nativeRecovery({ app, dialog, shell }) {
  const { response } = await dialog.showMessageBox(null, { type:'error',title:'DonoCraft 启动失败',
    message:'本地运行文件无法加载，项目文件仍保留。',
    detail:'可以先定位项目文件进行备份，再从官网下载并重新安装。',
    buttons:['定位项目文件夹','打开官网下载页','退出'],defaultId:0,cancelId:2,
  });
  if (response===0) {
    let directory=app.getPath('userData');
    try { const recent=new (require('./recent-projects.cjs').RecentProjects)(path.join(directory,'recent-projects.json')).latest();
      if(recent && fs.statSync(recent.rootPath).isDirectory()) directory=recent.rootPath;
    } catch { /* Keep access to the profile when recent project metadata is damaged. */ }
    await shell.openPath(directory);
  } else if(response===1) await shell.openExternal(OFFICIAL_DOWNLOAD_URL);
}
module.exports = { nativeRecovery, OFFICIAL_DOWNLOAD_URL };
