const {_electron,expect}=require('@playwright/test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {openProduction}=require('./unified-smoke-navigation.cjs'),{runTool}=require('./media-library.cjs');
async function main(){
 const providerId=process.env.DONOCRAFT_VIDEO_SMOKE_PROVIDER || 'volcengine-ark',model=process.env.DONOCRAFT_VIDEO_SMOKE_MODEL || (providerId==='minimax'?'MiniMax-H3':providerId==='aliyun-wan'?'wan2.7-videoedit':'doubao-seedance-2-0-260128');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'donocraft-v2v-ui-')),out=path.resolve('test-results/video-to-video');await fs.mkdir(out,{recursive:true});
 await runTool('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:r=24','-t',model.includes('seedance-2-5')?'4':'2','-c:v','libx264','-threads','2','-pix_fmt','yuv420p',path.join(root,'input.mp4')]);
 const app=await _electron.launch({args:[path.join(__dirname,'video-to-video-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_SMOKE_ROOT:root}});let page;
 try{
 page=await app.firstWindow();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>!!window.donocraftDesktop);
 const call=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
 const project=await call('createProject'),settings=await call('getProviderSettings');await call('saveProviderSettings',{agent:settings.agent,image:{providerId:'local-demo'},video:{providerId,baseUrl:'https://video.example/api/v1',model,apiKey:'fixture-key',billing:{resolution:providerId==='minimax'?'768p':'720p',unit:'second'}}});
 const shot=await call('createShot',project.sessionId,{title:'视频生视频验收'}),graph=await call('getWorkflow',project.sessionId),video=graph.nodes.find(n=>n.data.kind==='video');video.shotId=shot.id;video.data.configId=video.id;video.position={x:20,y:20};await call('writeWorkflow',project.sessionId,{nodes:[video],edges:[]});
 const workspace=await call('readWorkspace',project.sessionId);await call('writeWorkspace',project.sessionId,{...workspace,script:'原视频保留，文字编辑生成新版本',configs:{[video.id]:{id:video.id,shotId:shot.id,kind:'video',name:'视频编辑',prompt:'将画面调整为暖色调，保留动作',model,aspectRatio:'16:9',durationSeconds:2,seed:'',parentJobId:null,changeNote:'',revision:0}}},workspace);
 await page.goto('donocraft://app/agent');await openProduction(page);await page.getByRole('button',{name:'画布专注',exact:true}).click();
 const node=page.locator(`.react-flow__node[data-id="${video.id}"]`),editor=node.locator('.canvas-node-editor');await node.locator('.production-node').click();await expect(editor).toBeVisible();
 await editor.getByLabel('视频输入方式',{exact:true}).selectOption('video');await expect(editor.getByLabel('输入视频',{exact:true})).toBeVisible();await editor.getByRole('button',{name:'导入输入视频',exact:true}).click();await expect(editor.getByLabel('输入视频',{exact:true})).not.toHaveValue('');
 const sourceId=await editor.getByLabel('输入视频',{exact:true}).inputValue();
 await expect.poll(async()=>{const media=await call('listMedia',project.sessionId);return media.items.find(item=>item.artifact_id===sourceId)?.status;},{timeout:60000,message:'等待输入视频完成本地转码'}).toBe('ready');
 await expect(editor.getByLabel('输入视频预览',{exact:true})).toBeVisible();
 const other=await call('createShot',project.sessionId,{title:'视频输入引用保持'});await call('listShots',project.sessionId);await page.reload();await node.locator('.production-node').click();await expect(editor).toBeVisible();await editor.getByLabel('节点所属镜头',{exact:true}).selectOption(other.id);await expect(editor.getByLabel('输入视频',{exact:true})).toHaveValue(sourceId);await editor.getByLabel('节点所属镜头',{exact:true}).selectOption(shot.id);await expect(editor.getByLabel('输入视频',{exact:true})).toHaveValue(sourceId);
 await openProduction(page);await page.getByRole('button',{name:'画布专注',exact:true}).click();
 for(const width of[1440,980]){await app.evaluate(({BrowserWindow},width)=>{const w=BrowserWindow.getAllWindows()[0];w.setMinimumSize(860,600);w.setContentSize(width,900);},width);await page.setViewportSize({width,height:900});await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await node.locator('.production-node').click();await expect(editor).toBeVisible();await page.waitForTimeout(600);await expect.poll(async()=>{const b=await editor.boundingBox();return Boolean(b&&b.x>=0&&b.x+b.width<=width+1);}).toBe(true);await page.screenshot({path:path.join(out,`input-${width}.png`)});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);}
 await editor.getByRole('button',{name:'运行当前节点',exact:true}).click();const confirmation=page.locator('.workflow-run-confirm');await expect(confirmation).toBeVisible();await expect(confirmation).toContainText('未知');await page.screenshot({path:path.join(out,'confirmation.png')});
 const buttons=confirmation.getByRole('button');
 const confirm=buttons.filter({hasText:/确认提交/});await expect(confirm).toHaveCount(1);await confirm.click();
 await expect.poll(async()=>{const jobs=await call('listJobs',project.sessionId);return jobs.jobs.some(j=>j.kind==='video'&&j.status==='succeeded');}).toBe(true);
 if(model.includes('seedance-2-5')){const body=await app.evaluate(()=>globalThis.videoInputSubmitted);assert.equal(body.duration,-1);assert.equal(body.ratio,'adaptive');}
 const source=await app.evaluate(()=>globalThis.videoInputUploaded);assert.ok(source);assert.equal(await app.evaluate(()=>(globalThis.videoInputSubmitted.content || globalThis.videoInputSubmitted.input.media).some(item=>item.type==='video_url'||item.type==='video')),true);
 const media=await call('listMedia',project.sessionId);assert.ok(media.items.some(m=>m.artifact_id===source));assert.ok(media.items.some(m=>m.artifact_source_type==='generated'));assert.deepEqual(errors,[]);
 await page.screenshot({path:path.join(out,'result.png')});console.log('视频生视频桌面隔离验收通过：模式选择、导入、预览、费用确认、视频提交、进度及新产物，原片保留');
 }catch(e){if(page)await page.screenshot({path:path.join(out,'failure.png')});throw e;}finally{await app.close();await fs.rm(root,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
