const fs=require('node:fs'),path=require('node:path');
const root=process.env.DONOCRAFT_SMOKE_ROOT;
const providerId=process.env.DONOCRAFT_VIDEO_SMOKE_PROVIDER || 'volcengine-ark';
const moduleFile=providerId==='minimax'?'./minimax-video-provider.cjs':providerId==='aliyun-wan'?'./cloud-video-providers.cjs':'./ark-video-provider.cjs',factory=providerId==='minimax'?'createMiniMaxVideoProvider':providerId==='aliyun-wan'?'createCloudVideoProvider':'createArkVideoProvider';
const ark=require(moduleFile),original=ark[factory];
ark[factory]=options=>original({...options,uploadVideoReference:async reference=>{globalThis.videoInputUploaded=reference.artifactId;return 'https://media.example/input.mp4';},sleep:async()=>{},resolveHost:async()=>[{address:'8.8.8.8'}],fetchImpl:async(url,init)=>{
 if(url==='https://media.example/edited.mp4')return new Response(fs.readFileSync(path.join(root,'input.mp4')),{headers:{'Content-Type':'video/mp4'}});
 if(init.method==='POST'){const body=JSON.parse(init.body);if(!(body.content || body.input.media).some(item=>item.type==='video'||item.type==='video_url'&&item.role==='reference_video'))throw new Error('缺少视频输入');globalThis.videoInputSubmitted=body;return Response.json(providerId==='minimax'?{task_id:'123456789'}:providerId==='aliyun-wan'?{output:{task_id:'video-edit-fixture',task_status:'PENDING'}}:{id:'video-edit-fixture',status:'queued'});}
 return Response.json(providerId==='minimax'?{task:{id:'123456789',status:'succeeded',content:{url:'https://media.example/edited.mp4'}}}:providerId==='aliyun-wan'?{output:{task_id:'video-edit-fixture',task_status:'SUCCEEDED',video_url:'https://media.example/edited.mp4'}}:{id:'video-edit-fixture',status:'succeeded',content:{video_url:'https://media.example/edited.mp4'}});
}});
require('./workspace-smoke-bootstrap.cjs');
require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path.join(root,'input.mp4')]});
