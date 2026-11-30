"use client";

import { useUiTranslation } from "./ui-language-provider";
import { startObjectReferenceDrag } from '../lib/agent-object-drag';
import { StoryboardNotesEditor } from "./storyboard-notes-editor";
import { ClipVideo } from "./clip-video";
import { clipRange } from "../../shared/clip-range.cjs";
import { ObjectReferenceButton } from "./object-reference-button";

import { ArrowDown, ArrowRight, ArrowUp, Check, Clapperboard, GripVertical, LayoutGrid, LocateFixed, Maximize2, Pencil, Plus, Search, Table2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LocalShot } from '../lib/desktop-bridge';
import { reorderStoryboard, storyboardPreview, storyboardText, storyboardFields, type StoryboardPreview } from '../lib/storyboard';
import { shotStatusLabels, useWorkspace, versionLabel } from './workspace-provider';
import { isActiveJob, jobStatusLabel } from '../lib/agent-feedback';

function PreviewMedia({ preview, title, controls = false }: { preview: StoryboardPreview; title: string; controls?: boolean }) {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState(false);
  if (failed || !preview.url) return <span className="storyboard-preview-empty"><Clapperboard size={28} /><span>{failed ? t("预览文件无法读取") : t(preview.empty)}</span></span>;
  return preview.kind === 'image' ? <img src={preview.url} alt={t("{{value0}}首帧预览", { value0: title })} loading="lazy" draggable={false} onError={() => setFailed(true)} />
    : <ClipVideo key={`${preview.url}:${preview.startSeconds}:${preview.endSeconds}`} src={preview.url} label={t("{{value0}}视频预览", { value0: title })} controls={controls} start={preview.startSeconds} end={preview.endSeconds} muted={!controls} onError={() => setFailed(true)} />;
}

export function Storyboard({ onCreate, onClose }: { onCreate: () => void; onClose: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [editing, setEditing] = useState('');
  useEffect(() => { setEditing(''); setPreview(null); }, [ws.project?.sessionId]);
  const [scope, setScope] = useState<{ sessionId: string; all: boolean } | null>(null);
  const showAll = scope && scope.sessionId === ws.project?.sessionId ? scope.all : ws.state.currentCut === null;
  const boardShots = showAll ? ws.shots : ws.cutShots;
  const visibleShots = boardShots.filter(shot => ws.visibleShots.some(item => item.id === shot.id));
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [dragged, setDragged] = useState('');
  const [dropTarget, setDropTarget] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<{ shot: LocalShot; media: StoryboardPreview } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const dragging = useRef('');
  useEffect(() => { if (preview) dialog.current?.showModal(); }, [preview]);
  const order = new Map(boardShots.map((shot, index) => [shot.id, index + 1]));
  const reorder = (from: string, to: string) => {
    if (from === to || !ws.flush()) return;
    const ids = boardShots.map(shot => shot.id);
    const reordered = reorderStoryboard(ids, visibleShots.map(shot => shot.id), from, to);
    if (reordered === ids) return;
    ws.patch(showAll ? { shotOrder: reordered } : { currentCut: reordered });
    ws.flush();
    setNotice(`${ws.shots.find(shot => shot.id === from)?.shotNumber} 已移至第 ${reordered.indexOf(from) + 1} 位`);
  };
  const open = (shot: LocalShot, canvas = false) => {
    if (!ws.flush()) return;
    ws.openShot(shot.id);
    const node = ws.workflow.nodes.find((node) => node.shotId === shot.id && node.data.configId === ws.state.configSelections[shot.id]) || ws.workflow.nodes.find((node) => node.shotId === shot.id);
    if (canvas && node) { ws.patch({ selectedNodeId: node.id, scope: 'all' }); ws.setLocateNodeId(node.id); }
    onClose();
    ws.setResourceRequest({ id: canvas ? '' : shot.id, kind: canvas ? 'canvas' : 'shot' });
  };
  const data = (shot: LocalShot) => {
    const config = ws.state.configs[ws.state.configSelections[shot.id]] || ws.configFor(shot.id);
    const adopted = ws.media.find(item => item.artifact_shot_id === shot.id && item.artifact_selected_at);
    const jobs = ws.jobs.filter(job => job.shotId === shot.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const job = jobs.find(isActiveJob) || jobs[0];
    const media = storyboardPreview(shot, ws.jobs, ws.media);
    if (adopted?.artifact_id && media.kind === 'video' && media.label === '已采用视频') {
      const job = ws.jobs.find(item => item.id === adopted.artifact_job_id);
      try { Object.assign(media, clipRange(adopted.duration, adopted.artifact_source_type === 'generated' ? job?.durationSeconds : null, ws.state.cutTrims[adopted.artifact_id])); }
      catch { media.url = null; media.empty = '裁切区间失效，请在导出清单调整'; }
    }
    const version = ws.jobs.find(item => item.id === media.jobId);
    return { config, adopted, media, version: version ? versionLabel(version, ws.jobs) : '',
      activity: job ? `${t(job.kind === 'image' ? '首帧' : job.kind === 'audio' ? '配音' : '视频')} · ${t(jobStatusLabel(job))}` : t('尚无生成任务'),
      showActivity: Boolean(job && job.status !== 'succeeded'),
      activityTone: job?.status === 'reconciling' ? 'warning' : job?.status === 'failed' ? 'error' : job && isActiveJob(job) ? 'processing' : 'muted' };
  };
  const status = (shot: LocalShot) => <span className="storyboard-status" data-status={shot.status}>{shot.status === 'approved' && <Check size={12} />}{t(shotStatusLabels[shot.status])}</span>;
  const actions = (shot: LocalShot, index: number) => <div className="storyboard-actions"><ObjectReferenceButton reference={{ kind: 'shot', id: shot.id }} title={`${shot.shotNumber} · ${shot.title}`} />
    <button disabled={index === 0} aria-label={t("上移 {{value0}}", { value0: shot.shotNumber })} title={t("上移")} onClick={() => reorder(shot.id, visibleShots[index - 1].id)}><ArrowUp size={14} /></button>
    <button disabled={index === visibleShots.length - 1} aria-label={t("下移 {{value0}}", { value0: shot.shotNumber })} title={t("下移")} onClick={() => reorder(shot.id, visibleShots[index + 1].id)}><ArrowDown size={14} /></button>
    <button aria-label={t("编辑故事板 {{value0}}", { value0: shot.shotNumber })} title={t("编辑镜头标注")} onClick={() => setEditing(shot.id)}><Pencil size={14} /></button>
    <button className="storyboard-open-production" aria-label={t("打开制作 {{value0}}", { value0: shot.shotNumber })} title={t("打开制作")} onClick={() => open(shot)}><ArrowRight size={14} /><span>{t("制作")}</span></button>
    <button aria-label={t("画布定位 {{value0}}", { value0: shot.shotNumber })} title={t("在画布定位")} disabled={!ws.workflow.nodes.some((node) => node.shotId === shot.id)} onClick={() => open(shot, true)}><LocateFixed size={14} /></button>
  </div>;
  const thumbnail = (shot: LocalShot, media: StoryboardPreview) => <button className="storyboard-thumbnail" aria-label={t("选择 {{value0}}", { value0: shot.shotNumber })} aria-pressed={shot.id === ws.state.activeShotId} onClick={() => { if (ws.flush()) ws.openShot(shot.id); }}>
    <PreviewMedia key={media.url || media.empty} preview={media} title={shot.shotNumber} />
  </button>;
  const annotations = (shot: LocalShot) => {
    const text = storyboardText(ws.state.storyboardNotes[shot.id], ws.state.descriptions[shot.id] || '', ws.jobs, shot.id);
    const fields = storyboardFields.filter(([field]) => text[field].trim());
    if (!fields.length) return <p className="storyboard-no-notes">{t("未标注")}</p>;
    return <dl className="storyboard-annotations">{fields.map(([field, label]) => <div key={field}><dt>{t(label)}{field === 'action' && text.actionSource && <small>{t(text.actionSource)}</small>}{field === 'dialogue' && text.dialogueSource && <small>{t(text.dialogueSource)}</small>}</dt><dd title={text[field]}>{text[field] || t("未标注")}</dd></div>)}</dl>;
  };
  const activeCount = boardShots.filter(shot => ws.jobs.some(job => job.shotId === shot.id && isActiveJob(job))).length;
  return <section className="storyboard" aria-label={t("分镜板")}>
    <div className="storyboard-toolbar">
      <span className="storyboard-count" title={showAll ? t("项目全部镜头") : t("当前成片顺序")}>{showAll ? t("全部镜头") : t("当前成片")} · {visibleShots.length === boardShots.length ? boardShots.length : `${visibleShots.length} / ${boardShots.length}`}</span>
      {activeCount > 0 && <span className="storyboard-running" role="status">{t("进行中")} {activeCount}</span>}
      <label className="workbench-search"><Search size={15} /><input aria-label={t("筛选分镜")} placeholder={t("搜索镜头编号或名称")} value={ws.state.search} onChange={(event) => ws.patch({ search: event.target.value })} /></label>
      <select aria-label={t("分镜状态")} value={ws.state.shotFilter} onChange={(event) => ws.patch({ shotFilter: event.target.value as typeof ws.state.shotFilter })}>
        <option value="all">{t("全部状态")}</option>{Object.entries(shotStatusLabels).map(([value, label]) => <option key={value} value={value}>{t(label)} · {boardShots.filter(shot => shot.status === value).length}</option>)}
      </select>
      <div className="segmented" role="tablist" aria-label={t("分镜显示方式")}>
        <button role="tab" aria-selected={view === 'grid'} aria-label={t("联系表")} title={t("联系表")} onClick={() => setView('grid')}><LayoutGrid size={15} /></button>
        <button role="tab" aria-selected={view === 'table'} aria-label={t("镜头表格")} title={t("镜头表格")} onClick={() => setView('table')}><Table2 size={15} /></button>
      </div>
      <button className="storyboard-scope-toggle" aria-pressed={showAll} aria-label={showAll ? t("查看当前成片") : t("查看全部镜头")} title={showAll ? t("查看当前成片") : t("查看全部镜头")} onClick={() => setScope({ sessionId: ws.project!.sessionId, all: !showAll })}><Clapperboard size={15} /><span>{showAll ? t("查看当前成片") : t("查看全部镜头")}</span></button>
      <button className="storyboard-create" aria-label={t("新建镜头")} title={t("新建镜头")} onClick={onCreate}><Plus size={15} /><span>{t("新建镜头")}</span></button>
    </div>
    <p className="visually-hidden" role="status" aria-live="polite">{t(notice)}</p>
    {view === 'grid' ? <div className="storyboard-grid">{visibleShots.map((shot, index) => {
      const { config, adopted, media, version, activity, activityTone, showActivity } = data(shot);
      return <article key={shot.id} data-shot-id={shot.id} data-dragging={dragged === shot.id} data-drop-target={dropTarget === shot.id} className={`storyboard-item ${shot.id === ws.state.activeShotId ? 'selected' : ''}`} draggable
        onDragStart={(event) => { dragging.current = shot.id; setDragged(shot.id); event.dataTransfer.setData('text/plain', shot.id); startObjectReferenceDrag(event.dataTransfer, ws.project!.sessionId, [{ projectId: ws.project!.id, kind: 'shot', id: shot.id }]); }}
        onDragOver={(event) => { if (dragging.current) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(shot.id); } }}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropTarget(''); }}
        onDrop={(event) => { event.preventDefault(); reorder(dragging.current, shot.id); dragging.current = ''; setDragged(''); setDropTarget(''); }} onDragEnd={() => { dragging.current = ''; setDragged(''); setDropTarget(''); }}>
        <div className="storyboard-item-heading"><span className="storyboard-order" aria-label={t("顺序 {{value0}}", { value0: order.get(shot.id) })}>{String(order.get(shot.id)).padStart(2, '0')}</span><span className="storyboard-shot-number">{shot.shotNumber}</span>{status(shot)}<GripVertical size={14} className="storyboard-grip" aria-hidden="true" /></div>
        <div className="storyboard-preview-frame">{thumbnail(shot, media)}{media.url && <button className="storyboard-enlarge" aria-label={t("预览 {{value0}}", { value0: shot.shotNumber })} title={t("放大预览")} onClick={() => setPreview({ shot, media })}><Maximize2 size={14} /></button>}</div>
        <div className="storyboard-copy"><strong title={shot.title}>{shot.title}</strong>
          <div className="storyboard-preview-caption"><span>{t(media.label)}{version && ` · ${version}`}</span><span>{config.aspectRatio}</span>{media.duration !== null && <span>{t("{{value0}} 秒", { value0: media.duration.toFixed(1) })}</span>}</div>
          {showActivity && <span className="storyboard-activity" data-tone={activityTone}>{activity}</span>}
          <details className="storyboard-details"><summary>{t("镜头标注")}</summary>
            <div className="storyboard-specs"><span>{config.kind === 'video' ? t("目标 {{value0}} 秒", { value0: config.durationSeconds }) : config.kind === 'image' ? t("首帧配置") : t("配音配置")}</span><span>{adopted ? t("视频 {{value0}} 秒", { value0: adopted.duration.toFixed(1) }) : t("视频未采用")}</span></div>
            {annotations(shot)}
          </details>
          {actions(shot, index)}
        </div>
      </article>;
    })}</div> : <div className="delivery-table-wrap"><table className="delivery-table storyboard-table"><thead><tr><th>{t("顺序")}</th><th>{t("镜头 / 预览")}</th><th>{t("镜头标注")}</th><th>{t("制作状态")}</th><th>{t("操作")}</th></tr></thead><tbody>
      {visibleShots.map((shot, index) => {
        const { config, media, version, activity, activityTone, showActivity } = data(shot);
        return <tr key={shot.id} data-shot-id={shot.id} className={shot.id === ws.state.activeShotId ? 'selected' : ''}><td><span className="storyboard-order">{String(order.get(shot.id)).padStart(2, '0')}</span></td><td><div className="storyboard-table-shot">{thumbnail(shot, media)}<div><button className="storyboard-select" onClick={() => { if (ws.flush()) ws.openShot(shot.id); }}>{shot.shotNumber} · {shot.title}</button><small>{t(media.label)}{version && ` · ${version}`} · {config.aspectRatio}{media.duration !== null && ` · ${t("{{value0}} 秒", { value0: media.duration.toFixed(1) })}`}</small>{media.url && <button className="storyboard-table-preview" aria-label={t("预览 {{value0}}", { value0: shot.shotNumber })} onClick={() => setPreview({ shot, media })}><Maximize2 size={12} />{t("预览")}</button>}</div></div></td>
          <td><details className="storyboard-details"><summary>{t("镜头标注")}</summary><small>{config.name}{config.kind === 'video' && ` · ${t("目标 {{value0}} 秒", { value0: config.durationSeconds })}`}</small>{annotations(shot)}</details></td><td>{status(shot)}{showActivity && <small className="storyboard-activity" data-tone={activityTone}>{activity}</small>}</td><td>{actions(shot, index)}</td></tr>;
      })}
    </tbody></table></div>}
    {!visibleShots.length && <div className="storyboard-empty"><Clapperboard size={30} /><strong>{!showAll && !ws.cutShots.length ? t("尚未选择成片镜头") : ws.shots.length ? t("没有匹配的镜头") : t("从第一个镜头开始")}</strong><p>{!showAll && !ws.cutShots.length ? t("在成片范围中选入镜头，历史镜头仍可在全部镜头中查看。") : ws.shots.length ? t("调整关键词或制作状态，查看其他镜头。") : t("创建镜头后，在这里编排画面与故事顺序。")}</p>{!showAll && !ws.cutShots.length ? <button onClick={() => ws.setResourceRequest({ id: '', kind: 'delivery' })}>{t("设置成片范围")}</button> : ws.shots.length ? <button onClick={() => ws.patch({ search: '', shotFilter: 'all' })}>{t("清除筛选")}</button> : <button onClick={onCreate}><Plus size={14} />{t("新建第一个镜头")}</button>}</div>}
    {editing && (() => { const shot = ws.shots.find(item => item.id === editing); if (!shot) return null; const { media } = data(shot); return <StoryboardNotesEditor key={`${ws.project?.sessionId}:${editing}`} shot={shot} onClose={() => setEditing('')}><PreviewMedia key={media.url || media.empty} preview={media} title={shot.shotNumber} /><small>{t(media.label)} {t("· 只读现有画面")}</small></StoryboardNotesEditor>; })()}
    {preview && <dialog ref={dialog} className="storyboard-preview-dialog" aria-label={t("{{value0}}分镜预览", { value0: preview.shot.shotNumber })} onClose={() => setPreview(null)}><header><div><strong>{preview.shot.shotNumber} · {preview.shot.title}</strong><span>{t(preview.media.label)}{preview.media.duration !== null && t(" · {{value0}} 秒", { value0: preview.media.duration.toFixed(1) })}</span></div><button aria-label={t("关闭分镜预览")} onClick={() => dialog.current?.close()}><X size={18} /></button></header><div className="storyboard-large-preview"><PreviewMedia key={preview.media.url || preview.media.empty} preview={preview.media} title={preview.shot.shotNumber} controls /></div></dialog>}
  </section>;
}
