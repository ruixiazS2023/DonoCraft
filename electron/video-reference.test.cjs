const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const {initializeProject,createShot}=require('./project-store.cjs');
const {MediaLibrary,runTool}=require('./media-library.cjs');
const {videoReferenceSnapshot,readVideoReference}=require('./video-reference.cjs');
const {uploadVideoReference}=require('./video-reference-upload.cjs');
const {createArkVideoProvider}=require('./ark-video-provider.cjs');
const {normalizeInput}=require('./job-queue.cjs');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'donocraft-v2v-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const file=path.join(root,'source.mp4');await runTool('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:r=24','-t','2','-c:v','libx264','-threads','2','-pix_fmt','yuv420p',file]);const project=await initializeProject(path.join(root,'project')),shot=createShot(project,{title:'视频编辑'}),library=new MediaLibrary(project);t.after(()=>library.stop());const artifact=await library.registerArtifact(file,{shotId:shot.id});return{root,file,project,shot,library,artifact};}
test('项目视频快照、跨项目拒绝、内容篡改阻止上传、凭据仅用于私有上传',async t=>{
 const f=await fixture(t),snapshot=videoReferenceSnapshot(f.project,f.artifact.id),source=await readVideoReference(f.project,f.artifact.id,new AbortController().signal);
 assert.equal(snapshot.duration,2);assert.throws(()=>videoReferenceSnapshot({...f.project,id:randomUUID()},f.artifact.id),/不属于/);
 let requests=0;
 await assert.rejects(uploadVideoReference(source,{signal:new AbortController().signal,config:{}}),/私有 R2/);
 const {R2StorageAdapter}=require('../media-api/r2-storage-adapter.cjs');
 const endpoint='https://fixture.r2.cloudflarestorage.com';
 const storage=new R2StorageAdapter({endpoint,bucket:'private-videos',accessKeyId:'fixture-id',secretAccessKey:'fixture-secret',
  fetchImpl:async(url,init)=>{requests++;assert.match(url,/private-videos\/donocraft\/video-inputs\/[^/]+\.mp4$/);assert.equal(init.method,'PUT');assert.equal(init.redirect,'error');assert.match(init.headers.Authorization,/Credential=fixture-id/);assert.equal(init.headers['x-amz-content-sha256'],source.sha256);return new Response(null);}});
 const uploadOptions={signal:new AbortController().signal,storage};
 const url=new URL(await uploadVideoReference(source,uploadOptions));
 assert.equal(url.origin,endpoint);assert.equal(url.searchParams.get('X-Amz-Expires'),'3600');assert.ok(url.searchParams.get('X-Amz-Signature'));assert.equal(requests,1);
 await fs.appendFile(source.file,'changed');await assert.rejects(()=>readVideoReference(f.project,f.artifact.id,new AbortController().signal),/已变化/);await assert.rejects(()=>uploadVideoReference(source,uploadOptions),/已变化/);assert.equal(requests,1);
});
test('Seedance 视频输入和文字提交、原始素材保持、结果只持久化产物ID',async t=>{
 const f=await fixture(t),snapshot=videoReferenceSnapshot(f.project,f.artifact.id),reports=[],calls=[],mp4=await fs.readFile(f.file);
 const provider=createArkVideoProvider({baseUrl:'https://ark.example/api/v3',apiKey:'fixture-key',model:'doubao-seedance-2-0-260128',readReference:async()=>{},readVideoReference:(id,signal)=>readVideoReference(f.project,id,signal),uploadVideoReference:async()=> 'https://video.example/source.mp4?Signature=temporary',registerArtifact:async()=>({id:'edited-artifact'}),sleep:async()=>{},resolveHost:async()=>[{address:'8.8.8.8'}],fetchImpl:async(url,init)=>{calls.push({url,init});if(url==='https://video.example/result.mp4')return new Response(mp4,{headers:{'Content-Type':'video/mp4'}});return Response.json(init.method==='POST'?{id:'edit-task',status:'queued'}:{id:'edit-task',status:'succeeded',content:{video_url:'https://video.example/result.mp4'}});}});
 const input={kind:'video',shot:'S01',shotId:f.shot.id,script:'角色替换',prompt:'把视频中的人物换成机器人，保留动作与背景',model:'doubao-seedance-2-0-260128',aspectRatio:'16:9',durationSeconds:4,seed:null,assetRefs:[],mediaInputs:[],videoInputMode:'video',videoReference:snapshot};
 assert.deepEqual(normalizeInput(input).videoReference,snapshot);assert.equal(provider.estimateCost(input).mode,'unknown');
 const result=await provider.run(input,await require('./fixtures/provider-context.cjs').providerContext({project:f.project,job:{model:input.model},report:async value=>reports.push(value)},t));
 const body=JSON.parse(calls.find(call=>call.init.method==='POST').init.body);assert.ok(body.content.some(item=>item.type==='video_url'&&item.role==='reference_video'));assert.ok(body.content[0].text.includes('机器人'));assert.equal(result.artifactId,'edited-artifact');assert.doesNotMatch(JSON.stringify(result),/Signature|temporary/);assert.ok(reports.some(report=>report.providerStatus==='uploading_video'));assert.deepEqual(await fs.readFile(f.file),mp4);
 assert.throws(()=>provider.estimateCost({...input,durationSeconds:2}),/时长/);
 assert.throws(()=>provider.estimateCost({...input,model:'doubao-seedance-1-5-pro-251215'}),/方舟模型/);assert.throws(()=>provider.estimateCost({...input,assetRefs:[{image:{},role:'first_frame'}]}),/不能/);
});

test('Dono配置可引用真实项目视频，拒绝伪造编号，写入不生成',async t=>{
 const f=await fixture(t),{editProduction}=require('./agent-production-store.cjs'),{readWorkspace}=require('./workspace-store.cjs');
 const input={action:'config',shotId:f.shot.id,kind:'video',prompt:'按文字编辑原视频',model:'doubao-seedance-2-0-260128',aspectRatio:'16:9',durationSeconds:4,seed:'',videoInputMode:'video',referenceVideoArtifactId:f.artifact.id,canvasNodeId:null};
 const change=editProduction(f.project,input);assert.ok(change);const saved=Object.values(readWorkspace(f.project).configs).find(config=>config.referenceVideoArtifactId===f.artifact.id);assert.equal(saved.videoInputMode,'video');
 assert.throws(()=>editProduction(f.project,{...input,referenceVideoArtifactId:randomUUID()}),/不属于/);
});

test('Dono完整视频编辑工具链：发现素材与支持模型、配置节点、确认前零提交、确认后新候选且原片保留',async t=>{
 const f=await fixture(t),{JobQueue}=require('./job-queue.cjs'),{WorkflowRunner}=require('./workflow-runner.cjs'),{AgentRuntime}=require('./agent-runtime.cjs'),{defineProvider}=require('./generation-provider.cjs');
 const wav=path.join(f.root,'reference.wav');await require('./audio-smoke-fixtures.cjs').writeAudioFixture(wav);
 const audioLibrary=new (require('./audio-library.cjs').AudioArtifactLibrary)(f.project),audio=await audioLibrary.importReference(wav),audio2=await audioLibrary.importReference(wav),second=await f.library.registerArtifact(f.file,{shotId:f.shot.id});
 let submissions=0;
 const providers=[['volcengine-ark-video','doubao-seedance-2-0-260128'],['minimax-video','MiniMax-H3'],['aliyun-wan-video','wan2.7-videoedit']].map(([id,model])=>defineProvider({id,model,connectionId:randomUUID(),models:[model,...(id==='aliyun-wan-video'?['wan2.6-t2v']:[])],displayName:id,kinds:['video'],sourceType:'generated',executionLocation:'remote',realGeneration:true,sendsAssets:true,cost:{mode:'unknown'},run:async(input,context)=>{submissions++;assert.equal(input.videoInputMode,'video');assert.equal(input.videoReference.artifactId,f.artifact.id);assert.equal(input.additionalVideoReferences[0].artifactId,second.id);assert.equal(input.audioReference.artifactId,audio.artifactId);assert.equal(input.additionalAudioReferences[0].artifactId,audio2.artifactId);assert.equal(input.generateAudio,false);const artifact=await f.library.registerGeneratedArtifact(f.file,{shotId:f.shot.id,jobId:context.job.id});return{state:'succeeded',artifactId:artifact.id};}}));
 const queue=new JobQueue(f.project,{providers,defaultProviderIds:{video:providers[0].id}}),workflow=new WorkflowRunner(f.project,queue,{intervalMs:10});
 t.after(()=>{workflow.stop();queue.stop();});
 const {AgentAttachments}=require('./agent-attachments.cjs'),attachment=await new AgentAttachments(f.project,{mediaLibrary:f.library}).importProject([f.artifact.relativePath]);
 assert.deepEqual(attachment.failures,[]);assert.equal(attachment.attachments[0].artifactId,f.artifact.id);assert.equal(f.library.listArtifacts().filter(item=>item.kind==='video').length,2);
 const runtime=new AgentRuntime(f.project, { completionReviewer: require('./fixtures/completion-review.cjs'),queue,workflow,prepareJobInput:input=>input,modelFactory:()=>({model:'fixture-dono',converse:async({tools,input})=>{
  assert.match(JSON.stringify(input),new RegExp(f.artifact.id));assert.match(JSON.stringify(input),/video\/mp4/);
  const call=async(name,args)=>JSON.parse(await tools.find(tool=>tool.name===name).execute(args));
  const overview=await call('project_overview',{});assert.ok(overview.data.videoInputs.some(v=>v.artifactId===f.artifact.id&&v.sizeBytes>0&&v.mimeType==='video/mp4'));
  assert.ok(overview.data.audioInputs.some(a=>a.artifactId===audio.artifactId));
  const services=await call('generation_services_read',{});assert.equal(services.data.filter(s=>s.videoInputModels?.length).length,3);assert.deepEqual(services.data.find(s=>s.providerId==='aliyun-wan').videoInputModels,['wan2.7-videoedit']);
  const configured=await call('generation_configure',{shot:'S01',kind:'video',canvasNodeId:null,prompt:'将输入视频改为水彩风，原片保留',model:providers[0].model,connectionId:providers[0].connectionId,aspectRatio:'16:9',durationSeconds:4,seed:'',videoInputMode:'video',referenceVideoArtifactId:f.artifact.id,additionalVideoArtifactIds:[second.id],referenceAudioArtifactId:audio.artifactId,additionalAudioArtifactIds:[audio2.artifactId],generateAudio:false});
  assert.equal(configured.status,'completed');assert.equal(configured.data.node.configuration.referenceVideoArtifactId,f.artifact.id);
  const prepared=await call('canvas_prepare',{shot:null,nodeId:configured.data.node.id});assert.equal(prepared.status,'waiting');assert.equal(prepared.data.jobs[0].videoReference.artifactId,f.artifact.id);assert.equal(prepared.data.jobs[0].provider.cost.mode,'unknown');assert.equal(prepared.data.jobs[0].additionalVideoReferences[0].artifactId,second.id);assert.equal(prepared.data.jobs[0].additionalAudioReferences[0].artifactId,audio2.artifactId);return{reply:'已准备视频编辑，确认后上传原片并生成新候选。'};
 }})});
 t.after(async()=>{runtime.stopAll();workflow.stop();queue.stop();await runtime.turn?.promise;});
 await runtime.send({text:'用附件视频做水彩化，保留原片，准备确认',attachments:[f.artifact.relativePath],mode:'auto',threadId:null});await runtime.turn?.promise;
 const card=runtime.list().find(run=>run.kind==='workflow'&&run.status==='awaiting_confirmation');assert.ok(card,JSON.stringify(runtime.list().map(r=>({kind:r.kind,status:r.status,error:r.error,reply:r.reply}))));assert.equal(submissions,0);assert.equal(queue.list().length,0);
 await runtime.confirm(card.id);const deadline=Date.now()+10000;while(!queue.list().some(j=>j.status==='succeeded')&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
 assert.equal(submissions,1);const completed=queue.list().find(j=>j.status==='succeeded');assert.ok(completed);assert.ok(completed.artifactId);assert.notEqual(completed.artifactId,f.artifact.id);assert.deepEqual(await fs.readFile(f.file),await fs.readFile((await readVideoReference(f.project,f.artifact.id,new AbortController().signal)).file));
});

test('视频输入节点跳过未配置的首帧占位依赖，但保留真实或显式图片引用及画布连线', async t => {
 const f=await fixture(t),{workflowState,saveWorkflow}=require('./project-store.cjs'),{editProduction}=require('./agent-production-store.cjs'),{readWorkspace,writeWorkspace}=require('./workspace-store.cjs'),{JobQueue}=require('./job-queue.cjs'),{WorkflowRunner}=require('./workflow-runner.cjs'),{defineProvider}=require('./generation-provider.cjs');
 const graph=workflowState(f.project),video=graph.nodes.find(node=>node.data.kind==='video'),image=graph.nodes.find(node=>node.data.kind==='image');
 video.shotId=f.shot.id;saveWorkflow(f.project,graph);
 editProduction(f.project,{action:'config',shotId:f.shot.id,kind:'video',prompt:'把输入视频转为水彩风',model:'MiniMax-H3',aspectRatio:'16:9',durationSeconds:5,seed:'',videoInputMode:'video',referenceVideoArtifactId:f.artifact.id,canvasNodeId:video.id});
 const provider=defineProvider({id:'minimax-video',displayName:'MiniMax',model:'MiniMax-H3',kinds:['video'],sourceType:'generated',executionLocation:'remote',realGeneration:true,sendsAssets:true,cost:{mode:'unknown'},run:async()=>{throw new Error('no paid submission');}});
 const queue=new JobQueue(f.project,{providers:[provider],defaultProviderIds:{video:provider.id}}),runner=new WorkflowRunner(f.project,queue);
 t.after(()=>{runner.stop();queue.stop();});
 for(const scope of [{scope:'node',nodeId:video.id},{scope:'shot',shotId:f.shot.id}]){
  const preview=runner.preview(scope);assert.equal(preview.generations,1);assert.equal(preview.inputs.get(video.id).videoReference.artifactId,f.artifact.id);assert.ok(!preview.snapshot.nodes.some(node=>node.id===image.id));
 }
 assert.deepEqual(workflowState(f.project).edges,graph.edges);assert.equal(queue.list().length,0);
 const ws=readWorkspace(f.project),key=workflowState(f.project).nodes.find(node=>node.id===video.id).data.configId;
 writeWorkspace(f.project,{...ws,configs:{...ws.configs,[key]:{...ws.configs[key],referenceRoles:{[image.id]:'reference_image'}}}});
 assert.throws(()=>runner.preview({scope:'node',nodeId:video.id}),/未绑定镜头/);
 writeWorkspace(f.project,{...readWorkspace(f.project),configs:ws.configs});
 const configured=workflowState(f.project);configured.nodes.find(node=>node.id===image.id).shotId=f.shot.id;saveWorkflow(f.project,configured);
 assert.throws(()=>runner.preview({scope:'node',nodeId:video.id}),/方案|上游|生成/);
});
