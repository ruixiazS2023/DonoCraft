"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, AtSign, ChevronDown, Clapperboard, Clock3, Cpu, Layers, Link2, Minimize2, RectangleHorizontal, SlidersHorizontal, X } from 'lucide-react';
import { useWorkspace } from './workspace-provider';
import { CameraMovementPicker } from './camera-movement-picker';
import { isActiveJob, jobProgressLabel } from '../lib/agent-feedback';
import { CanvasVoicePicker } from './canvas-voice-picker';
import { VideoGenerationControls } from './video-generation-controls';
import { VideoSpecificationFields } from './video-specification-fields';
import { VideoInputPicker } from './video-input-picker';
import { VideoAudioReferencePicker } from './video-audio-reference-picker';
import { GenerationModelFields, generationChannel } from './generation-model-fields';
import type { ProviderSettings } from '../lib/desktop-bridge';
import { getDesktopBridge, type AssetTarget, type CreationOptions, type GenerationConfig, type LocalContinuityAsset } from '../lib/desktop-bridge';
import { videoFrameCapabilities, videoCapabilities } from '../../shared/video-services.cjs';
import { shotNodeLabel } from '../../shared/shot-node-label.cjs';

const assetViews = { front: '正面', side: '侧面', back: '背面', expression: '表情', outfit: '服装', scene: '场景全景', detail: '细节' };
type ReferenceRole = 'reference_image' | 'first_frame' | 'last_frame';
type VideoInputMode = NonNullable<CreationOptions['videoInputMode']>;

export function CanvasNodeEditor({ nodeId, defaultModel, onRun, disabled, onClose }: {
  nodeId: string; defaultModel: string; onRun: (id: string, trigger: HTMLButtonElement) => void; disabled: boolean;
  onClose: () => void;
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const modelPicker = useRef<HTMLDivElement>(null);
  const referencesPicker = useRef<HTMLDetailsElement>(null);
  const settingsId = useId();
  const guidanceId = useId();
  const modelPickerId = useId();
  const [assets, setAssets] = useState<LocalContinuityAsset[]>([]);
  const [referenceError, setReferenceError] = useState('');
  const [settings, setSettings] = useState<ProviderSettings>();
  useEffect(() => {
    let alive = true;
    void getDesktopBridge()?.getProviderSettings().then(value => { if (alive) setSettings(value); }).catch(() => {});
    return () => { alive = false; };
  }, [ws.modelSettingsRevision]);
  useEffect(() => {
    let active = true;
    if (ws.project) void getDesktopBridge()!.listProjectAssets(ws.project.sessionId)
      .then(value => { if (active) setAssets(value.filter(asset => asset.latestVersion.image)); })
      .catch(() => { if (active) setReferenceError('资产读取失败'); });
    return () => { active = false; };
  }, [ws.project?.sessionId]);
  const savedNode = ws.workflow.nodes.find(item => item.id === nodeId);
  const node = savedNode && { ...savedNode, data: { ...savedNode.data, label: shotNodeLabel(savedNode, ws.shots.find(shot => shot.id === savedNode.shotId), ws.state.configs[savedNode.data.configId || '']) } };
  const config = node?.data.configId ? ws.state.configs[node.data.configId] : undefined;
  if (!node) return null;
  const sources = ws.workflow.edges.filter(edge => edge.target === nodeId).flatMap(edge => {
    const source = ws.workflow.nodes.find(item => item.id === edge.source);
    if (!source || source.data.kind !== 'image') return [];
    const job = ws.jobs.find(item => item.nodeId === source.id);
    const preview = source.data.referenceVersionId ? `donocraft-asset://app/${ws.project?.sessionId}/${source.data.referenceVersionId}`
      : job?.kind === 'image' ? job.artifactPreviewUrl : null;
    return [{ id: source.id, versionId: source.data.referenceVersionId, label: shotNodeLabel(source, ws.shots.find(shot => shot.id === source.shotId), ws.state.configs[source.data.configId || '']), preview, generated: !source.data.referenceVersionId }];
  });
  const values: NonNullable<typeof node.data.generationDraft> = config || node.data.generationDraft || { prompt: '', model: '', aspectRatio: '16:9', durationSeconds: 8 };
  const update = (fields: Partial<Pick<GenerationConfig, 'prompt' | 'model' | 'aspectRatio' | 'durationSeconds'> & CreationOptions & { assetTarget?: AssetTarget }>) => {
    if (config) ws.updateConfig(config, fields);
    else if (node.shotId) {
      const base = ws.configFor(node.shotId, node.data.kind as 'image' | 'video' | 'audio');
      ws.updateConfig({ ...base, ...values, id: nodeId }, fields);
      ws.updateWorkflow({ ...ws.workflow, nodes: ws.workflow.nodes.map(item => item.id === nodeId
        ? { ...item, data: { ...item.data, configId: nodeId } } : item) });
    } else ws.updateWorkflow({ ...ws.workflow, nodes: ws.workflow.nodes.map(item => item.id === nodeId
      ? { ...item, data: { ...item.data, generationDraft: { ...values, ...fields } } } : item) });
  };
  const channel = generationChannel(settings, node.data.kind as 'image' | 'video' | 'audio', values);
  const model = values.model || channel?.model || '选择模型';
  const referenced = (values.referenceVersionIds || []).map(versionId => ({ versionId,
    name: assets.find(asset => asset.latestVersion.id === versionId)?.name || '参考图',
    previewUrl: `donocraft-asset://app/${ws.project?.sessionId}/${versionId}` }));
  const referenceKeys = [...sources.map(source => source.id), ...referenced.map(asset => asset.versionId)];
  const roleFor = (key: string): ReferenceRole => values.referenceRoles?.[key] ||
    values.referenceRoles?.[sources.find(source => source.id === key)?.versionId || ''] ||
    (sources.length === 1 && sources[0].id === key && sources[0].generated ? 'first_frame' : 'reference_image');
  const referenceEntries = [
    ...sources.map(source => ({ key: source.id, name: source.label, previewUrl: source.preview, source: true })),
    ...referenced.filter(asset => !sources.some(source => source.versionId === asset.versionId)).map(asset => ({ key: asset.versionId, name: asset.name, previewUrl: asset.previewUrl, source: false })),
  ].map(item => ({ ...item, role: roleFor(item.key) }));
  const firstFrame = referenceEntries.find(item => item.role === 'first_frame');
  const lastFrame = referenceEntries.find(item => item.role === 'last_frame');
  const frameIdentity = (key: string) => sources.find(source => source.id === key)?.versionId || key;
  const videoInputMode: VideoInputMode = values.videoInputMode || (lastFrame ? firstFrame ? 'first_last_frame' : 'last_frame' : firstFrame ? 'first_frame' : referenceEntries.length ? 'reference' : 'text');
  const videoProviderId = channel?.providerId === 'custom' ? (channel.protocol === 'ark' ? 'volcengine-ark' : 'custom') : channel?.providerId;
  const frameCapabilities = videoFrameCapabilities(videoProviderId, model);
  const videoInputSupported = require('../../shared/video-services.cjs').videoInputSupported(videoProviderId, model);
  const caps = videoCapabilities(videoProviderId,model,values.resolution || channel?.billing?.resolution);
  const usesFrames = ['first_frame', 'last_frame', 'first_last_frame'].includes(videoInputMode);
  let controlError='';
  if(node.data.kind==='video')try{require('../../shared/video-generation-controls.cjs').validateVideoControls(videoProviderId,{...values,assetRefs:referenceEntries.map(ref=>({role:ref.role,image:{}})),videoReference:values.referenceVideoArtifactId?{}:null},model,values.resolution||channel?.billing?.resolution||'720p');}catch(error){controlError=error instanceof Error?error.message:'生成设置无效';}
  const frameModeError = node.data.kind !== 'video' ? ''
    : videoInputMode === 'video' && !videoInputSupported ? '请选择支持视频输入的模型'
    : videoInputMode === 'video' && !values.referenceVideoArtifactId ? '请选择输入视频'
    : usesFrames && (!frameCapabilities.firstFrame || (videoInputMode === 'first_last_frame' && !frameCapabilities.lastFrame) || (videoInputMode === 'last_frame' && !caps.singleLastFrame)) ? '当前模型尚未接入此帧输入方式，请切换模型或输入方式'
    : usesFrames && videoInputMode !== 'last_frame' && !firstFrame ? '请选择首帧图片'
    : ['last_frame','first_last_frame'].includes(videoInputMode) && !lastFrame ? '请选择尾帧图片'
    : firstFrame && lastFrame && frameIdentity(firstFrame.key) === frameIdentity(lastFrame.key) ? '同一张图片不能同时作为首帧和尾帧'
    : ['first_frame', 'last_frame'].some(role => referenceEntries.filter(item => item.role === role).length > 1) ? '首帧与尾帧各只能选择一张图片'
    : videoInputMode === 'text' && referenceEntries.length ? '文生视频不接受图片，请移除图片连线或切换输入方式'
    : usesFrames && model.startsWith('MiniMax-') && (referenceEntries.some(item => item.role === 'reference_image') || Boolean(values.referenceAudioArtifactId)) ? 'MiniMax 首尾帧不能与其他参考图或声音参考混用，请移除多余引用'
    : controlError;
  const updateReferenceRole = (key: string, role: ReferenceRole) => {
    const roles = { ...values.referenceRoles };
    referenceKeys.forEach(item => { if (item !== key && roles[item] === role && role !== 'reference_image') roles[item] = 'reference_image'; });
    roles[key] = role;
    const nextEntries = referenceKeys.map(item => roles[item] || roleFor(item));
    update({ referenceRoles: roles, videoInputMode: videoInputMode === 'video' ? 'video' : nextEntries.includes('last_frame') ? nextEntries.includes('first_frame') ? 'first_last_frame' : 'last_frame' : nextEntries.includes('first_frame') ? 'first_frame' : 'reference' });
    setReferenceError('');
  };
  const roleChoice = (key: string) => node.data.kind === 'video' && <select aria-label={t("{{value0}}参考用途", { value0: key })} value={roleFor(key)}
    onChange={event => updateReferenceRole(key, event.target.value as ReferenceRole)}>
    <option value="reference_image">{t("参考图")}</option><option value="first_frame" disabled={!frameCapabilities.firstFrame}>{t("首帧")}</option><option value="last_frame" disabled={!frameCapabilities.lastFrame || (!firstFrame && !caps.singleLastFrame)}>{t("尾帧")}</option>
  </select>;
  const setVideoInputMode = (mode: VideoInputMode) => {
    const roles = { ...values.referenceRoles };
    referenceKeys.forEach(key => { roles[key] = 'reference_image'; });
    const current = referenceEntries.filter(item => item.role !== 'reference_image');
    if (mode !== 'text' && mode !== 'reference' && mode !== 'video') {
      const firstKey = current.find(item => item.role === 'first_frame')?.key || referenceEntries[0]?.key;
      if (firstKey) roles[firstKey] = mode === 'last_frame' ? 'last_frame' : 'first_frame';
      if (mode === 'first_last_frame') {
        const lastKey = current.find(item => item.role === 'last_frame')?.key || referenceEntries.find(item => item.key !== firstKey)?.key;
        if (lastKey) roles[lastKey] = 'last_frame';
      }
    }
    const ids = mode === 'text' ? [] : (values.referenceVersionIds || []).filter(id =>
      !(mode === 'first_frame' && referenceEntries.some(item => item.key === id && item.role === 'last_frame')));
    Object.keys(roles).forEach(key => { if (!ids.includes(key) && !sources.some(source => source.id === key)) delete roles[key]; });
    update({ referenceRoles: roles, referenceVersionIds: ids, videoInputMode: mode, ...(mode === 'video' ? { durationSeconds: model === 'wan2.7-videoedit' ? 2 : Math.max(model === 'MiniMax-H3-Max' ? 5 : 4, Math.min(15, values.durationSeconds)) } : {}), ...(mode !== 'video' ? { referenceVideoArtifactId: null, additionalVideoArtifactIds: [], videoTaskType: undefined } : {}) });
    setReferenceError('');
  };
  const addFrameAsset = (role: 'first_frame' | 'last_frame', key: string) => {
    if (role === 'last_frame' && !firstFrame && !caps.singleLastFrame) { setReferenceError('请先选择首帧，再选择尾帧'); return; }
    const otherFrame = referenceEntries.find(item => item.role === role && item.key !== key);
    const otherRole = referenceEntries.find(item => item.key === key && item.role !== role && item.role !== 'reference_image');
    if (otherRole && otherRole.role !== role) { setReferenceError('同一张图片不能同时作为首帧和尾帧'); return; }
    const roles = { ...values.referenceRoles };
    if (otherFrame) {
      if (otherFrame.source) roles[otherFrame.key] = 'reference_image';
      else delete roles[otherFrame.key];
    }
    const ids = (values.referenceVersionIds || []).filter(id => otherFrame?.source || id !== otherFrame?.key);
    if (key && !sources.some(source => source.id === key) && !ids.includes(key)) {
      if (ids.length >= caps.maxImages) { setReferenceError('参考图数量已达到当前模型上限'); return; }
      ids.push(key);
    }
    if (key) roles[key] = role;
    update({ referenceVersionIds: ids, referenceRoles: roles });
    setReferenceError('');
  };
  const removeReference = (versionId: string) => {
    const roles = { ...values.referenceRoles };
    delete roles[versionId];
    update({ referenceVersionIds: values.referenceVersionIds?.filter(id => id !== versionId), referenceRoles: roles });
  };
  const frameOptions = [
    ...sources.map(source => ({ key: source.id, name: `已连接 · ${source.label}` })),
    ...assets.filter(asset => !sources.some(source => source.versionId === asset.latestVersion.id))
      .map(asset => ({ key: asset.latestVersion.id, name: asset.name })),
  ];
  const frameSlot = (role: 'first_frame' | 'last_frame') => {
    const frame = role === 'first_frame' ? firstFrame : lastFrame;
    const other = role === 'first_frame' ? lastFrame : firstFrame;
    const label = role === 'first_frame' ? '首帧' : '尾帧';
    return <label className="canvas-video-frame-slot">
      <span className="canvas-video-frame-preview">{frame?.previewUrl ? <img draggable={false} src={frame.previewUrl} alt={t("{{value0}}预览", { value0: label })} /> : <RectangleHorizontal size={22} aria-hidden="true" />}</span>
      <span>{t(label)}</span><select aria-label={t("{{value0}}图片", { value0: label })} value={frame?.key || ''} disabled={role === 'last_frame' && !firstFrame && !caps.singleLastFrame}
        onChange={event => addFrameAsset(role, event.target.value)}>
        <option value="">{t("选择图片")}</option>
        {frame && !frameOptions.some(option => option.key === frame.key) && <option value={frame.key}>{frame.name}</option>}
        {frameOptions.map(option => <option key={option.key} value={option.key} disabled={Boolean(other && frameIdentity(other.key) === frameIdentity(option.key))}>{option.name}</option>)}
      </select>
    </label>;
  };
  const projectAsset = node.data.kind === 'image' && !node.shotId;
  const latestJob = ws.jobs.find(job => job.nodeId === nodeId);
  const activeJob = ws.jobs.find(job => job.nodeId === nodeId && isActiveJob(job));
  const guidance = ws.saveStatus === 'error' ? '项目保存失败，请先重试保存'
    : activeJob ? jobProgressLabel(activeJob)
    : !values.prompt.trim() ? (node.data.kind === 'audio' ? '先填写台词或旁白，再选择声音并生成' : referenceEntries.length ? '已添加参考图，接着描述画面、动作与变化' : '先描述想要的画面，也可以从下方引用项目参考图')
    : !projectAsset && !node.shotId ? '选择上方所属镜头，保留这份提示词继续制作'
    : frameModeError || (latestJob?.status === 'failed' ? '生成失败，请查看任务原因，核对后再重试' : latestJob?.artifactPreviewUrl ? '已有候选，在下方“版本”查看并选择采用' : '确认模型与参数后生成，结果会保留为候选版本');
  const retained=caps.preservesVideoDuration && videoInputMode==='video' && (!values.videoTaskType || values.videoTaskType==='edit');
  const parameterSummary = [node.data.kind !== 'audio' ? retained?t('跟随输入素材'):values.aspectRatio : null,
    node.data.kind === 'video' ? retained?t("保留输入视频时长"):t("{{value0}} 秒", { value0: values.durationSeconds }) : null,
    t("{{value0}} 个候选", { value0: values.candidateCount || 1 })].filter(Boolean).join(' · ');
  const runButton = <button className="canvas-node-run" type="button" title={projectAsset ? t("生成项目资产") : t("运行当前节点")} aria-label={t("运行当前节点")} aria-describedby={guidanceId}
    disabled={disabled || Boolean(frameModeError) || !values.prompt.trim() || (!projectAsset && (!config || !node.shotId)) || ws.saveStatus === 'error'} onClick={event => onRun(nodeId, event.currentTarget)}>
    <span>{t("生成候选")}</span><ArrowUp size={16} aria-hidden="true" />
  </button>;
  return <section className="canvas-node-editor nodrag nopan nowheel is-open" aria-label={t("{{value0}}节点编辑", { value0: node.data.label })}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape' && modelPicker.current) modelPicker.current.hidePopover(); }}>
    <div id={`node-editor-${nodeId}`} className="canvas-node-composer">
      <div className="canvas-node-composer-tools">
        <label className="canvas-node-shot" title={t("所属镜头")}><Clapperboard size={14} aria-hidden="true" />
          <select aria-label={t("节点所属镜头")} value={node.shotId || ''} onChange={event => ws.bindNodeShot(nodeId, event.target.value)}>
            <option value="">{node.data.kind === 'image' ? t("项目资产") : t("选择镜头")}</option>{ws.shots.map(shot => <option key={shot.id} value={shot.id}>{shot.title}（{shot.shotNumber}）</option>)}
          </select>
        </label>
        <button className="canvas-node-expand" type="button" title={t("收起编辑")} aria-label={t("收起编辑")} onClick={onClose}>
          <Minimize2 size={16} aria-hidden="true" />
        </button>
      </div>
      {node.data.kind === 'video' && <div className="canvas-video-input-mode">
        <label><span>{t("输入方式")}</span><select aria-label={t("视频输入方式")} value={videoInputMode} onChange={event => setVideoInputMode(event.target.value as VideoInputMode)}>
          <option value="text">{t("文生视频")}</option>
          <option value="reference">{t("参考图生视频")}</option>
          <option value="first_frame" disabled={!frameCapabilities.firstFrame}>{t("首帧生视频")}</option>
          <option value="last_frame" disabled={!caps.singleLastFrame}>{t('尾帧生视频')}</option>
          <option value="video" disabled={!videoInputSupported}>{t("视频生视频")}</option>
          <option value="first_last_frame" disabled={!frameCapabilities.lastFrame}>{t("首尾帧生视频")}</option>
        </select></label>
        <span className="canvas-video-input-capability" title={t("当前模型的图片输入能力")}>
          {frameCapabilities.lastFrame ? (model.startsWith('MiniMax-H3') ? t("首尾帧不可与其他参考图或声音参考混用") : t("支持首帧与尾帧")) : frameCapabilities.firstFrame ? t("当前适配支持首帧，尚未接入尾帧") : t("当前模型尚未接入图片输入")}
        </span>
        {usesFrames && <div className="canvas-video-frame-slots">
          {videoInputMode !== 'last_frame' && frameSlot('first_frame')}
          {['last_frame','first_last_frame'].includes(videoInputMode) && frameSlot('last_frame')}
        </div>}
        {frameModeError && <p className="field-error" role="alert">{t(frameModeError)}</p>}
      </div>}
          {node.data.kind === 'video' && videoInputMode === 'video' && <VideoInputPicker additionalIds={values.additionalVideoArtifactIds} maxVideos={caps.maxVideos} onAdditionalChange={additionalVideoArtifactIds=>update({additionalVideoArtifactIds})} artifactId={values.referenceVideoArtifactId} shotId={node.shotId} onChange={referenceVideoArtifactId => update({referenceVideoArtifactId})} />}
      {projectAsset && <div className="canvas-asset-target">
        <label><span>{t("资产")}</span><select aria-label={t("资产所属资料")} value={values.assetTarget?.entityId || ''} onChange={event => {
          const entity = ws.state.scriptEntities[event.target.value];
          update({ assetTarget: entity ? { entityId: entity.id, view: entity.type === 'character' ? 'front' : entity.type === 'scene' ? 'scene' : 'detail' } : undefined });
        }}><option value="">{t("项目图片")}</option>{Object.values(ws.state.scriptEntities).map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></label>
        {values.assetTarget && <label><span>{t("视图")}</span><select aria-label={t("资产视图")} value={values.assetTarget.view} onChange={event => update({ assetTarget: { ...values.assetTarget!, view: event.target.value as AssetTarget['view'] } })}>
          {Object.entries(assetViews).map(([view, label]) => <option key={view} value={view}>{t(label)}</option>)}
        </select></label>}
      </div>}
      {node.data.kind === 'audio' && <CanvasVoicePicker values={values} update={update} />}
      <textarea className="canvas-node-prompt" aria-label={t("节点提示词")} rows={5} maxLength={4000} value={values.prompt}
        placeholder={node.data.kind === 'audio' ? t("输入这个镜头的台词或旁白…") : node.data.kind === 'video' ? t("描述镜头内容、动作和运镜…") : t("描述想要生成的画面…")} onChange={event => update({ prompt: event.target.value })} />
      {node.data.kind === 'video' && <CameraMovementPicker compact prompt={values.prompt} onChange={prompt => update({ prompt })} />}
      {referenceEntries.length > 0 && <ul className="canvas-node-sources canvas-reference-chips" aria-label={t("本次引用素材")}>{referenceEntries.map(asset => <li key={asset.key}>
        {asset.previewUrl ? <img draggable={false} src={asset.previewUrl} alt="" /> : <Link2 size={14} aria-hidden="true" />}
        <span title={asset.name}>{asset.name}</span><small>{t(asset.source ? "来自连线" : "项目引用")}</small>
        {node.data.kind === 'video' ? roleChoice(asset.key) : <small>{t("参考图")}</small>}
        {!asset.source && <button type="button" aria-label={t("移除引用 {{value0}}", { value0: asset.name })} onClick={() => removeReference(asset.key)}><X size={12} /></button>}
      </li>)}</ul>}
      {referenceError && <p className="field-error" role="alert">{t(referenceError)}</p>}
      {(activeJob || latestJob?.status === 'failed') && <button type="button" className="canvas-node-task-link" onClick={() => ws.setResourceRequest({ id: crypto.randomUUID(), kind: 'tasks' })}>{t("查看任务与失败原因")}</button>}
      <p id={guidanceId} className="canvas-node-guidance" role="status">{t(guidance)}</p>
      <div className="canvas-node-composer-footer">
        {node.data.kind !== 'audio' && <details ref={referencesPicker} className="canvas-node-model-picker canvas-reference-picker">
          <summary aria-label={t("引用角色或参考图")} title={t("引用角色或参考图")}><AtSign size={16} /><span>{t("参考图")}</span></summary>
          <div className="canvas-node-model-menu canvas-reference-menu">
            <div><strong>{t("项目资产")}</strong><button type="button" aria-label={t("关闭资产引用")} onClick={() => { if (referencesPicker.current) referencesPicker.current.open = false; }}><X size={14} /></button></div>
            {!assets.length && <span>{t("暂无图片资产")}</span>}
            {assets.map(asset => <button type="button" key={asset.id} title={asset.name} disabled={referenceEntries.some(item => frameIdentity(item.key) === asset.latestVersion.id)} onClick={() => {
              if ((values.referenceVersionIds?.length || 0) >= 12) { setReferenceError('参考图数量已达到当前模型上限'); return; }
              update({ referenceVersionIds: [...(values.referenceVersionIds || []), asset.latestVersion.id],
                ...(node.data.kind === 'video' && videoInputMode === 'text' ? { videoInputMode: 'reference' as const } : {}),
                prompt: `${values.prompt}${values.prompt ? ' ' : ''}@${asset.name}`.slice(0, 4000) });
              if (referencesPicker.current) referencesPicker.current.open = false;
            }}><img src={asset.latestVersion.image!.previewUrl || undefined} alt="" /><span>{asset.name}</span></button>)}
          </div>
        </details>}
        <div className="canvas-node-model-picker canvas-generation-model-picker">
          <button type="button" className="canvas-generation-model-trigger" popoverTarget={modelPickerId} aria-label={t("选择节点模型")} title={model}><Cpu size={14} aria-hidden="true" /><span>{channel ? `${channel.profileName || channel.providerName} · ` : ''}{model}</span><ChevronDown size={12} aria-hidden="true" /></button>
          <div ref={modelPicker} id={modelPickerId} popover="auto" className="canvas-node-model-menu canvas-generation-model-menu">
            <div><label htmlFor={`node-model-${nodeId}`}>{t("模型 ID")}</label><button type="button" title={t("关闭模型选择")} aria-label={t("关闭模型选择")} onClick={() => { if (modelPicker.current) modelPicker.current.hidePopover(); }}><X size={14} /></button></div>
            <GenerationModelFields kind={node.data.kind as 'image' | 'video' | 'audio'} prefix={`node-${nodeId}`} settings={settings} values={values} onChange={update} />
            <button type="button" onClick={() => { update({ model: '', connectionId: null, videoProviderId: null }); if (modelPicker.current) modelPicker.current.hidePopover(); }}>{t("跟随默认模型")}</button>
          </div>
        </div>
        <button className="canvas-node-settings-trigger" type="button" popoverTarget={settingsId} aria-label={t("生成设置")} title={t("就地调整参数 · {{value0}} 个结果", { value0: values.candidateCount || 1 })}><SlidersHorizontal size={16} aria-hidden="true" /><span>{parameterSummary}</span><ChevronDown size={12} aria-hidden="true" /></button>
        <div id={settingsId} popover="auto" className="canvas-node-settings" role="group" aria-label={t("节点生成设置")}>
          <header><strong>{t("生成设置")}</strong><button type="button" popoverTarget={settingsId} popoverTargetAction="hide" aria-label={t("关闭生成设置")} title={t("关闭生成设置")}><X size={14} /></button></header>
        {node.data.kind === 'image' && <label className="canvas-node-param" title={t("画幅")}><RectangleHorizontal size={14} aria-hidden="true" /><span>{t("画幅")}</span>
          <select aria-label={t("节点画幅")} value={values.aspectRatio} onChange={event => update({ aspectRatio: event.target.value as GenerationConfig['aspectRatio'] })}>
            <option>16:9</option><option>9:16</option><option>1:1</option>
          </select>
        </label>}
        {node.data.kind === 'video' && <><VideoSpecificationFields model={model} channel={channel} values={values} onChange={update} /><VideoGenerationControls model={model} providerId={videoProviderId} values={values} onChange={update}/></>}
          <label className="canvas-node-param"><Layers size={14} aria-hidden="true" /><span>{t("候选数量")}</span>
            <select aria-label={t("候选数量")} value={values.candidateCount || 1} onChange={event => update({ candidateCount: Number(event.target.value) })}>
              {[1, 2, 3, 4].map(count => <option key={count} value={count}>{count} {t("个")}</option>)}
            </select>
          </label>
          {node.data.kind === 'video' && (!usesFrames || values.referenceAudioArtifactId || values.additionalAudioArtifactIds?.length) && <VideoAudioReferencePicker model={model} providerId={videoProviderId} additionalIds={values.additionalAudioArtifactIds} onAdditionalChange={additionalAudioArtifactIds=>update({additionalAudioArtifactIds})} artifactId={values.referenceAudioArtifactId} onChange={referenceAudioArtifactId => update({ referenceAudioArtifactId })} />}
        </div>
        {runButton}
      </div>
    </div>
  </section>;
}
