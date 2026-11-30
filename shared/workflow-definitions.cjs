// Pure definitions shared by the canvas, Agent tools and the execution engine.
const definitions = Object.freeze({
  extension: { label:'扩展节点',menuLabel:'扩展节点',tone:'green',input:null,output:null },
  script: { label: '剧本输入', menuLabel: '文本输入', tone: 'amber', input: null,
    output: { id: 'script:out', type: 'text', label: '剧本文本' } },
  image: { label: '图片生成', menuLabel: '图片生成', tone: 'cyan',
    input: { id: 'image:in', accepts: ['text', 'reference-image'], label: '剧本 / 参考图' },
    output: { id: 'image:out', type: 'image', label: '生成图片' } },
  video: { label: '视频生成', menuLabel: '视频生成', tone: 'blue',
    input: { id: 'video:in', accepts: ['text', 'image', 'reference-image'], label: '剧本 / 首帧图片' },
    output: { id: 'video:out', type: 'video', label: '生成视频' } },
  audio: { label: '台词配音', menuLabel: '台词配音', tone: 'amber',
    input: { id: 'audio:in', accepts: ['text'], label: '剧本上下文' },
    output: { id: 'audio:out', type: 'audio', label: '角色配音' } },
  review: { label: '镜头审核', menuLabel: '审核输出', tone: 'green',
    input: { id: 'review:in', accepts: ['image', 'video', 'audio'], label: '待审核媒体' }, output: null },
});
const referenceDefinition = { ...definitions.image, input: null,
  output: { id: 'image:out', type: 'reference-image', label: '本地参考图' } };
const videoReferenceDefinition = { ...definitions.video, input: null,
  output: { id: 'video:out', type: 'video', label: '本地视频素材' } };

function extensionDefinition(extension) {
  return {label:extension.title,menuLabel:extension.title,tone:'green',input:extension.input,output:extension.output};
}
function validateExtension(value) {
  if(!value||typeof value!=='object'||JSON.stringify(value).length>32000||typeof value.pluginId!=='string'||typeof value.version!=='string'||typeof value.name!=='string'||typeof value.title!=='string'||!Number.isInteger(value.typeVersion))throw new Error('扩展节点定义无效');
  const types=['text','json','image','video','audio','reference-image'];
  for(const port of [value.input,value.output])if(port!==null&&(!port||typeof port.id!=='string'||typeof port.label!=='string'||(port.accepts?!Array.isArray(port.accepts)||port.accepts.some(t=>!types.includes(t)):!types.includes(port.type))))throw new Error('扩展节点端口无效');
  return value;
}
function definitionFor(data) {
  if(data?.kind==='extension')return data.extension?extensionDefinition(data.extension):definitions.extension;
  if (data?.referenceVersionId) return data.kind === 'image' ? referenceDefinition : null;
  if (data?.mediaArtifactId) return data.kind === 'video' ? videoReferenceDefinition : null;
  return Object.hasOwn(definitions, data?.kind) ? definitions[data.kind] : null;
}

function connectionError(nodes, edges, connection) {
  const source = nodes.find(node => node.id === connection.source);
  const target = nodes.find(node => node.id === connection.target);
  if (!source || !target || source.id === target.id) return '连接节点无效';
  if(source.data.unknownType || target.data.unknownType)return null; // Retain opaque legacy edges; execution still refuses the unknown node.
  const output = definitionFor(source.data)?.output;
  const input = definitionFor(target.data)?.input;
  if (!output || !input || !input.accepts.includes(output.type)) return '这两种节点不能这样连接';
  if ((connection.sourceHandle != null && connection.sourceHandle !== output.id) ||
      (connection.targetHandle != null && connection.targetHandle !== input.id)) return '流程连接端口与节点类型不匹配';
  if (edges.some(edge => edge.source === source.id && edge.target === target.id)) return '这两个节点已经连接';
  if (output.type === 'text' && edges.some(edge => edge.target === target.id &&
      definitionFor(nodes.find(node => node.id === edge.source)?.data)?.output?.type === 'text')) {
    return '一个生成节点只能连接一个剧本输入';
  }
  const seen = new Set();
  const visits = id => {
    if (id === source.id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return edges.filter(edge => edge.source === id).some(edge => visits(edge.target));
  };
  return visits(target.id) ? '流程存在循环连接，无法运行' : null;
}

function validateGraph(nodes, edges) {
  const checked = [];
  for (const edge of edges) {
    const error = connectionError(nodes, checked, edge);
    if (error) throw new Error(error);
    checked.push(edge);
  }
}

module.exports = { extensionDefinition, validateExtension, definitions, definitionFor, connectionError, validateGraph };
