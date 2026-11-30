"use client";

import { useUiTranslation } from "./ui-language-provider";
import { AudioAlignment } from "./audio-alignment";
import { ClipTrimEditor } from "./clip-trim-editor";
import { CutPlaylist } from "./cut-playlist";
import { AdjacentChecks } from "./adjacent-checks";
import { useRef, useState, useEffect, useMemo } from "react";
import { Check, Download, Film, ArrowUp, ArrowDown, Upload, X, FolderOpen, Square, LoaderCircle } from "lucide-react";
import {
  shotStatusLabels,
  useWorkspace,
} from "./workspace-provider";
import { getDesktopBridge, LocalMedia, VideoExportInput, VideoExportPreview, VideoExportStatus } from "../lib/desktop-bridge";

const errorMessage = (cause: unknown, fallback: string) => cause instanceof Error
  ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : fallback;

const reviewFilters = [['all', '全部镜头'], ['review', '待审核'], ['changes_requested', '需修改'], ['approved', '已通过'], ['draft', '制作中']] as const;
const exportPhases = [['choosing', '选择位置'], ['staging', '核对素材'], ['encoding', '合成镜头'], ['assembling', '合并成片'], ['publishing', '保存文件']] as const;

function AdoptedThumbnail({ media }: { media?: LocalMedia }) {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState(false);
  return media?.status === 'ready' && media.previewUrl && !failed
    ? <video src={media.previewUrl} muted preload="metadata" aria-hidden="true" onError={() => setFailed(true)} />
    : <span><Film size={22} aria-hidden="true" />{failed && <small>{t("预览不可用")}</small>}</span>;
}

export function DeliveryPanel({ onOpenShot }: { onOpenShot: (shotId: string, review: boolean) => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [audioTarget, setAudioTarget] = useState('');
  const [audioPreview, setAudioPreview] = useState<VideoExportPreview | null>(null);
  const [trimTarget, setTrimTarget] = useState<LocalMedia | null>(null);
  const [adjacentOpen, setAdjacentOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [target, setTarget] = useState("");
  const sessionId = ws.project?.sessionId;
  const owner = useRef(sessionId);
  owner.current = sessionId;
  const [showOutside, setShowOutside] = useState(false);
  const cutIds = ws.state.currentCut || [];
  const scopeShots = showOutside ? ws.shots.filter(shot => !cutIds.includes(shot.id)) : ws.cutShots;
  const saveCut = (ids: string[]) => { ws.patch({ currentCut: ids }); ws.flush(); };
  const move = (id: string, direction: number) => {
    const ids = [...cutIds], index = ids.indexOf(id), next = index + direction;
    if (index < 0 || next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]]; saveCut(ids);
  };
  const [aspectRatio, setAspectRatio] = useState<VideoExportInput['aspectRatio']>('16:9');
  const [resolution, setResolution] = useState<VideoExportInput['resolution']>('720p');
  const [includeAudio, setIncludeAudio] = useState(true);
  const [includeDelivery, setIncludeDelivery] = useState(true);
  const [includeDubbing, setIncludeDubbing] = useState(false);
  const [preview, setPreview] = useState<VideoExportPreview | null>(null);
  const [prepareError, setPrepareError] = useState('');
  const [exportState, setExportState] = useState<VideoExportStatus | null>(null);
  const [reviewFilter, setReviewFilter] = useState<typeof reviewFilters[number][0]>('all');
  const shownShots = scopeShots.filter(shot => reviewFilter === 'all' || shot.status === reviewFilter);
  const selection = cutIds.join(',');
  const input = useMemo<VideoExportInput>(() => ({ scope: 'current', shotIds: selection ? selection.split(',') : [], aspectRatio, resolution, includeAudio, includeDubbing, includeDelivery }),
    [selection, aspectRatio, resolution, includeAudio, includeDubbing, includeDelivery]);
  const trims = JSON.stringify({ trims: ws.state.cutTrims, audio: ws.state.cutAudio });
  const adopted = ws.media.filter(item => item.artifact_selected_at).map(item => `${item.artifact_id}:${item.status}`).sort().join(',');
  const audioAdopted = ws.jobs.filter(job => job.kind === 'audio' && job.selected).map(job => `${job.id}:${job.artifactId}:${job.status}`).sort().join(',');
  const validity = JSON.stringify({ delivery: includeDelivery ? { shots: ws.shots.map(shot => [shot.id, shot.status, shot.title]), notes: ws.state.reviewNotes, storyboardNotes: ws.state.storyboardNotes, descriptions: ws.state.descriptions } : null, configs: ws.state.configs, outdated: ws.productionState?.nodes.filter(node => node.needsUpdate).map(node => node.jobId).sort() });
  const sources = ws.media.filter(item => item.artifact_selected_at).map(item => `${item.artifact_id}:${item.previewUrl}`).sort().join(',');
  const exporting = exportState?.status === 'running';
  const blocked = Boolean(busy) || exporting;
  const all = useRef<HTMLInputElement>(null);
  useEffect(() => { owner.current = sessionId; return () => { owner.current = undefined; }; }, [sessionId]);
  useEffect(() => { if (all.current) all.current.indeterminate = input.shotIds.length > 0 && input.shotIds.length < ws.shots.length; }, [selection, ws.shots.length]);
  useEffect(() => {
    setAudioTarget(''); setAudioPreview(null); setAdjacentOpen(false); setTrimTarget(null); setBusy(''); setResult(''); setShowOutside(false); setImportOpen(false); setExportState(null); setReviewFilter('all');
  }, [sessionId]);
  useEffect(() => {
    let alive = true;
    const bridge = getDesktopBridge();
    if (!sessionId || !bridge) return;
    const poll = async () => {
      try { const value = await bridge.getVideoExportStatus(sessionId); if (alive) setExportState(value); }
      catch { /* The project may have closed while the export panel was visible. */ }
    };
    void poll();
    const timer = setInterval(() => void poll(), 700);
    return () => { alive = false; clearInterval(timer); };
  }, [sessionId]);
  useEffect(() => {
    let alive = true;
    setAudioTarget(''); setPreview(null); setAudioPreview(null); setPrepareError('');
    const bridge = getDesktopBridge();
    if (!sessionId || !bridge || !input.shotIds.length || exporting) return;
    if (!ws.flush()) { setPrepareError('项目尚未保存'); return; }
    void bridge.prepareVideoExport(sessionId, { ...input, includeDubbing: false }).then(async base => {
      if (!alive) return; setAudioPreview(base);
      const value = input.includeDubbing ? await bridge.prepareVideoExport(sessionId, input) : base;
      if (alive) setPreview(value);
    })
      .catch(error => { if (alive) setPrepareError(errorMessage(error, '合成准备失败')); });
    return () => { alive = false; };
  }, [sessionId, input, adopted, audioAdopted, trims, validity, exporting]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (importOpen) dialog.current?.showModal();
    else dialog.current?.close();
  }, [importOpen]);
  const run = async (shotId: string, action: "export" | "import") => {
    if (!ws.project || !ws.flush()) return;
    const requestedSession = ws.project.sessionId;
    setBusy(shotId);
    setResult("");
    try {
      const bridge = getDesktopBridge()!;
      if (action === "export") {
        const exported = await bridge.exportShotDelivery(
          ws.project.sessionId,
          shotId,
        );
        if (exported && owner.current === requestedSession)
          setResult(
            `已导出 ${exported.artifactCount} 个原始视频 · ${exported.manifestPath}`,
          );
      } else {
        const imported = await bridge.registerVideoArtifact(
          ws.project.sessionId,
          shotId,
        );
        if (imported && owner.current === requestedSession) {
          setImportOpen(false);
          setResult("外部视频已登记为候选版本");
          await ws.refresh();
        }
      }
    } catch {
      if (owner.current === requestedSession) ws.setError(
        action === "export"
          ? "导出失败，请检查文件有效性、目标写入权限或同名文件"
          : "外部视频登记失败",
      );
    } finally {
      if (owner.current === requestedSession) setBusy("");
    }
  };
  const compose = async () => {
    if (!sessionId || !preview || blocked || !ws.flush()) return;
    setBusy('compose'); setResult('');
    try {
      const output = await getDesktopBridge()!.exportProjectVideo(sessionId, { ...input, fingerprint: preview.fingerprint });
      if (owner.current === sessionId) {
        const state = await getDesktopBridge()!.getVideoExportStatus(sessionId);
        if (owner.current === sessionId) {
          setExportState(state);
          if (output) setResult(`已合成 ${output.shotCount} 个镜头 · ${output.width} × ${output.height} · ${output.duration.toFixed(1)} 秒`);
        }
      }
    } catch (error) {
      if (owner.current === sessionId) ws.setError(errorMessage(error, '合成导出失败'));
    } finally { if (owner.current === sessionId) setBusy(''); }
  };
  const cancel = async () => {
    if (!sessionId || !exportState?.id) return;
    try { await getDesktopBridge()!.cancelVideoExport(sessionId, exportState.id); }
    catch (error) { if (owner.current === sessionId) ws.setError(errorMessage(error, '取消失败')); }
  };
  const progress = exportState?.phase === 'choosing' ? '选择导出位置' : exportState?.phase === 'staging' ? '核对镜头素材' :
    exportState?.phase === 'encoding' ? `正在合成镜头 ${exportState.currentClip} / ${exportState.clipCount}` :
    exportState?.phase === 'assembling' ? '正在合并成片' : '正在保存成片';
  const phaseIndex = exportPhases.findIndex(([phase]) => phase === exportState?.phase);
  return (
    <div className="delivery-page">
      <div className="delivery-list-heading"><div><h2>{t("成片范围与顺序")}</h2><span>{t("{{value0}} 个镜头已选", { value0: cutIds.length })}</span></div><div className="delivery-list-actions">
        <button aria-pressed={showOutside} onClick={() => { setShowOutside(value => !value); setReviewFilter('all'); }}>{showOutside ? t("返回当前成片") : t("添加范围外镜头（{{value0}}）", { value0: ws.shots.length - ws.cutShots.length })}</button>
      </div></div>
      <p className={`delivery-prepare-status delivery-scope-status ${prepareError ? 'is-error' : ''}`} role="status">{t(prepareError) || (!input.shotIds.length ? t("请选择镜头") : !preview ? t("正在核对采用版本…") : t("已核对采用版本 · 可合成"))}</p>
      <div className="delivery-review-summary" role="group" aria-label={t("审核状态筛选")} title={t("审核意见单独保留，不代表导出是否就绪")}>
        {reviewFilters.map(([status, label]) => <button key={status} aria-pressed={reviewFilter === status} data-status={status} onClick={() => setReviewFilter(status)}>
          <span>{t(label)}</span><strong>{status === 'all' ? ws.cutShots.length : ws.cutShots.filter(shot => shot.status === status).length}</strong>
        </button>)}
      </div>
      <div className="delivery-table-wrap">
        <table className="delivery-table">
          <thead>
            <tr>
              <th><input ref={all} type="checkbox" aria-label={t("选择全部镜头")} disabled={blocked || !ws.shots.length || ws.shots.length > 100} checked={ws.shots.length > 0 && input.shotIds.length === ws.shots.length}
                onChange={event => saveCut(event.target.checked ? ws.shots.map(shot => shot.id) : [])} /></th>
              <th>{t("镜头")}</th>
              <th>{t("采用产物")}</th>
              <th>{t("审核")}</th>
              <th>{t("交付")}</th>
            </tr>
          </thead>
          <tbody>
            {shownShots.map((shot) => {
              const take = ws.media.find(
                (media) =>
                  media.artifact_shot_id === shot.id &&
                  media.artifact_selected_at,
              );
              return (
                <tr key={shot.id} data-status={shot.status} data-shot-id={shot.id}>
                  <td><input type="checkbox" aria-label={t("选择 {{value0}}", { value0: shot.shotNumber })} checked={cutIds.includes(shot.id)} disabled={blocked || (!cutIds.includes(shot.id) && cutIds.length >= 100)}
                    onChange={event => saveCut(event.target.checked ? [...cutIds, shot.id] : cutIds.filter(id => id !== shot.id))} /></td>
                  <td><div className="delivery-shot-cell">
                    <button className="delivery-shot-link" onClick={() => onOpenShot(shot.id, false)}>
                      <span className="delivery-shot-thumb"><AdoptedThumbnail key={take?.previewUrl || shot.id} media={take} /></span>
                      <span><strong>{shot.shotNumber} · {shot.title}</strong><small>{cutIds.includes(shot.id) ? t("成片第 {{value0}} 镜", { value0: cutIds.indexOf(shot.id) + 1 }) : t("范围外镜头")} {t("· 打开制作")}</small></span>
                    </button>
                    {cutIds.includes(shot.id) && <div className="delivery-cut-order"><button aria-label={t("上移成片 {{value0}}", { value0: shot.shotNumber })} disabled={blocked || cutIds.indexOf(shot.id) === 0} onClick={() => move(shot.id, -1)}><ArrowUp size={14} /></button><button aria-label={t("下移成片 {{value0}}", { value0: shot.shotNumber })} disabled={blocked || cutIds.indexOf(shot.id) === cutIds.length - 1} onClick={() => move(shot.id, 1)}><ArrowDown size={14} /></button></div>}
                  </div></td>
                  <td>
                    <span className="delivery-take-name" title={take?.name}>{take?.name || t("未采用视频")}</span>
                    {take && <small>{t("{{value0}} × {{value1}} · {{value2}} 秒", { value0: take.width, value1: take.height, value2: take.duration.toFixed(1) })}</small>}
                    {take?.status === 'ready' && take.artifact_id && <button disabled={blocked} aria-label={t("裁切 {{value0}}", { value0: shot.shotNumber })} onClick={() => setTrimTarget(take)}>{t("基础裁切")}</button>}
                    {take?.artifact_id && ws.state.cutTrims[take.artifact_id] && <small>{t("使用")}{ws.state.cutTrims[take.artifact_id].startSeconds.toFixed(2)}—{ws.state.cutTrims[take.artifact_id].endSeconds.toFixed(2)} {t("秒")}</small>}
                    {take?.status !== 'ready' && <small>{!take ? t("先在制作区选择采用") : take.status === 'failed' ? t("预览准备失败") : t("预览准备中")}</small>}
                  </td>
                  <td>
                    <button className="delivery-review-status" data-status={shot.status} onClick={() => onOpenShot(shot.id, true)}>
                      {shot.status === 'approved' && <Check size={12} aria-hidden="true" />}
                      {t(shotStatusLabels[shot.status])}
                    </button>
                    {ws.state.reviewNotes[shot.id] && <small className="delivery-review-note" title={ws.state.reviewNotes[shot.id]}>{ws.state.reviewNotes[shot.id]}</small>}
                  </td>
                  <td>
                    <button
                      disabled={
                        blocked || !take || take.status !== "ready"
                      }
                      onClick={() => void run(shot.id, "export")}
                    >
                      <Download size={15} />
                      {busy === shot.id ? t("处理中") : t("导出原件")}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!ws.shots.length && (
          <p className="workbench-empty">
            <Film size={25} />
            {t("暂无可交付镜头")}</p>
        )}
        {ws.shots.length > 0 && !shownShots.length && <p className="delivery-filter-empty">{t("当前没有")}{reviewFilters.find(([status]) => status === reviewFilter)?.[1]}{t("镜头")}<button onClick={() => setReviewFilter('all')}>{t("查看全部镜头")}</button></p>}
      </div>
      <section className="delivery-compose" aria-label={t("合成导出")}>
        <div className="delivery-compose-heading">
          <div><strong>{t("导出设置")}</strong><span>{preview ? t("{{value0}} 个镜头 · {{value1}} 秒 · {{value2}} × {{value3}} · {{value4}} fps", { value0: preview.clips.length, value1: preview.duration.toFixed(1), value2: preview.width, value3: preview.height, value4: preview.fps }) : t("{{value0}} 个镜头已选", { value0: input.shotIds.length })}</span></div>
        </div>
        <div className="delivery-compose-options">
          <div className="delivery-option"><label htmlFor="delivery-aspect">{t("画幅")}</label><select id="delivery-aspect" value={aspectRatio} disabled={blocked} onChange={event => setAspectRatio(event.target.value as VideoExportInput['aspectRatio'])}>
            <option value="16:9">{t("16:9 横屏")}</option><option value="9:16">{t("9:16 竖屏")}</option><option value="1:1">{t("1:1 方形")}</option>
          </select></div>
          <div className="delivery-option"><label htmlFor="delivery-resolution">{t("分辨率")}</label><select id="delivery-resolution" value={resolution} disabled={blocked} onChange={event => setResolution(event.target.value as VideoExportInput['resolution'])}>
            <option value="720p">720p</option><option value="1080p">1080p</option>
          </select></div>
          <label className="delivery-audio-toggle"><input type="checkbox" checked={includeAudio} disabled={blocked} onChange={event => setIncludeAudio(event.target.checked)} />{t("保留原声")}</label>
          <label className="delivery-audio-toggle"><input type="checkbox" checked={includeDubbing} disabled={blocked} onChange={event => setIncludeDubbing(event.target.checked)} />{t("合成已采用配音")}</label>
          <details className="delivery-extra-options"><summary>{t("交付文件")} · {includeDelivery ? t("已包含") : t("不包含")}</summary><label className="delivery-audio-toggle" title={t("导出旁保存采用原件、镜头清单与参数；有合成配音文本时附 SRT 字幕草稿（需人工校对）。会占用额外本地磁盘空间。") }><input type="checkbox" checked={includeDelivery} disabled={blocked} onChange={event => setIncludeDelivery(event.target.checked)} />{t("同时整理交付文件")}</label></details>
          {preview?.clips.some(clip => clip.duration - clip.playbackDuration > 0.05) && <p>{t("按已保存的裁切区间合成；未手动裁切的生成视频沿用设定时长，原件完整保留。")}</p>}
        </div>
        <div className="delivery-export-actions">
          {exporting ? <button onClick={() => void cancel()} disabled={exportState.phase === 'choosing'} title={t("取消合成")}><Square size={15} />{t("取消合成")}</button> :
            <button className="primary" disabled={blocked || !preview} onClick={() => void compose()}><Download size={16} />{t("合成导出")}</button>}
        </div>
        <div className="delivery-compose-status" data-export-status={exportState?.status || 'idle'} role="status" aria-live="polite">
          {exportState && exportState.status !== 'idle' && <div className="delivery-progress-heading">{exporting ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : exportState.status === 'succeeded' ? <Check size={17} aria-hidden="true" /> : <Film size={17} aria-hidden="true" />}
            <div><strong>{exporting ? progress : exportState?.status === 'succeeded' ? t("成片已导出") : exportState?.status === 'failed' ? t("导出失败") : exportState?.status === 'cancelled' ? t("合成已取消") : t("准备合成")}</strong>
              <span>{exporting ? t("正在处理本地采用素材") : exportState?.status === 'succeeded' ? t("最近一次导出已完成，可在文件夹中查看") : exportState?.status === 'cancelled' ? t("采用版本保留，可调整设置后重新导出") : exportState?.status === 'failed' ? t(exportState.error ?? "") || t("检查素材与目标位置后重试") : t("使用已采用的视频，审核状态单独保留")}</span>
            </div>
          </div>}
          {exporting && <progress aria-label={t("成片导出进行中")} />}
          {exportState && exportState.status !== 'idle' && <ol className="delivery-export-phases" aria-label={t("导出阶段")}>{exportPhases.map(([phase, label], index) => {
            const completed = exportState.status === 'succeeded' || index < phaseIndex;
            return <li key={phase} data-state={completed ? 'complete' : index === phaseIndex ? exporting ? 'active' : 'stopped' : 'waiting'} aria-current={exporting && index === phaseIndex ? 'step' : undefined}>
              <span aria-hidden="true">{completed ? <Check size={11} /> : index + 1}</span>{t(label)}
            </li>;
          })}</ol>}
        </div>
        {exportState?.status === 'succeeded' && exportState.result && <div className="delivery-export-file">
          <span><small>MP4 · {exportState.result.shotCount} {t("个镜头 ·")}{exportState.result.width} × {exportState.result.height} · {exportState.result.duration.toFixed(1)} {t("秒")}</small><strong>{exportState.result.videoPath}</strong>{exportState.result.deliveryPath && <small>{t("交付目录：")}{exportState.result.deliveryPath}</small>}</span><button title={t("在文件夹中显示成片")} aria-label={t("在文件夹中显示成片")} onClick={() => {
            if (sessionId) void getDesktopBridge()!.revealVideoExport(sessionId).catch(error => ws.setError(errorMessage(error, '打开文件夹失败')));
          }}><FolderOpen size={16} /></button>
        </div>}
      </section>
      {!adjacentOpen && !audioTarget && !trimTarget && <CutPlaylist key={`${sessionId}:${preview?.fingerprint || 'pending'}:${sources}`} preview={preview} media={ws.media} reason={prepareError || (exporting ? '正在合成，完成后可连续播放' : !cutIds.length ? '请先设置当前成片范围并采用视频' : '')} />}
      <div className="delivery-secondary-actions">
        <button aria-label={t("逐对检查")} title={`${Math.max(0, cutIds.length - 1)} ${t("组接缝 · 对照末尾与开头，保存人工核对备注")}`} disabled={cutIds.length < 2 || blocked} onClick={() => { if (ws.flush()) setAdjacentOpen(true); }}>{t("相邻镜头检查")}</button>
        <button disabled={!ws.shots.length || blocked} onClick={() => { setTarget(ws.state.activeShotId || ws.shots[0]?.id || ''); setImportOpen(true); }}><Upload size={14} />{t("登记外部视频")}</button>
      </div>
      {audioTarget && audioPreview && (() => {
        const clip = audioPreview.clips.find(item => item.shotId === audioTarget), media = ws.media.find(item => item.artifact_id === clip?.artifactId);
        return clip?.audio?.artifactId && media?.previewUrl ? <AudioAlignment key={`${audioPreview.fingerprint}:${audioTarget}`} clip={clip} videoSrc={media.previewUrl} includeOriginal={includeAudio} onClose={() => setAudioTarget('')} /> : null;
      })()}
      {adjacentOpen && <AdjacentChecks key={`${sessionId}:${selection}`} onClose={() => setAdjacentOpen(false)} onOpenShot={(id, review) => { setAdjacentOpen(false); onOpenShot(id, review); }} onTrim={media => { setAdjacentOpen(false); setTrimTarget(media); }} />}
      {result && (
        <p role="status" className="delivery-result">
          {result}
        </p>
      )}
      <details className="delivery-audio-alignment" hidden={!audioPreview?.clips.some(clip => clip.audio)}><summary>{t("配音对齐")}</summary><section aria-label={t("配音对齐清单")}>
        {audioPreview ? audioPreview.clips.map(clip => <div key={clip.shotId} className="delivery-audio-row"><span><strong>{clip.number} · {clip.title}</strong><small>{clip.audio ? clip.audio.issue || t("配音 {{value0}}—{{value1}} 秒 / 镜头 {{value2}} 秒", { value0: clip.audio.offsetSeconds.toFixed(2), value1: (clip.audio.offsetSeconds + clip.audio.duration).toFixed(2), value2: clip.playbackDuration.toFixed(2) }) : t("未采用独立配音；若无需配音可保留原声")}</small></span><button disabled={blocked || !clip.audio?.artifactId} onClick={() => setAudioTarget(clip.shotId)}>{t("调整配音位置")}</button></div>) : <p>{t(prepareError ?? "") || t("确定成片范围并采用视频后，可核对配音")}</p>}
      </section></details>
      {trimTarget && <ClipTrimEditor key={trimTarget.artifact_id} media={trimTarget} shotNumber={ws.shots.find(shot => shot.id === trimTarget.artifact_shot_id)?.shotNumber || '镜头'} onClose={() => setTrimTarget(null)} />}
      <dialog
        ref={dialog}
        className="workbench-dialog create-shot-dialog"
        aria-label={t("登记外部视频")}
        onCancel={() => setImportOpen(false)}
        onClose={() => setImportOpen(false)}
      >
        <header>
          <h2>{t("登记外部视频")}</h2>
          <button
            aria-label={t("关闭登记")}
            title={t("关闭")}
            onClick={() => setImportOpen(false)}
          >
            <X size={18} />
          </button>
        </header>
        <div className="dialog-body">
          <div className="field-group">
            <label htmlFor="delivery-import-shot">{t("归属镜头")}</label>
            <select id="delivery-import-shot"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            >
              {ws.shots.map((shot) => (
                <option key={shot.id} value={shot.id}>
                  {shot.shotNumber} · {shot.title}
                </option>
              ))}
            </select>
          </div>
        </div>
        <footer>
          <button
            disabled={blocked || !target}
            className="primary"
            onClick={() => void run(target, "import")}
          >
            <Upload size={16} />
            {t("选择视频文件")}</button>
        </footer>
      </dialog>
    </div>
  );
}
