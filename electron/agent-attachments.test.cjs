const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { AgentAttachments, TEXT_BUDGET } = require('./agent-attachments.cjs');
const { initializeProject } = require('./project-store.cjs');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-attachments-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, 'project'));
  return { root, project, store: new AgentAttachments(project) };
}

test('selected images and text become project-owned files and real bounded model content', async t => {
  const { root, project, store } = await setup(t);
  const textFile = path.join(root, '剧本.txt');
  await fs.writeFile(textFile, '雨夜，车站。她手里是一张红色车票。');
  const result = await store.import([textFile, path.join(__dirname, 'fixtures/reference.png')]);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.attachments.map(file => file.kind), ['text', 'image']);
  await fs.rm(textFile);
  const context = await store.read(result.attachments.map(file => file.relativePath));
  assert.match(context.text, /红色车票/);
  assert.match(context.images[0], /^data:image\/jpeg;base64,/);
  const metadata = await sharp(Buffer.from(context.images[0].split(',')[1], 'base64')).metadata();
  assert.ok(metadata.width <= 1600 && metadata.height <= 1600);
  assert.equal(context.attachments[0].truncated, false);
  assert.ok(!context.text.includes(root), 'local source paths never enter model context');
  assert.ok(await fs.stat(path.join(project.rootPath, result.attachments[1].relativePath)));
});

test('text truncation is explicit and all files share one context budget', async t => {
  const { root, store } = await setup(t);
  const source = path.join(root, 'long.md');
  await fs.writeFile(source, '长'.repeat(TEXT_BUDGET + 100));
  const result = await store.import([source, source]);
  const context = await store.read(result.attachments.map(file => file.relativePath));
  assert.deepEqual(context.attachments.map(file => file.includedCharacters), [TEXT_BUDGET, 0]);
  assert.ok(context.attachments.every(file => file.truncated));
  assert.equal(context.attachments[0].characters, TEXT_BUDGET + 100);
});

test('unsupported, binary, oversized, empty and disguised images report per-file errors', async t => {
  const { root, store } = await setup(t);
  const inputs = [['document.pdf', '%PDF-1.7'], ['binary.txt', Buffer.from([0, 1, 2])], ['large.txt', 'x'.repeat(1024 * 1024 + 1)], ['empty.txt', ''], ['fake.png', 'not an image']];
  for (const [name, data] of inputs) await fs.writeFile(path.join(root, name), data);
  const result = await store.import(inputs.map(([name]) => path.join(root, name)));
  assert.equal(result.attachments.length, 0);
  assert.equal(result.failures.length, inputs.length);
  assert.match(result.failures[0].error, /暂不支持/);
  assert.match(result.failures[1].error, /二进制/);
  assert.match(result.failures[2].error, /1 MB/);
});

test('attachment reads reject traversal, unrelated files and symlinks; project changes roll back imports', async t => {
  const { root, project, store } = await setup(t);
  const source = path.join(root, 'local.txt');
  await fs.writeFile(source, 'local');
  await assert.rejects(store.read(['../local.txt']), /附件列表无效/);
  await assert.rejects(store.read(['local.txt']), /附件列表无效/);
  await assert.rejects(store.read([source]), /附件列表无效/);
  const imported = await store.import([source]);
  const relative = imported.attachments[0].relativePath;
  await fs.rm(path.join(project.rootPath, relative));
  await fs.symlink(source, path.join(project.rootPath, relative));
  await assert.rejects(store.read([relative]), /移出项目/);
  const other = await initializeProject(path.join(root, 'other'));
  await assert.rejects(new AgentAttachments(other).read([relative]), /移出项目/);
  const before = await fs.readdir(path.join(project.rootPath, 'attachments'));
  let checks = 0;
  const canceled = await store.import([source], { assertCurrent: () => { if (++checks === 3) throw new Error('项目会话已失效'); } });
  assert.equal(canceled.attachments.length, 0);
  assert.match(canceled.failures[0].error, /项目会话已失效/);
  assert.deepEqual(await fs.readdir(path.join(project.rootPath, 'attachments')), before);
});

test('UTF-16 BOM is decoded, duplicate references and batches beyond the limit are rejected', async t => {
  const { root, store } = await setup(t);
  const source = path.join(root, '字幕.srt');
  await fs.writeFile(source, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('你好，车站。', 'utf16le')]));
  const imported = await store.import([source]);
  const relative = imported.attachments[0].relativePath;
  assert.match((await store.read([relative])).text, /你好，车站/);
  await assert.rejects(store.read([relative, relative]), /附件列表无效/);
  await assert.rejects(store.import(Array(9).fill(source)), /1 至 8/);
});

test('project files become bounded attachment snapshots without exposing paths or changing originals', async t => {
  const { project, store } = await setup(t);
  await fs.mkdir(path.join(project.rootPath, '素材'));
  const original = path.join(project.rootPath, '素材', '剧本.txt');
  await fs.writeFile(original, '项目原文：红色车票');
  await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), path.join(project.rootPath, '素材', '参考.png'));
  const result = await store.importProject(['素材/剧本.txt', '素材/参考.png']);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.attachments.map(file => file.kind), ['text', 'image']);
  assert.equal(await fs.readFile(original, 'utf8'), '项目原文：红色车票');
  await fs.writeFile(original, '后续改稿');
  const context = await store.read(result.attachments.map(file => file.relativePath));
  assert.match(context.text, /红色车票/);
  assert.ok(!context.text.includes(project.rootPath));
  assert.equal(context.images.length, 1);
});

test('project attachment entry rejects traversal, absolute paths, internal files, links and stale sessions', async t => {
  const { root, project, store } = await setup(t);
  const external = path.join(root, 'outside.txt');
  await fs.writeFile(external, 'outside');
  await fs.symlink(external, path.join(project.rootPath, 'link.txt'));
  for (const paths of [['../outside.txt'], [external], ['.donocraft/private.txt'], ['link.txt'], [], Array(9).fill('a.txt'), ['a.txt', 'a.txt'], [null]]) {
    await assert.rejects(store.importProject(paths));
  }
  await fs.writeFile(path.join(project.rootPath, 'note.txt'), 'note');
  let checks = 0;
  await assert.rejects(store.importProject(['note.txt'], { assertCurrent: () => { if (++checks === 2) throw new Error('项目会话已失效'); } }), /项目会话已失效/);
  assert.ok(!(await fs.readdir(project.rootPath)).includes('attachments'));
  await fs.writeFile(path.join(project.rootPath, 'bad.pdf'), '%PDF-1.7');
  const unsupported = await store.importProject(['bad.pdf']);
  assert.equal(unsupported.attachments.length, 0);
  assert.match(unsupported.failures[0].error, /暂不支持/);
});

test('视频附件只导入项目、不生成或上传，上下文只有真实视频编号和规格，重读及复用保持', async t => {
  const {root,project}=await setup(t),{MediaLibrary,runTool}=require('./media-library.cjs'),{openDatabase}=require('./project-store.cjs');
  const library=new MediaLibrary(project);t.after(()=>library.stop());const store=new AgentAttachments(project,{mediaLibrary:library}),source=path.join(root,'片段.mp4');
  await runTool('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:r=24','-t','2','-c:v','libx264','-threads','2','-pix_fmt','yuv420p',source]);
  const result=await store.import([source]);assert.deepEqual(result.failures,[]);const video=result.attachments[0];assert.equal(video.kind,'video');assert.ok(video.artifactId);assert.equal(video.duration,2);assert.equal(video.width,1280);
  let freshChecks=0;const aborted=await store.import([source],{assertCurrent:()=>{if(++freshChecks===3)throw new Error('项目会话已失效');}});assert.equal(aborted.attachments.length,0);assert.match(aborted.failures[0].error,/项目会话已失效/);assert.equal(library.listArtifacts().length,1);assert.equal((await fs.readdir(path.join(project.rootPath,'exports/videos/unassigned'))).length,1);
  await fs.rm(source);const read=await store.read([video.relativePath]);assert.equal(read.attachments[0].name,'片段.mp4');assert.equal(read.attachments[0].artifactId,video.artifactId);assert.equal(read.images.length,0);assert.match(read.text,/artifactId/);assert.ok(!read.text.includes(root));assert.ok(!read.text.includes('base64'));assert.doesNotMatch(read.text,/"imageIndex"\s*:/);
  const reused=await store.importProject([video.relativePath]);assert.equal(reused.attachments[0].artifactId,video.artifactId);assert.equal(library.listArtifacts().length,1);
  let checks=0;const canceled=await store.import([path.join(project.rootPath,video.relativePath)],{assertCurrent:()=>{if(++checks===2)throw new Error('项目会话已失效');}});assert.equal(canceled.attachments.length,0);assert.match(canceled.failures[0].error,/项目会话已失效/);
  const db=openDatabase(project.rootPath);try{assert.equal(db.prepare('SELECT count(*) AS n FROM generation_jobs').get().n,0);}finally{db.close();}
  const other=await initializeProject(path.join(root,'other'));await assert.rejects(new AgentAttachments(other).read([video.relativePath]),/不属于/);
  await fs.appendFile(path.join(project.rootPath,video.relativePath),'changed');await assert.rejects(store.read([video.relativePath]),/已变化/);
  const mov=path.join(root,'片段.MOV');await runTool('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:r=24','-t','2','-c:v','libx264','-threads','2','-pix_fmt','yuv420p',mov]);
  const importedMov=await store.import([mov]);assert.deepEqual(importedMov.failures,[]);assert.equal(importedMov.attachments[0].mimeType,'video/quicktime');assert.match(importedMov.attachments[0].relativePath,/\.mov$/);assert.equal((await store.read([importedMov.attachments[0].relativePath])).attachments[0].name,'片段.MOV');
});

test('无效、超限、短片及错误容器的视频附件拒绝，登记失败不留素材', async t => {
 const {root,project}=await setup(t),{MediaLibrary,runTool}=require('./media-library.cjs');const library=new MediaLibrary(project);t.after(()=>library.stop());const store=new AgentAttachments(project,{mediaLibrary:library});
 const tooLarge=path.join(root,'large.mp4');const handle=await fs.open(tooLarge,'w');await handle.truncate(200*1024*1024+1);await handle.close();
 const fake=path.join(root,'fake.mov');await fs.writeFile(fake,'not a video');const short=path.join(root,'short.mp4');await runTool('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:r=24','-t','1','-c:v','libx264','-threads','2','-pix_fmt','yuv420p',short]);
 const disguised=path.join(root,'wrong.mp4');await runTool('ffmpeg',['-v','error','-stream_loop','1','-i',short,'-c','copy','-f','matroska',disguised]);
 const result=await store.import([tooLarge,fake,short,disguised]);assert.equal(result.attachments.length,0);assert.equal(result.failures.length,4);assert.match(result.failures[0].error,/200MB/);assert.match(result.failures[3].error,/格式|容器/);assert.equal(library.listArtifacts().length,0);
});
