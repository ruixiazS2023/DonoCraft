const { z } = require('zod');
const videoControlFields = {
  videoTaskType: z.enum(['reference','edit','extend']).optional(),
  generateAudio: z.boolean().optional(),
  negativePrompt: z.string().max(2500).refine(value=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)).optional(),
  shotMode: z.enum(['single','multi','custom']).optional(),
  multiShots: z.array(z.object({prompt:z.string().max(512),durationSeconds:z.number().int().min(1).max(15)}).strict()).min(1).max(6).optional(),
};
const videoControlsSchema = z.object(videoControlFields);
function validateVideoControls(providerId, input, model, resolution) {
  const caps=require('./video-services.cjs').videoCapabilities(providerId,model,resolution);
  videoControlsSchema.parse(input);
  if(!caps.aspectRatios.includes(input.aspectRatio))throw new Error('所选视频模型不支持该画幅');
  if(input.generateAudio!==undefined&&!caps.audioToggle)throw new Error('所选模型不支持原生声音开关');
  if(input.negativePrompt && (!caps.negativePrompt || input.negativePrompt.length>caps.negativePrompt))throw new Error('所选模型不支持该负面提示词或超出长度限制');
  if(input.videoTaskType && !caps.taskTypes.includes(input.videoTaskType))throw new Error('所选模型不支持该视频任务类型');
  if(input.videoTaskType && !input.videoReference)throw new Error('视频任务类型需要输入视频');
  const mode=input.shotMode || 'single';
  if(mode!=='single'&&!caps.multiShot)throw new Error('所选模型不支持多镜头生成');
  if(mode==='custom'&&(providerId!=='kling'||!input.multiShots?.length))throw new Error('自定义多镜头需要可灵3.0及分镜内容');
  if(input.multiShots?.length && mode!=='custom')throw new Error('请切换到自定义多镜头再使用分镜内容');
  if(mode==='custom'&&input.multiShots.some(shot=>!shot.prompt.trim()))throw new Error('请填写每个分镜的生成内容');
  if(mode==='custom'&&input.multiShots.reduce((sum,shot)=>sum+shot.durationSeconds,0)!==input.durationSeconds)throw new Error('各分镜时长之和必须等于总生成时长');
  const frames=[...(input.assetRefs||[]).filter(ref=>ref.image),...(input.mediaInputs||[]),...(input.pendingImageRoles||[]).map(role=>({role}))];
  if(providerId==='kling'&&mode!=='single'&&frames.some(ref=>ref.role==='last_frame'))throw new Error('可灵多镜头不能同时控制尾帧');
  if(providerId==='kling'&&model==='kling-v2-6'&&resolution==='720p'&&input.generateAudio!==false)throw new Error('可灵2.6标准720p需关闭原生声音，音画生成请选择1080p');
  if(providerId==='kling'&&model==='kling-v2-6'&&frames.some(ref=>ref.role==='last_frame')&&resolution!=='1080p')throw new Error('可灵2.6尾帧需要1080p专业模式');
}
module.exports={videoControlFields,videoControlsSchema,validateVideoControls};
