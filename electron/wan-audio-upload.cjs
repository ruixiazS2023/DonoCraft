const { GenerationProviderError } = require('./generation-provider.cjs');
const { readFrozenAudio } = require('./audio-reference-input.cjs');

async function uploadWanAudio(reference, { baseUrl, apiKey, model, readAudioReference, fetchImpl, signal }) {
  const bytes = await readFrozenAudio(reference, readAudioReference, signal);
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
  let response, reader;
  try {
    response = await fetchImpl(`${baseUrl}/uploads?action=getPolicy&model=${encodeURIComponent(model)}`, {
      method:'GET', redirect:'error', signal:scoped, headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json',Accept:'application/json'},
    });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 65536) throw new Error();
    reader = response.body.getReader();
    const chunks = []; let total = 0;
    const cancel = () => { void reader.cancel().catch(() => {}); };
    scoped.addEventListener('abort',cancel,{once:true});
    try {
      while (true) { const chunk=await reader.read();scoped.throwIfAborted();if(chunk.done)break;total+=chunk.value.length;if(total>65536)throw new Error();chunks.push(Buffer.from(chunk.value)); }
    } finally { scoped.removeEventListener('abort',cancel);await reader.cancel().catch(()=>{}); }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8')).data;
    const host = new URL(data.upload_host);
    if (host.protocol !== 'https:' || !/^dashscope-file-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(host.hostname) || host.username || host.password || host.port || host.pathname !== '/' || host.search || host.hash) throw new Error();
    if (!/^dashscope-instant\/[A-Za-z0-9/_-]{1,400}$/.test(data.upload_dir) || data.upload_dir.includes('..') || !Number.isFinite(data.max_file_size_mb) || bytes.length > data.max_file_size_mb*1024*1024) throw new Error();
    const fileName=`${reference.sha256}.${reference.mimeType === 'audio/wav' ? 'wav' : 'mp3'}`, key=`${data.upload_dir}/${fileName}`;
    const fields = { OSSAccessKeyId:data.oss_access_key_id, policy:data.policy, Signature:data.signature, key, success_action_status:'200',
      ...(data.x_oss_object_acl ? {'x-oss-object-acl':data.x_oss_object_acl} : {}), ...(data.x_oss_forbid_overwrite ? {'x-oss-forbid-overwrite':data.x_oss_forbid_overwrite} : {}) };
    const form=new FormData();
    for(const [name,value]of Object.entries(fields)){if(typeof value!=='string'||!value||value.length>12000)throw new Error();form.append(name,value);}
    form.append('file',new Blob([bytes],{type:reference.mimeType}),fileName);
    response = await fetchImpl(host.href,{method:'POST',body:form,redirect:'error',credentials:'omit',signal:scoped});
    await response.body?.cancel();
    if(!response.ok)throw new Error();
    return `oss://${key}`;
  } catch { throw new GenerationProviderError(signal.aborted ? 'cancelled' : 'input', signal.aborted ? '声音参考上传已取消' : '万相声音参考上传失败，请核对配置和音频后重新准备', {retryable:false}); }
  finally { if (!reader) await response?.body?.cancel().catch(()=>{}); }
}
module.exports = { uploadWanAudio };
