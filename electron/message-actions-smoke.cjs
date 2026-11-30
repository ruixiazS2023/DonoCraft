const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dono-message-actions-'));
  const out=path.resolve('test-results/message-actions');await fs.mkdir(out,{recursive:true});
  const app=await _electron.launch({args:[path.join(__dirname,'agent-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root}});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
  try {
    await app.evaluate(async ({clipboard,ClipboardItem})=>{globalThis.savedMessageActionsClipboard=await Promise.all((await clipboard.read()).filter(item=>item.types.length).map(async item=>new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));});
    await page.waitForFunction(()=>!!window.donocraftDesktop);
    await assert.rejects(bridge('writeClipboardText',null),/复制内容无效/);await assert.rejects(bridge('writeClipboardText','x'.repeat(4001)),/复制内容无效/);
    const project=await bridge('createProject');
    await bridge('saveProviderSettings',{agent:{providerId:'openai',baseUrl:'https://fixture.invalid/v1',model:'fixture-old',apiKey:'fixture-key'},image:{providerId:'local-demo'},video:{providerId:'local-demo'}});
    await page.reload();const input=page.getByRole('textbox',{name:'消息',exact:true});
    await page.getByRole('button',{name:'添加附件',exact:true}).click();await expect(page.getByRole('list',{name:'待发送附件',exact:true}).getByRole('listitem')).toHaveCount(1);
    const text='你好，请看看这张参考图。';await input.fill(text);await input.press('Enter');await expect(page.locator('.agent-markdown').last()).toContainText('你好');
    const message=page.locator('.agent-user-message').first(), bubble=message.locator('.agent-turn.is-user'), actions=message.locator('.agent-message-actions');
    await page.mouse.move(1,1);await expect(actions).toHaveCSS('opacity','0');const before=await bubble.boundingBox();
    await bubble.hover();await expect(actions).toHaveCSS('opacity','1');assert.deepEqual(await bubble.boundingBox(),before);
    assert.ok((await actions.boundingBox()).y>=before.y+before.height);await expect(bubble.locator('time')).toHaveCount(0);
    await message.getByRole('button',{name:'复制消息',exact:true}).click();await expect.poll(()=>app.evaluate(({clipboard})=>clipboard.readText())).toBe(text);
    await app.evaluate(({clipboard})=>{globalThis.originalMessageActionsWrite=clipboard.writeText;clipboard.writeText=async()=>{throw new Error('fixture denied')};});
    await message.getByRole('button',{name:'复制消息',exact:true}).click();await expect(actions.getByRole('status')).toHaveText('复制失败');await app.evaluate(({clipboard})=>{clipboard.writeText=globalThis.originalMessageActionsWrite;});
    await message.getByRole('button',{name:'复制消息',exact:true}).click();await expect(actions.getByRole('status')).toHaveText('已复制');
    await input.focus();await page.mouse.move(1,1);await expect(actions).toHaveCSS('opacity','0');await message.getByRole('button',{name:'复制消息',exact:true}).focus();await expect(actions).toHaveCSS('opacity','1');
    const reply=page.locator('.agent-turn.is-assistant').first(), replyActions=reply.locator('.agent-reply-actions'), replyText=reply.locator('.agent-markdown');
    await input.focus();await page.mouse.move(1,1);await expect(replyActions).toHaveCSS('opacity','0');const replyBefore=await reply.boundingBox();
    await replyText.hover();await expect(replyActions).toHaveCSS('opacity','1');assert.deepEqual(await reply.boundingBox(),replyBefore);
    const positions=await replyActions.locator('button,time').evaluateAll(elements=>elements.map(element=>({x:element.getBoundingClientRect().x,y:element.getBoundingClientRect().y,height:element.getBoundingClientRect().height})));
    assert.equal(positions.length,3);assert.ok(positions[0].x<positions[1].x&&positions[1].x<positions[2].x);assert.ok(Math.max(...positions.map(p=>p.y+p.height/2))-Math.min(...positions.map(p=>p.y+p.height/2))<2);
    await reply.getByRole('button',{name:'复制回复',exact:true}).click();await expect.poll(()=>app.evaluate(({clipboard})=>clipboard.readText())).toBe('你好，我是 Dono，你的创作搭档。想做点什么？');
    await input.focus();await page.mouse.move(1,1);await expect(replyActions).toHaveCSS('opacity','0');await reply.getByRole('button',{name:'复制回复',exact:true}).focus();await expect(replyActions).toHaveCSS('opacity','1');
    await replyText.hover();await page.screenshot({path:path.join(out,'reply-actions.png'),animations:'disabled'});
    const runs=await bridge('listAgentRuns',project.sessionId);
    await input.fill('未发送草稿要保留');await bubble.hover();await message.getByRole('button',{name:'编辑消息',exact:true}).click();
    const editor=message.getByRole('textbox',{name:'编辑消息内容',exact:true});
    await expect(editor).toBeFocused();await expect(editor).toHaveValue(text);await expect(input).toHaveValue('未发送草稿要保留');
    await editor.fill('临时修改');await message.getByRole('button',{name:'取消',exact:true}).click();await expect(editor).toHaveCount(0);await expect(bubble.locator('p').first()).toHaveText(text);
    await message.getByRole('button',{name:'编辑消息',exact:true}).click();await expect(editor).toHaveValue(text);await editor.press('Escape');await expect(editor).toHaveCount(0);
    await message.getByRole('button',{name:'编辑消息',exact:true}).click();await editor.fill('   ');await expect(message.getByRole('button',{name:'发送',exact:true})).toBeDisabled();
    const edited='你好，修改后的消息';await editor.fill(edited);await editor.press('Enter');await expect(editor).toHaveCount(1);await editor.fill(edited);
    // Temporarily move only this isolated project's attachment to exercise real IPC rejection and retry.
    const attachment=runs[0].input.originalAttachments?.[0] || runs[0].input.attachments[0];
    const relative=(await fs.readdir(root,{recursive:true})).find(item=>item.endsWith(attachment.relativePath));assert.ok(relative);
    const file=path.join(root,relative);await fs.rename(file,file+'.hold');
    try { await message.getByRole('button',{name:'发送',exact:true}).click();await expect(message.getByRole('alert')).toHaveText('消息没有发出去，请重试');await expect(editor).toHaveValue(edited);await expect(input).toHaveValue('未发送草稿要保留'); }
    finally { await fs.rename(file+'.hold',file); }
    await message.getByRole('button',{name:'发送',exact:true}).click();await expect(editor).toHaveCount(0);
    await expect(page.locator('.agent-user-message')).toHaveCount(1);await expect(bubble.locator('p').first()).toHaveText(edited);await expect(input).toHaveValue('未发送草稿要保留');
    const updated=await bridge('listAgentRuns',project.sessionId);assert.equal(updated.length,runs.length);const added=updated.find(run=>!runs.some(old=>old.id===run.id));assert.equal(added.goal,edited);assert.equal(added.createdAt,runs[0].createdAt);assert.equal(added.input.attachments[0].relativePath,attachment.relativePath);
    await expect(page.locator('.agent-markdown')).toHaveCount(1);await expect(page.locator('.agent-markdown')).toContainText('你好');
    await page.reload();await expect(input).toHaveValue('未发送草稿要保留');await expect(page.locator('.agent-user-message')).toHaveCount(1);await expect(bubble.locator('p').first()).toHaveText(edited);
    await bubble.hover();await message.getByRole('button',{name:'编辑消息',exact:true}).click();await editor.fill('这是一条正在气泡内编辑的消息。');
    for(const theme of ['light','dark']) {
      await page.getByRole('button',{name:'全局设置',exact:true}).click();const settings=page.getByRole('dialog',{name:'全局设置',exact:true});await settings.getByRole('tab',{name:'外观',exact:true}).click();await settings.getByRole('radio',{name:theme==='light'?/明亮/:/暗色/}).check();await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
      for(const width of [980,1440]) {
        await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width);await page.setViewportSize({width,height:900});await expect(editor).toBeVisible();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await reply.getByRole('button',{name:'复制回复',exact:true}).focus();await expect(replyActions).toHaveCSS('opacity','1');await page.screenshot({path:path.join(out,`${theme}-${width}.png`),animations:'disabled'});
      }
    }
    await message.getByRole('button',{name:'取消',exact:true}).click();await page.emulateMedia({reducedMotion:'reduce'});await expect(actions).toHaveCSS('transition-duration','0s');await expect(replyActions).toHaveCSS('transition-duration','0s');assert.deepEqual(errors,[]);
    console.log('Message actions passed: user/reply hover/focus/no layout shift and single-row copy/fork/time, real clipboard/failure, inline editing/cancel/Escape/blank/Enter, preserved composer draft, failed-send retry, attachments resent, original message/reply replaced in place and regenerated, reload, light/dark 980/1440/reduced motion; no paid requests.');
  } finally {
    await app.evaluate(async ({clipboard})=>{if(globalThis.originalMessageActionsWrite)clipboard.writeText=globalThis.originalMessageActionsWrite;const saved=globalThis.savedMessageActionsClipboard;if(saved?.length)await clipboard.write(saved);else if(saved)clipboard.clear();});
    await app.close();await fs.rm(root,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
