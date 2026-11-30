const fs=require('node:fs'),path=require('node:path');
const root=process.env.DONOCRAFT_SMOKE_ROOT;
globalThis.coreCalls=[];globalThis.coreUploads=[];
for(const [file,factory,id]of [['./ark-video-provider.cjs','createArkVideoProvider','volcengine-ark'],['./minimax-video-provider.cjs','createMiniMaxVideoProvider','minimax'],['./cloud-video-providers.cjs','createCloudVideoProvider',null]]){
 const module=require(file),original=module[factory];
 module[factory]=options=>{const provider=id||options.providerId;return original({...options,sleep:async()=>{},resolveHost:async()=>[{address:'8.8.8.8'}],uploadVideoReference:async ref=>{globalThis.coreUploads.push(ref.artifactId);return `https://media.example/input/${ref.artifactId}`;},fetchImpl:async(url,init)=>{
  if(url==='https://media.example/result.mp4')return new Response(fs.readFileSync(path.join(root,'output.mp4')),{headers:{'Content-Type':'video/mp4'}});
  if(url.includes('/uploads?'))return Response.json({data:{upload_host:'https://dashscope-file-fixture.oss-cn-beijing.aliyuncs.com',upload_dir:'dashscope-instant/fixture/2026-10-15',max_file_size_mb:15,policy:'fixture-policy',signature:'fixture-signature',oss_access_key_id:'fixture-temporary-key'}});
  if(url.startsWith('https://dashscope-file-fixture.')){globalThis.coreUploads.push('wan-audio');return new Response('');}
  if(init.method==='POST'){globalThis.coreCalls.push({provider,body:JSON.parse(init.body)});return Response.json(provider==='minimax'?{task_id:'123456789'}:provider==='volcengine-ark'?{id:'core-task',status:'queued'}:provider==='kling'?{code:0,data:{task_id:'core-task',task_status:'submitted'}}:{output:{task_id:'core-task',task_status:'PENDING'}});}
  return Response.json(provider==='minimax'?{task:{id:'123456789',status:'succeeded',content:{url:'https://media.example/result.mp4'}}}:provider==='volcengine-ark'?{id:'core-task',status:'succeeded',content:{video_url:'https://media.example/result.mp4'}}:provider==='kling'?{code:0,data:{task_id:'core-task',task_status:'succeed',task_result:{videos:[{url:'https://media.example/result.mp4'}]}}}:{output:{task_id:'core-task',task_status:'SUCCEEDED',video_url:'https://media.example/result.mp4'}});
 }});};
}
require('./workspace-smoke-bootstrap.cjs');
let audio=0,video=0;
require('electron').dialog.showOpenDialog=async(_window,options)=>({canceled:false,filePaths:[options.title.includes('声音')?path.join(root,`audio-${++audio%2?1:2}.wav`):options.title.includes('参考图')?path.join(__dirname,'fixtures/reference.png'):path.join(root,`input-${++video%2?1:2}.mp4`)]});
