"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useRef, useState } from 'react';
import { X, ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { adjacentPairs, type AdjacentPair, type AdjacentSide } from '../lib/adjacent-checks';
import { getDesktopBridge, type ContinuityState, type LocalMedia, type WorkspaceState } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';
import { ClipVideo } from './clip-video';
import { CutPlaylist } from './cut-playlist';

type Actions = { onOpenShot: (id: string, review: boolean) => void; onTrim: (media: LocalMedia) => void };
function PairInspection({ pair, ...actions }: { pair: AdjacentPair } & Actions) {
  const { t } = useUiTranslation();
  const ws = useWorkspace(), [readId] = useState(() => crypto.randomUUID());
  const [context, setContext] = useState<ContinuityState[] | null>(null), [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0), [ready, setReady] = useState([false, false]), [failed, setFailed] = useState([false, false]);
  const [digest, setDigest] = useState({ source: '', fingerprint: '' }), [message, setMessage] = useState('');
  const previous = ws.state.cutChecks[pair.id];
  const [note, setNote] = useState(previous?.note || '');
  const sides = [pair.left, pair.right];
  useEffect(() => {
    let alive = true, sequence = 0;
    const refresh = async () => {
      const request = ++sequence;
      try {
        const values = await Promise.all(sides.map(side => getDesktopBridge()!.getContinuityState(ws.project!.sessionId, side.shotId, 'assets')));
        if (alive && request === sequence) { setContext(values); setLoading(false); }
      } catch { if (alive && request === sequence) { setContext(null); setLoading(false); } }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 1800);
    return () => { alive = false; clearInterval(timer); };
    // Only these two local asset revisions are read while this pair is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.project?.sessionId, pair.id, retry]);
  const source = pair.snapshot + JSON.stringify(context?.map(value => value.revision) ?? null);
  useEffect(() => {
    let alive = true;
    void crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)).then(value => {
      if (alive) setDigest({ source, fingerprint: Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('') });
    }).catch(() => { if (alive) setMessage('检查版本标识未能计算，请重新打开此检查'); });
    return () => { alive = false; };
  }, [source]);
  const fingerprint = digest.source === source ? digest.fingerprint : '';
  const stale = Boolean(previous && fingerprint && previous.fingerprint !== fingerprint);
  const blocked = sides.some((side, index) => side.blocked || failed[index] || !ready[index]) || !context || !ws.productionState || loading || !fingerprint;
  const stateLabel = !fingerprint || loading ? '正在核对记录版本…' : previous?.status === 'checked' && blocked ? '上次记录保留，当前预览或资料未就绪' : stale ? '内容已变更，需重新核对' : previous?.status === 'checked' ? '人工已核对' : previous?.status === 'needs_changes' ? '需要调整' : '尚未核对';
  const save = (status: WorkspaceState['cutChecks'][string]['status'], value = note) => {
    if (!fingerprint || !ws.flush()) { setMessage('检查尚未保存，请先核对项目保存状态'); return; }
    ws.patch(current => ({ ...current, cutChecks: { ...current.cutChecks, [pair.id]: { leftShotId: pair.left.shotId, rightShotId: pair.right.shotId, fingerprint, status, note: value } } }));
    setMessage(ws.flush() ? '检查记录已保存' : '检查未能保存，请检查项目保存提示');
  };
  const localIssues = [...pair.notices, ...sides.flatMap((side, index) => context?.[index]?.issues.map(issue => `${side.shot?.shotNumber || '镜头'}：${issue.title}`) || [])];
  const frame = (side: AdjacentSide, index: number) => side.range ? index === 0 ? Math.max(side.range.startSeconds, side.range.endSeconds - 1 / 24) : side.range.startSeconds : 0;
  const clips = sides.filter(side => side.shot && side.media?.artifact_id && side.range && !side.blocked).map((side, index) => {
    const range = side.range!, startSeconds = index === 0 ? Math.max(range.startSeconds, range.endSeconds - 2) : range.startSeconds;
    const endSeconds = index === 0 ? range.endSeconds : Math.min(range.endSeconds, range.startSeconds + 2);
    return { shotId: side.shotId, number: side.shot!.shotNumber, title: side.shot!.title, artifactId: side.media!.artifact_id!, duration: side.media!.duration, startSeconds, endSeconds, playbackDuration: endSeconds - startSeconds };
  });
  return <div className="adjacent-inspection">
    <div className="adjacent-status" role="status"><strong>{t(stateLabel)}</strong><span>{t("资料提示 + 人工核对，不自动判断画面连续性")}</span></div>
    <div className="adjacent-frames">{sides.map((side, index) => <section key={side.shotId} aria-label={index === 0 ? t("前镜裁切末尾") : t("后镜裁切开头")}>
      <header><strong>{side.shot?.shotNumber || t("失效镜头")} · {side.shot?.title || t("引用不可用")}</strong><small>{index === 0 ? t("裁切末尾附近") : t("裁切开头")} · {frame(side, index).toFixed(2)} {t("秒")}</small></header>
      {side.media?.previewUrl && side.range && !side.blocked && !failed[index] ? <ClipVideo key={`${readId}:${retry}:${index}`} src={`${side.media.previewUrl}?adjacent=${readId}-${retry}`} label={`${side.shot?.shotNumber} ${index === 0 ? t("裁切末尾") : t("裁切开头")}`} start={frame(side, index)} end={side.range.endSeconds} controls={false} muted
        onReady={() => setReady(value => value.map((item, i) => i === index ? true : item))} onError={() => { setFailed(value => value.map((item, i) => i === index ? true : item)); setReady(value => value.map((item, i) => i === index ? false : item)); }} /> : <div className="adjacent-frame-empty" role="status">{t(side.blocked) || t("视频预览无法读取")}</div>}
      <small>{side.range ? t("采用区间 {{value0}}—{{value1}} 秒", { value0: side.range.startSeconds.toFixed(2), value1: side.range.endSeconds.toFixed(2) }) : t("无可用区间")}</small>
      <p>{loading ? t("正在读取参考资料…") : !context ? t("参考资料未读取") : context[index].references.length ? context[index].references.map(ref => `${ref.name} V${ref.version}`).join(' / ') : t("未关联连续性参考资料；请看画面核对人物与场景")}</p>
      <div><button disabled={!side.shot} onClick={() => actions.onOpenShot(side.shotId, true)}>{t("打开")}{side.shot?.shotNumber}{t("审核")}</button><button disabled={!side.media || side.media.status !== 'ready'} onClick={() => side.media && actions.onTrim(side.media)}>{t("裁切")}{side.shot?.shotNumber}</button></div>
    </section>)}</div>
    {!loading && (!context || !ws.productionState) && <p role="alert">{t("资料或依赖状态未读取，不能标记已核对；可重新读取或先打开镜头。")}</p>}
    {localIssues.length > 0 && <ul className="adjacent-notices" aria-label={t("相邻镜头资料提示")}>{localIssues.map((issue, i) => <li key={i}>{t(issue)}</li>)}</ul>}
    <p className="adjacent-help">{t("请核对人物与服装、场景与光线、运动方向、动作和台词承接。定位画面为浏览器近似采样，局部回放可补看动作；独立配音以合成导出为准。")}</p>
    <CutPlaylist key={`${source}:${retry}`} title={t("接缝局部回放 · 前镜尾部 + 后镜开头各最多2秒")} label={t("接缝局部回放")} completedLabel="接缝局部回放结束" media={ws.media} reason="先核对两侧采用视频与区间" preview={clips.length === 2 && !failed.some(Boolean) ? { clips, duration: clips.reduce((sum, clip) => sum + clip.playbackDuration, 0), options: { shotIds: clips.map(clip => clip.shotId), aspectRatio: '16:9', resolution: '720p', includeAudio: true } } : null} />
    <label className="adjacent-note">{t("衔接备注")}<textarea aria-label={t("衔接备注")} maxLength={2000} value={note} disabled={!fingerprint || loading} onChange={event => setNote(event.target.value)} onBlur={() => { if (note !== (previous?.note || '')) save(previous?.fingerprint === fingerprint ? previous.status : 'pending'); }} /></label>
    <div className="adjacent-actions"><button disabled={blocked} onClick={() => save('checked')}><Check size={16} />{t("标记已核对")}</button><button disabled={!fingerprint || loading} onClick={() => save('needs_changes')}>{t("标记需要调整")}</button><button disabled={!fingerprint || loading} onClick={() => save('pending')}>{t("清除确认")}</button><button onClick={() => { setLoading(true); setReady([false, false]); setFailed([false, false]); setRetry(value => value + 1); }}>{t("重新读取预览与资料")}</button></div>
    {stale && <p>{t("上次记录保留，当前采用版本、区间或资料已变化；请重新看接缝后确认。")}</p>}
    {message && <p role="status">{t(message)}</p>}
  </div>;
}

export function AdjacentChecks({ onClose, ...actions }: { onClose: () => void } & Actions) {
  const { t } = useUiTranslation();
  const ws = useWorkspace(), dialog = useRef<HTMLDialogElement>(null), [selected, setSelected] = useState(0);
  const pairs = adjacentPairs({ state: ws.state, shots: ws.shots, media: ws.media, jobs: ws.jobs, production: ws.productionState });
  const index = Math.min(selected, Math.max(0, pairs.length - 1)), pair = pairs[index];
  useEffect(() => { dialog.current?.showModal(); return () => { dialog.current?.close(); }; }, []);
  return <dialog ref={dialog} className="adjacent-dialog" aria-label={t("相邻镜头检查")} onClose={() => { ws.flush(); onClose(); }} onCancel={() => { ws.flush(); onClose(); }}>
    <header><div><strong>{t("相邻镜头检查")}</strong><small>{t("只检查当前成片中实际相邻的镜头 · 无生成费用")}</small></div><button aria-label={t("关闭相邻检查")} onClick={() => dialog.current?.close()}><X size={18} /></button></header>
    {pair ? <><nav aria-label={t("相邻镜头对")}><button aria-label={t("上一对镜头")} disabled={index === 0} onClick={() => setSelected(index - 1)}><ArrowLeft size={16} /></button><label>{t("镜头对")}<select aria-label={t("选择相邻镜头对")} value={index} onChange={event => setSelected(Number(event.target.value))}>{pairs.map((item, i) => <option key={item.id} value={i}>{i + 1} / {pairs.length} · {item.left.shot?.shotNumber || t("失效镜头")} → {item.right.shot?.shotNumber || t("失效镜头")}</option>)}</select></label><button aria-label={t("下一对镜头")} disabled={index + 1 === pairs.length} onClick={() => setSelected(index + 1)}><ArrowRight size={16} /></button></nav><PairInspection key={pair.id + pair.snapshot} pair={pair} {...actions} /></> : <p role="status">{t("当前成片需要至少两个镜头才能检查相邻衔接。")}</p>}
  </dialog>;
}
