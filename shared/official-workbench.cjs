const { z } = require('zod');
const documentId = z.enum(['script','storyboard','shot','assets','media','image-generator','delivery']);
const icon = z.enum(['file','film','clapperboard','image','download','workflow']);
const manifestSchema = z.object({
  api: z.literal(1),
  canvas: z.object({title:z.string().min(1).max(80),icon}).strict(),
  id: z.string().regex(/^official\.[a-z-]+$/),
  mode: z.enum(['default','recovery']),
  mainView: z.enum(['dono','recovery']),
  navigation: z.array(z.object({ id: z.enum(['canvas','preview','script']), title: z.string().min(1).max(80), icon }).strict()).max(12),
  documents: z.array(z.object({ id: documentId, title: z.string().min(1).max(80), menuTitle: z.string().min(1).max(80).optional(), icon }).strict()).max(20),
  message: z.string().max(300).optional(),
}).strict().superRefine((value, ctx) => {
  for (const list of [value.navigation,value.documents]) if (new Set(list.map(item=>item.id)).size!==list.length) ctx.addIssue({code:'custom',message:'工作台入口重复'});
  if (value.mode==='default' && value.mainView!=='dono' || value.mode==='recovery' && value.mainView!=='recovery') ctx.addIssue({code:'custom',message:'工作台组合与主视图不匹配'});
});
const DEFAULT_WORKBENCH = {
  api:1,canvas:{title:'制作画布',icon:'workflow'},id:'official.default',mode:'default',mainView:'dono',
  navigation:[{id:'canvas',title:'制作画布',icon:'workflow'},{id:'preview',title:'分镜板',icon:'film'},{id:'script',title:'项目剧本',icon:'file'}],
  documents:[{id:'script',title:'项目剧本',icon:'file'},{id:'storyboard',title:'分镜板',icon:'film'},
    {id:'shot',title:'镜头结果',menuTitle:'镜头制作',icon:'clapperboard'}, {id:'assets',title:'参考图片',icon:'image'},
    {id:'media',title:'本地媒体',icon:'film'},{id:'image-generator',title:'项目图片生成',icon:'image'},{id:'delivery',title:'成片导出',icon:'download'}],
};
const RECOVERY_WORKBENCH = {
  api:1,canvas:{title:'作品总览',icon:'workflow'},id:'official.recovery',mode:'recovery',mainView:'recovery',navigation:[],
  documents: DEFAULT_WORKBENCH.documents.filter(item=>['script','storyboard','assets','media','delivery'].includes(item.id)),
  message:'制作界面暂时无法启动。作品仍可查看、备份和导出。',
};
function parseWorkbench(value) { return manifestSchema.parse(value); }
const recoveryChannels = new Set([
  'application:repair-installation','application:workbench','application:restore-official','application:composition-status','application:restore-composition','application:restart','runtime:get-info','ui:language','clipboard:write-text',
  'window:fullscreen-status','window:fullscreen-set',
  'project:get-active','project:list-recent','project:open-recent','project:open','project:reveal-recent','project:backup','project:restore',
  'workspace:read-async','workspace:read','workspace:write','draft:read',
  'shots:list','workflow:get','workflow:measurements','workflow:production-state','workflow-runs:list',
  'jobs:list','jobs:settings','jobs:versions','agent-runs:list','memory:list','user-memory:list','plugins:list',
  'provider-settings:get','continuity:list-assets','continuity:get','continuity:asset-detail','playbook:settings-get',
  'media:list','media:artifacts','media:reveal','media:reveal-video-export','media:export-shot','media:prepare-video-export','media:video-export-status','media:cancel-video-export','media:export-video',
  'project-files:list','project-files:preview','plugins:catalog','plugins:commands',
]);
function allowRecoveryChannel(channel) { return recoveryChannels.has(channel); }
module.exports = { DEFAULT_WORKBENCH, RECOVERY_WORKBENCH, parseWorkbench, allowRecoveryChannel };
