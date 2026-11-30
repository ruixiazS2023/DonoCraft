"use client";

import { useUiTranslation } from "./ui-language-provider";
import { startObjectReferenceDrag } from '../lib/agent-object-drag';
import { ObjectReferenceButton } from "./object-reference-button";

import { ArrowRight, ImagePlus, LoaderCircle, Users, MapPin, Box, WandSparkles, ImageIcon, Maximize2, Film, ChevronDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge, type AssetView, type LocalContinuityAsset, type ScriptEntity } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';

const labels = { character: '角色', scene: '场景', prop: '道具' };
const icons = { character: Users, scene: MapPin, prop: Box };
const assetViews: Record<AssetView, string> = { front: '正面', side: '侧面', back: '背面', expression: '表情', outfit: '服装', scene: '场景全景', detail: '细节' };
const defaultView = (type: ScriptEntity['type']): AssetView => type === 'character' ? 'front' : type === 'scene' ? 'scene' : 'detail';

function ReferenceImage({ src, alt }: { src: string; alt: string }) {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState(false);
  return failed ? <span className="entity-image-unavailable" role="img" aria-label={t("{{value0}}加载失败", { value0: alt })}><ImageIcon size={22} />{t("图片暂时无法显示")}</span>
    : <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} />;
}

export function ScriptEntitiesPanel({ onSource, onExtract }: { onSource: (range: { start: number; end: number }) => void; onExtract?: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [type, setType] = useState<ScriptEntity['type']>('character');
  const [assets, setAssets] = useState<LocalContinuityAsset[]>([]);
  const [pinned, setPinned] = useState<Record<string, LocalContinuityAsset['latestVersion']>>({});
  const [busy, setBusy] = useState('');
  const [views, setViews] = useState<Record<string, AssetView>>({});
  const [preview, setPreview] = useState<{ src: string; name: string; view: AssetView; version: number } | null>(null);
  const previewDialog = useRef<HTMLDialogElement>(null);
  const entities = Object.values(ws.state.scriptEntities);
  const sessionId = ws.project!.sessionId;
  useEffect(() => { setViews({}); setPreview(null); }, [sessionId]);
  useEffect(() => { if (preview) previewDialog.current?.showModal(); }, [preview]);
  useEffect(() => {
    let current = true;
    const bridge = getDesktopBridge()!;
    void bridge.listProjectAssets(sessionId).then(async value => {
      const versions: Record<string, LocalContinuityAsset['latestVersion']> = {};
      for (const asset of value) versions[asset.latestVersion.id] = asset.latestVersion;
      for (const entity of Object.values(ws.state.scriptEntities)) {
        for (const ref of [entity.reference, ...(entity.referenceImages || [])]) if (ref && !versions[ref.versionId]) {
          const detail = await bridge.getAssetDetail(sessionId, ref.assetId);
          for (const version of detail.versions) versions[version.id] = version;
        }
      }
      if (current) { setAssets(value); setPinned(versions); }
    }).catch(() => { if (current) ws.setError('参考图读取失败'); });
    return () => { current = false; };
  }, [sessionId, ws.state.revision, ws.state.scriptEntities, ws.setError]);
  const source = (entity: ScriptEntity) => {
    const start = ws.state.script.indexOf(entity.sourceQuote);
    return start >= 0 && ws.state.script.indexOf(entity.sourceQuote, start + 1) < 0 ? { start, end: start + entity.sourceQuote.length } : null;
  };
  const save = async (entity: ScriptEntity) => {
    if (!ws.flush()) return;
    setBusy(entity.id);
    try {
      const { reference: _reference, referenceImages: _images, ...entry } = entity;
      const saved = await getDesktopBridge()!.editProduction(sessionId, { action: 'entities', entities: [entry] });
      ws.acceptWorkspace(saved, sessionId); await ws.refresh();
    } catch (error) { ws.setError(error instanceof Error ? error.message : '资料保存失败'); }
    finally { setBusy(''); }
  };
  const reference = async (entity: ScriptEntity, asset?: LocalContinuityAsset) => {
    if (!ws.flush()) return;
    setBusy(entity.id);
    try {
      const bridge = getDesktopBridge()!;
      let selected = asset;
      if (!selected) {
        const imported = await bridge.importAssets(sessionId, { type: 'reference', name: `${entity.name}参考`, continuityNote: entity.description });
        if (imported?.failures.length) throw new Error(imported.failures.map(item => item.error).join('；'));
        selected = imported?.assets[0];
      }
      if (!selected) return;
      const saved = await bridge.editProduction(sessionId, { action: 'entity_reference', entityId: entity.id, assetId: selected.id, versionId: selected.latestVersion.id,
        view: views[entity.id] || defaultView(entity.type) });
      ws.acceptWorkspace(saved, sessionId); await ws.refresh();
    } catch (error) { ws.setError(error instanceof Error ? error.message : '参考图关联失败'); }
    finally { setBusy(''); }
  };
  return <section className="script-entities" aria-label={t("剧本资料")}>
    <header><div className="segmented" aria-label={t("剧本资料分类")}>{(['character', 'scene', 'prop'] as const).map(kind => {
      const Icon = icons[kind]; return <button key={kind} aria-pressed={type === kind} onClick={() => setType(kind)}><Icon size={14} />{t(labels[kind])} {entities.filter(entity => entity.type === kind).length}</button>;
    })}</div>{onExtract && <button onClick={onExtract}>{t("交给 Dono 整理")}<ArrowRight size={14} /></button>}</header>
    {!entities.some(entity => entity.type === type) && <p className="script-entities-empty">{t("暂无")}{t(labels[type])}{t("资料")}</p>}
    <div className="script-entity-list">{entities.filter(entity => entity.type === type).map(entity => {
      const range = source(entity);
      const selectedView = views[entity.id] || defaultView(entity.type);
      const ref = entity.referenceImages?.find(ref => ref.view === selectedView) || (selectedView === defaultView(entity.type) ? entity.reference : null);
      const asset = assets.find(asset => asset.id === ref?.assetId);
      const version = ref ? pinned[ref.versionId] : null;
      const image = version?.image;
      const src = image && ref ? image.previewUrl || `donocraft-asset://app/${sessionId}/${ref.versionId}` : null;
      const shots = ws.shots.filter(shot => entity.shotIds.includes(shot.id));
      const Icon = icons[entity.type];
      return <article className="script-entity" key={entity.id}>
        <div className="entity-card-heading"><span><Icon size={14} />{t(labels[entity.type])}</span><span>{entity.referenceImages?.length || (entity.reference ? 1 : 0)} {t("个参考视图")}</span></div>
        <div className="entity-overview">
          <div className="entity-visual">
            <button draggable={Boolean(ref)} onDragStart={event => { if (ref) startObjectReferenceDrag(event.dataTransfer, sessionId, [{ projectId: ws.project!.id, kind: 'asset', id: ref.assetId, versionId: ref.versionId }]); }} className="entity-reference-preview" disabled={!src} aria-label={t("放大查看{{value0}}{{value1}}参考图", { value0: entity.name, value1: assetViews[selectedView] })} onClick={() => src && version && setPreview({ src, name: entity.name, view: selectedView, version: version.version })}>
              {src ? <><ReferenceImage key={src} src={src} alt={t("{{value0}}参考图", { value0: entity.name })} /><span className="entity-enlarge"><Maximize2 size={13} />{t("放大")}</span></>
                : <span className="entity-image-placeholder"><ImageIcon size={26} /><strong>{t("尚未采用")}{assetViews[selectedView]}{t("参考图")}</strong><span>{t("导入图片，或在画布中生成")}</span></span>}
            </button>
            <div className="entity-image-caption">{ref && <ObjectReferenceButton reference={{ kind: 'asset', id: ref.assetId, versionId: ref.versionId }} title={entity.name} />}<strong>{assetViews[selectedView]}</strong><span>{version ? t("已采用 · V{{value0}}", { value0: version.version }) : t("待补充")}</span></div>
          </div>
          <div className="script-entity-fields"><label>{t("名称")}<input key={entity.name} aria-label={t("{{value0}}名称", { value0: entity.name })} defaultValue={entity.name} maxLength={80} onBlur={event => { const name = event.target.value.trim(); if (!name) { event.target.value = entity.name; return; } ws.patch(previous => ({ ...previous, scriptEntities: { ...previous.scriptEntities, [entity.id]: { ...entity, name } } })); }} /></label>
            <label>{t("设定")}<textarea aria-label={t("{{value0}}设定", { value0: entity.name })} value={entity.description} maxLength={1000} onChange={event => ws.patch(previous => ({ ...previous, scriptEntities: { ...previous.scriptEntities, [entity.id]: { ...entity, description: event.target.value } } }))} /></label>
            <div className="script-entity-source"><button disabled={!range} onClick={() => range && onSource(range)}>{t("查看剧本来源")}<ArrowRight size={13} /></button>{!range && <span>{t("原文已变化，请重新核对")}</span>}<blockquote>{entity.sourceQuote}</blockquote></div>
          </div>
        </div>
        {!!entity.referenceImages?.length && <div className="entity-reference-views" aria-label={t("{{value0}}已采用资产", { value0: entity.name })}>{entity.referenceImages.map(ref => {
          const adopted = pinned[ref.versionId];
          return <button key={ref.view} aria-label={t("查看{{value0}}{{value1}}视图", { value0: entity.name, value1: assetViews[ref.view] })} aria-pressed={selectedView === ref.view} onClick={() => setViews(previous => ({ ...previous, [entity.id]: ref.view }))}>
            <ReferenceImage key={ref.versionId} src={adopted?.image?.previewUrl || `donocraft-asset://app/${sessionId}/${ref.versionId}`} alt={`${entity.name}${assetViews[ref.view]}`} />
            <span>{assetViews[ref.view]}<small>{adopted ? `V${adopted.version}` : t("已采用")}</small></span>
          </button>;
        })}</div>}
        <div className="script-entity-reference">
          <label>{t("参考视图")}<select aria-label={t("{{value0}}参考视图", { value0: entity.name })} value={selectedView} onChange={event => setViews(previous => ({ ...previous, [entity.id]: event.target.value as AssetView }))}>{Object.entries(assetViews).map(([view, label]) => <option key={view} value={view}>{t(label)}</option>)}</select></label>
          <label>{t("参考图")}{version ? ` · V${version.version}` : ''}<select aria-label={t("{{value0}}参考图", { value0: entity.name })} disabled={Boolean(busy)} value={asset?.id || ''} onChange={event => { const chosen = assets.find(asset => asset.id === event.target.value); if (chosen) void reference(entity, chosen); }}><option value="" disabled>{t("选择项目图片")}</option>{assets.filter(asset => asset.latestVersion.image || asset.id === ref?.assetId).map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label>
          <button disabled={Boolean(busy)} aria-label={t("为{{value0}}导入参考图", { value0: entity.name })} onClick={() => void reference(entity)}>{busy === entity.id ? <LoaderCircle size={15} className="spin" /> : <ImagePlus size={15} />}{t("导入")}</button>
          <button disabled={Boolean(busy)} title={t("在画布创建资产生成节点")} aria-label={t("为{{value0}}生成资产", { value0: entity.name })} onClick={() => {
            const id = `asset:${crypto.randomUUID()}`;
            const view = views[entity.id] || defaultView(entity.type);
            ws.updateWorkflow({ ...ws.workflow, nodes: [...ws.workflow.nodes, { id, type: 'media', shotId: null,
              position: { x: 60, y: ws.workflow.nodes.reduce((max, node) => Math.max(max, node.position.y), 0) + 420 },
              data: { kind: 'image', kindLabel: '图片生成', label: `${entity.name} · ${assetViews[view]}`, meta: '项目资产', status: '待生成', tone: 'cyan',
                generationDraft: { assetTarget: { entityId: entity.id, view }, prompt: `${entity.description}\n${assetViews[view]}，单张参考图，保持项目统一画风。`, model: '', aspectRatio: entity.type === 'character' ? '9:16' : '16:9', durationSeconds: 4 } } }] });
            ws.patch({ view: 'canvas', selectedNodeId: id, scope: 'all' });
          }}><WandSparkles size={15} />{t("生成")}</button></div>
        {asset?.latestVersion.image && version && version.id !== asset.latestVersion.id && <div className="entity-version-update"><span>{t("项目图片已有 V")}{asset.latestVersion.version}</span><button disabled={Boolean(busy)} onClick={() => void reference(entity, asset)}>{t("采用最新 V")}{asset.latestVersion.version}<ArrowRight size={12} /></button></div>}
        <section className="entity-shots" aria-label={t("{{value0}}关联镜头", { value0: entity.name })}>
          <div className="entity-shots-heading"><span><Film size={14} />{t("关联镜头")}<strong>{shots.length}</strong></span></div>
          <div className="entity-shot-links">{shots.map(shot => <button key={shot.id} title={`${shot.shotNumber} · ${shot.title}`} onClick={() => { if (ws.flush()) ws.setResourceRequest({ id: shot.id, kind: 'shot' }); }}><span>{shot.shotNumber}</span><strong>{shot.title}</strong><ArrowRight size={13} /></button>)}</div>
          {!shots.length && <p className="entity-shots-empty">{t("尚未关联镜头，可在下方选择。")}</p>}
          <details className="entity-shot-manager"><summary>{t("管理关联")}<ChevronDown size={13} /></summary><fieldset disabled={Boolean(busy)}><legend className="sr-only">{t("选择")}{entity.name}{t("关联镜头")}</legend>{ws.shots.map(shot => <label key={shot.id}><input type="checkbox" checked={entity.shotIds.includes(shot.id)} onChange={event => void save({ ...entity, shotIds: event.target.checked ? [...entity.shotIds, shot.id] : entity.shotIds.filter(id => id !== shot.id) })} /><span>{shot.shotNumber} · {shot.title}</span></label>)}{!ws.shots.length && <p className="entity-shots-empty">{t("项目暂无镜头。")}</p>}</fieldset></details>
        </section>
      </article>;
    })}</div>
    {preview && <dialog ref={previewDialog} className="entity-preview-dialog" aria-label={t("{{value0}}参考图预览", { value0: preview.name })} onClose={() => setPreview(null)}>
      <header><div><strong>{preview.name}</strong><span>{assetViews[preview.view]} {t("· 已采用 V")}{preview.version}</span></div><button aria-label={t("关闭参考图预览")} onClick={() => previewDialog.current?.close()}><X size={18} /></button></header>
      <ReferenceImage key={preview.src} src={preview.src} alt={t("{{value0}}{{value1}}参考图大图", { value0: preview.name, value1: assetViews[preview.view] })} />
    </dialog>}
  </section>;
}
