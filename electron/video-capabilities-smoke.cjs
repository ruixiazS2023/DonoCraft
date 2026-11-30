const {_electron,expect}=require('@playwright/test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {runTool}=require('./media-library.cjs'),{openProduction}=require('./unified-smoke-navigation.cjs');
async function main(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'donocraft-capability-ui-')),out=path.resolve('test-results/video-capabilities');await fs.mkdir(out,{recursive:true});
 await runTool('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:r=24','-t','4','-c:v','libx264','-threads','2','-pix_fmt','yuv420p',path.join(root,'output.mp4')]);
 for(const index of[1,2]){await fs.copyFile(path.join(root,'output.mp4'),path.join(root,`input-${index}.mp4`));await require('./audio-smoke-fixtures.cjs').writeAudioFixture(path.join(root,`audio-${index}.wav`),index+2);}
 const app=await _electron.launch({args:[path.join(__dirname,'video-capabilities-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_SMOKE_ROOT:root}});let page;
 try{
  page=await app.firstWindow();page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>!!window.donocraftDesktop);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,980));await page.setViewportSize({width:1440,height:980});
  const call=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
  const cases=[['volcengine-ark','doubao-seedance-2-5-260628','720p'],['minimax','MiniMax-H3','768p'],['kling','kling-v3','1080p'],['aliyun-wan','wan2.6-t2v','720p']];
  for(const [providerId,model,resolution]of cases){
   const project=await call('createProject'),settings=await call('getProviderSettings');await call('saveProviderSettings',{agent:settings.agent,image:{providerId:'local-demo'},video:{providerId,baseUrl:providerId==='volcengine-ark'?'https://video.example/api/v3':providerId==='minimax'?'https://video.example/v1':providerId==='kling'?'https://video.example/v1':'https://video.example/api/v1',model,apiKey:'fixture-core-key',billing:{resolution,unit:'second'}}});
   const shot=await call('createShot',project.sessionId,{title:`核心能力 ${providerId}`}),graph=await call('getWorkflow',project.sessionId),node=graph.nodes.find(n=>n.data.kind==='video');node.shotId=shot.id;node.data.configId=node.id;node.position={x:20,y:20};await call('writeWorkflow',project.sessionId,{nodes:[node],edges:[]});
   const ws=await call('readWorkspace',project.sessionId);await call('writeWorkspace',project.sessionId,{...ws,script:'测试真实核心配置链路',configs:{[node.id]:{id:node.id,shotId:shot.id,kind:'video',name:'核心能力',prompt:'保持场景，镜头缓慢推进',model,aspectRatio:'16:9',durationSeconds:5,seed:'',parentJobId:null,changeNote:'',revision:0}}},ws);
   let reference;
   if(providerId==='kling'||providerId==='minimax'){const asset=await call('createContinuityAsset',project.sessionId,null,{type:'character',name:'尾帧参考',continuityNote:''});reference=await call('importAssetReference',project.sessionId,null,asset.id);}
   await page.goto('donocraft://app/agent');await openProduction(page);await page.getByRole('button',{name:'画布专注',exact:true}).click();
   const card=page.locator(`.react-flow__node[data-id="${node.id}"]`),editor=card.locator('.canvas-node-editor');await card.locator('.production-node').click();await expect(editor).toBeVisible();
   if(providerId==='volcengine-ark'||providerId==='minimax'){
    await editor.getByLabel('视频输入方式',{exact:true}).selectOption('video');await editor.getByRole('button',{name:'导入输入视频',exact:true}).click();
    await expect(editor.getByRole('button',{name:'导入输入视频',exact:true})).toBeEnabled();await expect(editor.getByLabel('输入视频',{exact:true})).not.toHaveValue('');const second=await call('registerVideoArtifact',project.sessionId,shot.id);await page.reload();await card.waitFor();await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await card.locator('.node-caption').click();await expect(editor).toBeVisible();await editor.getByLabel('添加视频参考',{exact:true}).selectOption(second.id);
   }
   await editor.getByRole('button',{name:'生成设置',exact:true}).click();
   if(providerId==='volcengine-ark'){await editor.getByLabel('视频任务',{exact:true}).selectOption('reference');await editor.getByLabel('节点画幅',{exact:true}).selectOption('4:3');await editor.getByLabel('生成原生声音',{exact:true}).uncheck();}
   if(providerId==='kling'){
    await editor.getByLabel('镜头模式',{exact:true}).selectOption('custom');await editor.getByLabel('分镜内容 1',{exact:true}).fill('海边日出');await editor.getByLabel('分镜时长 1',{exact:true}).fill('2');await editor.getByRole('button',{name:'添加分镜',exact:true}).click();await editor.getByLabel('分镜内容 2',{exact:true}).fill('远山云层');await editor.getByLabel('分镜时长 2',{exact:true}).fill('3');await editor.getByLabel('负面提示词',{exact:true}).fill('模糊');
   }else{
    await editor.getByRole('button',{name:'导入声音参考',exact:true}).click();await expect(editor.getByLabel('视频声音参考',{exact:true})).not.toHaveValue('');await expect.poll(()=>editor.locator('audio').first().evaluate(audio=>audio.duration>=2&&!audio.error)).toBe(true);
    if(providerId==='aliyun-wan'){await editor.getByLabel('镜头模式',{exact:true}).selectOption('multi');await editor.getByLabel('负面提示词',{exact:true}).fill('模糊');}
    else{const extra=await call('importAudioReference',project.sessionId);await page.reload();await card.waitFor();await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await card.locator('.node-caption').click();await editor.getByRole('button',{name:'生成设置',exact:true}).click();await editor.getByLabel('添加声音参考',{exact:true}).selectOption(extra.artifactId);}
   }
   await expect.poll(async()=>{const state=await call('readWorkspace',project.sessionId),saved=state.configs[node.id];return providerId==='kling'?saved.multiShots?.length===2&&saved.negativePrompt==='模糊':providerId==='aliyun-wan'?!!saved.referenceAudioArtifactId&&saved.shotMode==='multi':saved.additionalAudioArtifactIds?.length===1&&saved.additionalVideoArtifactIds?.length===1;}).toBe(true);
   if(providerId==='minimax'){
    const state=await call('readWorkspace',project.sessionId),config=state.configs[node.id];
    const quote=await call('quoteGeneration',project.sessionId,{...config,seed:null,kind:'video',shot:'S01',script:state.script,nodeId:node.id,configId:config.id,configRevision:config.revision,generateAudio:false,negativePrompt:'renderer-only value'});
    assert.equal(quote.cost.mode,'unknown','renderer-only controls are cleared in favor of the saved configuration');
   }
   const assertSettingsFit=async()=>{
    const layout=await editor.locator('.canvas-node-settings').evaluate(panel=>{const box=panel.getBoundingClientRect();return{box:{left:box.left,top:box.top,right:box.right,bottom:box.bottom},viewport:{width:innerWidth,height:innerHeight},width:panel.clientWidth,scrollWidth:panel.scrollWidth,overflow:[...panel.querySelectorAll('audio,input,select,textarea')].filter(field=>field.getBoundingClientRect().right>box.right).map(field=>({tag:field.tagName,label:field.getAttribute('aria-label'),right:field.getBoundingClientRect().right}))};});
    assert.ok(layout.box.left>=0&&layout.box.top>=0&&layout.box.right<=layout.viewport.width+1&&layout.box.bottom<=layout.viewport.height+1&&layout.scrollWidth<=layout.width+2&&!layout.overflow.length,JSON.stringify(layout));
   };
   await assertSettingsFit();
   if(providerId==='kling'){
    const saved=await call('readWorkspace',project.sessionId);
    for(let count=0;count<4;count++)await editor.getByRole('button',{name:'添加分镜',exact:true}).click();
    await expect.poll(async()=>(await call('readWorkspace',project.sessionId)).configs[node.id].multiShots.length).toBe(6);
    await expect(editor.locator('.video-shot-fields')).toHaveCount(6);await assertSettingsFit();
    await editor.locator('.canvas-node-settings').evaluate(panel=>panel.scrollTop=0);await page.screenshot({path:path.join(out,'kling-six-shots-dark.png')});
    await page.evaluate(()=>{localStorage.setItem('donocraft:theme','light');localStorage.setItem('donocraft:ui-language','en');});await call('setUiLanguage','en');await page.reload();await card.waitFor();await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await card.locator('.node-caption').click();await editor.getByRole('button',{name:'Generation settings',exact:true}).click();
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1100,760));await page.setViewportSize({width:1100,height:760});await assertSettingsFit();
    await page.screenshot({path:path.join(out,'kling-six-shots-light-en-1100.png')});
    await call('setUiLanguage','zh-CN');await page.evaluate(()=>{localStorage.setItem('donocraft:theme','dark');localStorage.setItem('donocraft:ui-language','zh-CN');});const current=await call('readWorkspace',project.sessionId);await call('writeWorkspace',project.sessionId,{...current,configs:{...current.configs,[node.id]:{...saved.configs[node.id],revision:current.configs[node.id].revision+1}}},current);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,980));await page.setViewportSize({width:1440,height:980});await page.reload();await card.waitFor();await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await card.locator('.node-caption').click();await editor.getByRole('button',{name:'生成设置',exact:true}).click();
   }
   await page.screenshot({path:path.join(out,`${providerId}-settings.png`)});
   await editor.getByRole('button',{name:'关闭生成设置',exact:true}).click();
   if(!await editor.isVisible())await card.locator('.node-caption').click();
   const before=await app.evaluate(()=>globalThis.coreCalls.length);await editor.getByRole('button',{name:'运行当前节点',exact:true}).click();const confirm=page.locator('.workflow-run-confirm');await expect(confirm).toBeVisible();assert.equal(await app.evaluate(()=>globalThis.coreCalls.length),before);
   if(providerId!=='kling')await expect(confirm).toContainText('发送声音参考');if(providerId==='volcengine-ark'||providerId==='minimax'){await expect(confirm).toContainText('发送输入视频： 2');await expect(confirm).toContainText('发送声音参考： 2');}if(providerId==='kling')await expect(confirm).toContainText('自定义多镜头');
   await page.screenshot({path:path.join(out,`${providerId}-confirmation.png`)});await confirm.getByRole('button',{name:/确认提交/}).click();
   await expect.poll(async()=>{const jobs=await call('listJobs',project.sessionId);return jobs.jobs.some(j=>j.status==='succeeded'&&j.kind==='video');},{timeout:20000}).toBe(true);
   const sent=await app.evaluate(()=>globalThis.coreCalls.at(-1));assert.equal(sent.provider,providerId);
   if(providerId==='volcengine-ark'){assert.equal(sent.body.omni_reference_task_type,'reference');assert.equal(sent.body.ratio,'4:3');assert.equal(sent.body.duration,5);assert.equal(sent.body.generate_audio,false);assert.equal(sent.body.content.filter(ref=>ref.type==='video_url').length,2);assert.equal(sent.body.content.filter(ref=>ref.type==='audio_url').length,2);}
   if(providerId==='minimax'){assert.equal(sent.body.content.filter(ref=>ref.type==='video_url').length,2);assert.equal(sent.body.content.filter(ref=>ref.type==='audio_url').length,2);}
   if(providerId==='kling'){assert.equal(sent.body.multi_shot,true);assert.equal(sent.body.multi_prompt.length,2);assert.equal(sent.body.negative_prompt,'模糊');}
   if(providerId==='aliyun-wan'){assert.equal(sent.body.parameters.shot_type,'multi');assert.match(sent.body.input.audio_url,/^oss:\/\//);assert.equal(sent.body.input.negative_prompt,'模糊');}
   if(providerId==='kling'||providerId==='minimax'){
    const state=await call('readWorkspace',project.sessionId),config=state.configs[node.id];await call('writeWorkspace',project.sessionId,{...state,configs:{...state.configs,[node.id]:{...config,videoInputMode:'last_frame',referenceVideoArtifactId:null,additionalVideoArtifactIds:[],referenceAudioArtifactId:null,additionalAudioArtifactIds:[],referenceVersionIds:[reference.id],referenceRoles:{[reference.id]:'last_frame'},shotMode:undefined,multiShots:undefined,negativePrompt:undefined,revision:config.revision+1}}},state);
    await page.reload();await card.waitFor();await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await card.locator('.node-caption').click();await expect(editor.getByLabel('视频输入方式',{exact:true})).toHaveValue('last_frame');await editor.getByRole('button',{name:'运行当前节点',exact:true}).click();await expect(confirm).toBeVisible();await confirm.getByRole('button',{name:/确认提交/}).click();await expect.poll(async()=>{const jobs=await call('listJobs',project.sessionId);return jobs.jobs.filter(j=>j.status==='succeeded').length;}).toBe(2);
    const tail=await app.evaluate(()=>globalThis.coreCalls.at(-1).body);if(providerId==='kling')assert.ok(tail.image_tail&&!tail.image);else assert.equal(tail.content[1].role,'last_frame');
   }
   await page.screenshot({path:path.join(out,`${providerId}-result.png`)});
   if(providerId==='volcengine-ark'){
    const state=await call('readWorkspace',project.sessionId);await call('writeWorkspace',project.sessionId,{...state,configs:{...state.configs,[node.id]:{...state.configs[node.id],model:'doubao-seedance-1-5-pro-251215',revision:state.configs[node.id].revision+1}}},state);
    await page.reload();await card.waitFor();await page.locator('.react-flow__controls-fitview').click();if(!await editor.isVisible())await card.locator('.node-caption').click();await editor.getByRole('button',{name:'生成设置',exact:true}).click();
    await expect(editor.getByLabel('视频声音参考',{exact:true})).toBeEnabled();await expect(editor).toContainText('当前模型不支持声音参考，请移除已有引用');await editor.getByLabel('视频声音参考',{exact:true}).selectOption('');
    await expect.poll(async()=>{const saved=(await call('readWorkspace',project.sessionId)).configs[node.id];return !saved.referenceAudioArtifactId&&!saved.additionalAudioArtifactIds.length;}).toBe(true);
   }
  }
  assert.deepEqual(errors,[]);console.log('四家视频核心能力Electron验收通过：界面配置/素材导入与试听/多参考/尾帧/多镜头/声音开关/确认摘要/实际请求/新候选，确认前零提交');
 }catch(error){if(page)await page.screenshot({path:path.join(out,'failure.png')});throw error;}finally{await app.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
