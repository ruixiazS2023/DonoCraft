const {_electron,expect}=require('@playwright/test');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
async function main(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dono-project-return-'));
  const app=await _electron.launch({args:[path.join(__dirname,'agent-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root}});
  try{
    const page=await app.firstWindow();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
    const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
    await page.waitForFunction(()=>Boolean(window.donocraftDesktop));await page.goto('donocraft://app/projects');await expect(page.getByText('还没有本地项目',{exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'返回项目',exact:true})).toHaveCount(0);
    const first=await bridge('createProject');await expect(page).toHaveURL('donocraft://app/agent');
    const input=page.getByRole('textbox',{name:'消息',exact:true});await input.fill('返回后保留我的草稿');
    const openLibrary=async()=>{await page.locator('.local-project-picker-trigger').click();await page.getByRole('button',{name:'项目库',exact:true}).click();await expect(page).toHaveURL('donocraft://app/projects');await expect(page.getByRole('link',{name:'返回项目',exact:true})).toBeVisible();};
    for(const width of [980,1440]){
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width);await page.setViewportSize({width,height:900});
      await openLibrary();const back=page.getByRole('link',{name:'返回项目',exact:true});const bounds=await back.boundingBox();assert.ok(bounds.y<160);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await back.focus();await back.press('Enter');await expect(page).toHaveURL('donocraft://app/agent');await expect(input).toHaveValue('返回后保留我的草稿');assert.equal((await bridge('getActiveProject')).sessionId,first.sessionId);
      await openLibrary();const card=page.locator('.project-card.is-active');await expect(card.getByRole('button',{name:'继续创作',exact:true})).toBeEnabled();await card.getByRole('button',{name:'继续创作',exact:true}).click();await expect(page).toHaveURL('donocraft://app/agent');await expect(input).toHaveValue('返回后保留我的草稿');assert.equal((await bridge('getActiveProject')).sessionId,first.sessionId);
    }
    const second=await bridge('createProject');await expect(page.locator('.local-project-picker-trigger')).toContainText(second.name);await openLibrary();
    await page.locator('.project-card').filter({has:page.getByRole('heading',{name:first.name,exact:true})}).getByRole('button',{name:'打开',exact:true}).click();await expect(page).toHaveURL('donocraft://app/agent');await expect(input).toHaveValue('返回后保留我的草稿');assert.equal((await bridge('getActiveProject')).id,first.id);
    assert.deepEqual(errors,[]);console.log('Project library return passed: no-project state, top return via keyboard, current-card return, unchanged active session, preserved draft, other-project open, 980/1440 desktop; no paid requests.');
  }finally{await app.close();await fs.rm(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1});
