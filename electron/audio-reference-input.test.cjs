const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {initializeProject}=require('./project-store.cjs');
const {AudioArtifactLibrary,audioReferenceSnapshot,listAudioReferences}=require('./audio-library.cjs');
const {readFrozenAudio}=require('./audio-reference-input.cjs');
const {writeAudioFixture}=require('./audio-smoke-fixtures.cjs');

test('外部WAV/MP3引用可持久化和冻结，跨项目、伪装文件、超时长、篡改及失效会话不会发送或留下记录',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'audio-ref-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
 const project=await initializeProject(path.join(root,'project')),library=new AudioArtifactLibrary(project),signal=new AbortController().signal;
 for(const ext of ['wav','mp3']){
  const source=path.join(root,`voice.${ext}`);await writeAudioFixture(source);
  const ref=await library.importReference(source,signal);assert.equal(ref.jobId,null);assert.equal(ref.mimeType,ext==='wav'?'audio/wav':'audio/mpeg');
  assert.deepEqual(audioReferenceSnapshot(project,ref.artifactId),ref);assert.ok(listAudioReferences(project).some(item=>item.artifactId===ref.artifactId));
  const read=async id=>({...audioReferenceSnapshot(project,id),file:await library.preview(id)});
  assert.deepEqual(await readFrozenAudio(ref,read,signal),await fs.readFile(source));
  assert.throws(()=>audioReferenceSnapshot({...project,id:randomUUID()},ref.artifactId),/当前项目/);
  await assert.rejects(library.importReference(source,signal,()=>{throw Error('会话失效');}),/会话失效/);
  const copied=await library.preview(ref.artifactId);await fs.appendFile(copied,'changed');await assert.rejects(readFrozenAudio(ref,read,signal),/声音参考/);
 }
 assert.equal(listAudioReferences(project).length,2);
 const bad=path.join(root,'bad.wav');await fs.writeFile(bad,'not WAV');await assert.rejects(library.importReference(bad,signal));
 const short=path.join(root,'short.wav');await writeAudioFixture(short,1);await assert.rejects(library.importReference(short,signal));
 assert.equal(listAudioReferences(project).length,2);
});

test('音频读取期间增长时使用有界快照，导入和发送均拒绝，不产生额外素材',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'audio-growth-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
 const project=await initializeProject(path.join(root,'project')),library=new AudioArtifactLibrary(project),signal=new AbortController().signal,source=path.join(root,'source.wav');
 await writeAudioFixture(source);
 const reference=await library.importReference(source,signal),stored=await library.preview(reference.artifactId),realOpen=fs.open;
 t.mock.method(fs,'open',async(...args)=>{
  const handle=await realOpen(...args);if(![source,stored].includes(args[0]))return handle;
  const stat=handle.stat.bind(handle),read=handle.read.bind(handle);let size;
  handle.stat=async()=>{const info=await stat();size=info.size;await fs.appendFile(args[0],Buffer.alloc(256));return info;};
  handle.readFile=async()=>assert.fail('不得使用无界readFile');
  handle.read=async(buffer,...rest)=>{assert.ok(buffer.length<=size+1);return read(buffer,...rest);};return handle;
 });
 await assert.rejects(library.importReference(source,signal),/源文件已变化/);
 await assert.rejects(readFrozenAudio(reference,async()=>({...reference,file:stored}),signal),/声音参考/);
 assert.equal(listAudioReferences(project).length,1);
});
