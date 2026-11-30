"use client";

import { useUiTranslation } from "./ui-language-provider";
import { Copy, Pin, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { captureProductionContext } from '../lib/production-context';
import { useWorkspace } from './workspace-provider';

export function ProductionContext({ shotId, configId, nodeId }: { shotId?: string; configId?: string; nodeId?: string }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const snapshot = ws.contextSnapshot;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => { request.current += 1; setBusy(false); setError(''); setMessage(''); return () => { request.current += 1; }; }, [ws.project?.sessionId]);
  const capture = async () => {
    if (!ws.project || busy || !ws.flush()) return;
    const sequence = ++request.current;
    const project = ws.project;
    const bridge = getDesktopBridge()!;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const state = bridge.readWorkspace(project.sessionId);
      const [shots, workflow, jobResult, mediaResult, continuity] = await Promise.all([
        bridge.listShots(project.sessionId), bridge.getWorkflow(project.sessionId), bridge.listJobs(project.sessionId), bridge.listMedia(project.sessionId),
        shotId ? bridge.getContinuityState(project.sessionId, shotId, 'assets') : Promise.resolve(null),
      ]);
      if (sequence !== request.current) return;
      if (bridge.readWorkspace(project.sessionId).revision !== state.revision) throw new Error('上下文已有修改，请重新固定');
      ws.setContextSnapshot(captureProductionContext({ project, state, shots, workflow, jobs: jobResult.jobs, media: mediaResult.items,
        references: continuity?.references || [], provider: jobResult.provider, shotId, configId: configId && state.configs[configId] ? configId : undefined, nodeId }));
    } catch (cause) { if (sequence === request.current) setError(cause instanceof Error ? cause.message : '上下文读取失败'); }
    finally { if (sequence === request.current) setBusy(false); }
  };
  const changed = snapshot?.shot?.id !== shotId || (snapshot?.config && ws.state.configs[snapshot.config.id]?.revision !== snapshot.config.revision);
  return <section className="production-context-panel" aria-label={t("制作资料快照")}>
    <div className="context-capture-actions"><button className="primary" disabled={!ws.project || busy} onClick={() => void capture()}>{snapshot ? <RefreshCw size={15} /> : <Pin size={15} />}{busy ? t("读取中") : snapshot ? t("更新快照") : t("固定资料快照")}</button>
      {snapshot && <><button title={t("复制资料快照")} aria-label={t("复制资料快照")} onClick={async () => { try { await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2)); setMessage('已复制资料快照'); } catch { setError('复制失败'); } }}><Copy size={15} /></button>
        <button title={t("清空资料快照")} aria-label={t("清空资料快照")} onClick={() => ws.setContextSnapshot(null)}><X size={15} /></button></>}
    </div>
    {error && <p className="field-error" role="alert">{t(error)}</p>}
    {message && <p role="status">{t(message)}</p>}
    {snapshot && <>
      <p className="context-state">{t("本地快照 ·")}{changed ? t("当前对象已有变化") : t("已固定")}</p>
      <dl><dt>{t("项目")}</dt><dd>{snapshot.project.name}</dd><dt>{t("镜头")}</dt><dd>{snapshot.shot ? `${snapshot.shot.number} · ${snapshot.shot.title}` : t("未指定")}</dd>
        <dt>{t("生成方案")}</dt><dd>{snapshot.config ? `${snapshot.config.name} · r${snapshot.config.revision}` : t("未指定")}</dd>
        {snapshot.generationModel && <><dt>{t("生成模型")}</dt><dd>{snapshot.generationModel.name} · {snapshot.generationModel.model}</dd></>}
        {snapshot.node && <><dt>{t("画布节点")}</dt><dd>{snapshot.node.label}</dd></>}
      </dl>
      {snapshot.shot && <details open><summary>{t("镜头简报")}</summary><p>{snapshot.shot.description || t("无描述")}</p>{snapshot.shot.reviewNote && <p>{snapshot.shot.reviewNote}</p>}</details>}
      {snapshot.config && <details open><summary>{t("生成输入")}</summary><p>{snapshot.config.prompt || t("无提示词")}</p><small>{snapshot.config.aspectRatio}{snapshot.config.kind === 'video' ? t(" · {{value0}} 秒", { value0: snapshot.config.durationSeconds }) : ''} · {snapshot.config.model || t("默认模型")} {t("· 种子")}{snapshot.config.seed || t("随机")}</small></details>}
      <section className="context-references"><h3>{t("版本 ·")}{snapshot.versions.length}</h3>{snapshot.versions.map((version) => <div key={version.id}>
        <span>{version.label}<small>{version.adopted ? t("已采用") : version.comparison ? t("对比") : t("预览")}</small></span>
        <button title={t("移除版本 {{value0}}", { value0: version.label })} aria-label={t("移除版本 {{value0}}", { value0: version.label })} onClick={() => ws.setContextSnapshot({ ...snapshot, versions: snapshot.versions.filter((item) => item.id !== version.id) })}><X size={14} /></button>
      </div>)}</section>
      <section className="context-references"><h3>{t("参考资产 ·")}{snapshot.references.length}</h3>{snapshot.references.map((reference) => <div key={reference.versionId}>
        <span>{reference.name}<small>V{reference.version} · {reference.continuityNote || t("无说明")}</small></span>
        <button title={t("移除参考 {{value0}}", { value0: reference.name })} aria-label={t("移除参考 {{value0}}", { value0: reference.name })} onClick={() => ws.setContextSnapshot({ ...snapshot, references: snapshot.references.filter((item) => item.versionId !== reference.versionId) })}><X size={14} /></button>
      </div>)}</section>
    </>}
  </section>;
}
