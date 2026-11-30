"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, LoaderCircle, Sparkles, X } from "lucide-react";
import {
  ContinuityState,
  GenerationConfig,
  getDesktopBridge,
  ProviderSettings,
  GenerationProviderInfo,
} from "../lib/desktop-bridge";
import { ContinuityIssues, ReferenceImages } from "./asset-continuity-panel";
import { useWorkspace, versionLabel } from "./workspace-provider";
import { providerCostLabel } from '../lib/provider-labels';
import { GenerationCostDetails } from './generation-cost';
import { CameraMovementPicker } from './camera-movement-picker';
import { CanvasVoicePicker } from './canvas-voice-picker';
import { videoCapabilities } from '../../shared/video-services.cjs';
import { VideoGenerationControls } from './video-generation-controls';
import { VideoSpecificationFields } from './video-specification-fields';
import { VideoInputPicker } from './video-input-picker';
import { VideoAudioReferencePicker } from './video-audio-reference-picker';
import { GenerationModelFields, generationChannel } from './generation-model-fields';

export function GenerationInspector({
  config,
  nodeId,
}: {
  config: GenerationConfig;
  nodeId?: string;
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [continuity, setContinuity] = useState<ContinuityState>();
  const [confirmation, setConfirmation] = useState("");
  const [referenceRevision, setReferenceRevision] = useState(0);
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>();
  const [quote, setQuote] = useState<GenerationProviderInfo>();
  const [quoteError, setQuoteError] = useState('');
  const shot = ws.shots.find((item) => item.id === config.shotId);
  const channel = generationChannel(providerSettings, config.kind, config);
  const videoProviderId = channel?.providerId === 'custom' && channel.protocol === 'ark' ? 'volcengine-ark' : channel?.providerId;
  const caps = videoCapabilities(videoProviderId, config.model || channel?.model || '',config.resolution || channel?.billing?.resolution);
  const effectiveModel = config.model.trim() || channel?.model || ws.provider?.model || "未配置";
  const quoteInput = useMemo(() => ({
    configId: config.id, configRevision: config.revision,
    kind: config.kind, shot: shot?.shotNumber || '', script: shot?.title || '',
    prompt: config.prompt, model: config.model, aspectRatio: config.aspectRatio,
    durationSeconds: config.durationSeconds, seed: config.seed ? Number(config.seed) : null,
  }), [config.id, config.revision, config.kind, config.prompt, config.model, config.aspectRatio, config.durationSeconds, config.seed, shot?.shotNumber, shot?.title]);
  useEffect(() => {
    let alive = true;
    setQuote(undefined);
    setQuoteError('');
    const bridge = getDesktopBridge();
    if (!bridge || !ws.project || !shot) return;
    const sessionId = ws.project.sessionId;
    const timer = window.setTimeout(() => {
      const request = nodeId ? bridge.quoteWorkflowRun(sessionId, { scope: 'node', nodeId }).then(value => value.jobs.find(job => job.nodeId === nodeId)!.provider)
        : bridge.quoteGeneration(sessionId, quoteInput);
      void request.then(value => { if (alive) setQuote(value); })
        .catch(error => { if (alive) setQuoteError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '') : '费用估算读取失败'); });
    }, 180);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [ws.project?.sessionId, ws.modelSettingsRevision, ws.saveStatus, quoteInput, shot?.id, nodeId, referenceRevision]);
  useEffect(() => {
    let alive = true;
    void getDesktopBridge()?.getProviderSettings().then((value) => { if (alive) setProviderSettings(value); }).catch(() => {});
    return () => { alive = false; };
  }, [ws.modelSettingsRevision]);
  useEffect(() => {
    let alive = true;
    setConfirmation("");
    setError("");
    setContinuity(undefined);
    if (ws.project && config.kind !== 'audio')
      void getDesktopBridge()!
        .getContinuityState(ws.project.sessionId, config.shotId, config.kind)
        .then((value) => {
          if (alive) setContinuity(value);
        })
        .catch(() => {
          if (alive) setError("参考检查读取失败");
        });
    return () => {
      alive = false;
    };
  }, [ws.project?.sessionId, config.id, config.shotId, config.kind, referenceRevision]);
  const update = (change: Partial<GenerationConfig>) => {
    ws.updateConfig(config, change);
    setConfirmation("");
  };
  const run = async (confirmed = false) => {
    if (!ws.project || !shot || busy || !ws.flush()) return;
    const project = ws.project;
    const input = {
      kind: config.kind,
      shot: shot.shotNumber,
      script: ws.state.descriptions[shot.id] || shot.title,
      prompt: config.prompt,
      model: config.model,
      aspectRatio: config.aspectRatio,
      durationSeconds: config.durationSeconds,
      seed: config.seed ? Number(config.seed) : null,
      parentJobId: config.parentJobId,
      changeNote: config.parentJobId ? config.changeNote : "",
      nodeId: nodeId || null,
      configId: config.id,
      configRevision: config.revision,
      playbookSource: config.playbookSource || null,
    };
    setBusy(true);
    setError("");
    try {
      const bridge = getDesktopBridge()!;
      if (nodeId) {
        const prepared = await bridge.quoteWorkflowRun(project.sessionId, { scope: 'node', nodeId });
        setQuote(prepared.jobs.find(job => job.nodeId === nodeId)!.provider);
        if (!confirmed || confirmation !== prepared.fingerprint) { setConfirmation(prepared.fingerprint); return; }
        await bridge.createWorkflowRun(project.sessionId, { scope: 'node', nodeId, confirmedGenerations: prepared.generations, fingerprint: prepared.fingerprint });
        setConfirmation(''); await ws.refresh(); return;
      }
      if ((config.candidateCount || 1) > 1) throw new Error('多候选方案需要绑定画布节点后运行');
      const checked = config.kind === 'audio' ? null : await bridge.getContinuityState(
        project.sessionId,
        shot.id,
        config.kind,
      );
      setContinuity(checked || undefined);
      if (checked?.summary.errors) throw new Error("请先处理参考检查中的错误");
      if (
        checked?.summary.warnings &&
        (!confirmed || confirmation !== checked.revision)
      ) {
        setConfirmation(checked.revision);
        return;
      }
      if ((await bridge.getActiveProject())?.sessionId !== project.sessionId)
        return;
      const jobId = await bridge.enqueueJob(project.sessionId, input);
      ws.patch((previous) => ({
        ...previous,
        previews: { ...previous.previews, [shot.id]: jobId },
      }));
      setConfirmation("");
      await ws.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交失败");
    } finally {
      setBusy(false);
    }
  };
  const supported = ws.provider?.kinds.includes(config.kind);
  const parent = ws.jobs.find((job) => job.id === config.parentJobId);
  const valid = Boolean(
    config.prompt.trim() &&
    (!config.parentJobId || config.changeNote.trim()) &&
    (!config.seed ||
      (/^\d+$/.test(config.seed) && Number(config.seed) <= 2147483647)),
  );
  return (
    <section className="generation-inspector" aria-label={t("生成设置")}>
      <div className="inspector-scroll">
        <header className="generation-heading"><span><Sparkles size={14} />{config.kind === 'image' ? t("首帧生成") : config.kind === 'audio' ? t("配音生成") : t("视频生成")}</span><strong>{parent ? t("基于 {{value0}} 修改", { value0: versionLabel(parent, ws.jobs) }) : config.kind === 'audio' ? t("制作下一版配音") : t("制作下一版画面")}</strong><p>{t("调整方案后生成结果，在预览区选择采用。")}</p></header>
        <div className="field-group">
          <label htmlFor="config-name">{t("方案名称")}</label>
          <input
            id="config-name"
            value={config.name}
            maxLength={80}
            onChange={(event) => update({ name: event.target.value })}
          />
        </div>
        <div className="field-group">
          <label htmlFor="generation-prompt">{t("生成提示词")}</label>
          <textarea
            id="generation-prompt"
            value={config.prompt}
            maxLength={4000}
            rows={7}
            onChange={(event) => update({ prompt: event.target.value })}
          />
        </div>
        <div className="field-group">
          <GenerationModelFields kind={config.kind} prefix="generation" settings={providerSettings} values={config} onChange={update} />
        </div>
        {config.kind === 'video' && <label className="video-audio-toggle"><input type="checkbox" aria-label={t('视频生视频')} checked={config.videoInputMode === 'video'} onChange={event => update({videoInputMode:event.target.checked?'video':'text',referenceVideoArtifactId:null,additionalVideoArtifactIds:[],videoTaskType:undefined,...(event.target.checked?{durationSeconds:config.model === 'wan2.7-videoedit' ? 2 : Math.max(config.model === 'MiniMax-H3-Max' ? 5 : 4,Math.min(15,config.durationSeconds))}:{})})}/>{t('视频生视频')}</label>}
        {config.kind === 'video' && config.videoInputMode === 'video' && <VideoInputPicker additionalIds={config.additionalVideoArtifactIds} maxVideos={caps.maxVideos} onAdditionalChange={additionalVideoArtifactIds=>update({additionalVideoArtifactIds})} artifactId={config.referenceVideoArtifactId} shotId={config.shotId} onChange={referenceVideoArtifactId=>update({referenceVideoArtifactId})}/>}
        {config.kind === 'audio' && <CanvasVoicePicker values={config} update={update} />}
        {config.kind === 'video' && <VideoAudioReferencePicker model={effectiveModel} providerId={videoProviderId} additionalIds={config.additionalAudioArtifactIds} onAdditionalChange={additionalAudioArtifactIds=>update({additionalAudioArtifactIds})} artifactId={config.referenceAudioArtifactId} onChange={referenceAudioArtifactId => update({ referenceAudioArtifactId })} />}
        {config.kind === 'video' && <CameraMovementPicker prompt={config.prompt} onChange={prompt => update({ prompt })} />}
        <details className="generation-parameter-summary"><summary>{t("生成参数")} · {config.kind !== 'audio' && `${config.aspectRatio} · `}{config.kind === 'video' && `${config.durationSeconds} ${t("秒")} · `}{t("{{value0}} 个候选", { value0: config.candidateCount || 1 })}</summary>
        <div className="parameter-grid">
          {config.kind === "image" && <label>
            {t("画幅")}<select
              aria-label={t("画幅")}
              value={config.aspectRatio}
              onChange={(event) =>
                update({
                  aspectRatio: event.target
                    .value as GenerationConfig["aspectRatio"],
                })
              }
            >
              <option>16:9</option>
              <option>9:16</option>
              <option>1:1</option>
            </select>
          </label>}
          {config.kind === 'video' && <><VideoSpecificationFields model={effectiveModel} channel={channel} values={config} onChange={update} /><VideoGenerationControls model={effectiveModel} providerId={videoProviderId} values={config} onChange={update}/></>}
        </div>
          <label>{t("候选数量")}<select aria-label={t("镜头候选数量")} value={config.candidateCount || 1} onChange={event => update({ candidateCount: Number(event.target.value) })}>{[1, 2, 3, 4].map(count => <option key={count} value={count} disabled={!nodeId && count > 1}>{count}</option>)}</select></label>
          {!nodeId && <small>{t("多个候选需在画布节点中配置并确认运行")}</small>}
        </details>
        <details>
          <summary>{t("高级参数")}</summary>
          <label className="field-group">
            {t("种子")}<input
              value={config.seed}
              inputMode="numeric"
              maxLength={10}
              placeholder={t("随机")}
              onChange={(event) => {
                const seed = event.target.value;
                if (
                  seed === "" ||
                  (/^\d+$/.test(seed) && Number(seed) <= 2147483647)
                )
                  update({ seed });
              }}
            />
          </label>
        </details>
        {parent && (
          <section className="modification-fields">
            <div>
              <strong>{t("基于")}{t(versionLabel(parent, ws.jobs))} {t("修改")}</strong>
              <button
                onClick={() => update({ parentJobId: null, changeNote: "" })}
                title={t("取消版本修改")}
                aria-label={t("取消版本修改")}
              >
                <X size={15} />
              </button>
            </div>
            <label className="field-group">
              {t("修改意见")}<textarea
                value={config.changeNote}
                maxLength={2000}
                rows={3}
                onChange={(event) => update({ changeNote: event.target.value })}
              />
            </label>
          </section>
        )}
        {ws.project && config.kind !== 'audio' && <ReferenceImages key={`${ws.project.sessionId}:${config.shotId}`} sessionId={ws.project.sessionId}
          shotId={config.shotId} onChanged={() => { setReferenceRevision((value) => value + 1); void ws.refresh(); }} />}
        {continuity && <ContinuityIssues state={continuity} compact />}
        {!supported && (
          <p className="field-error">
            {t("当前服务不支持")}{config.kind === "image" ? t("图片") : t("视频")}{t("生成")}</p>
        )}
        <GenerationCostDetails cost={quote?.cost} />
        {error && (
          <p role="alert" className="field-error">
            {t(error)}
          </p>
        )}
      </div>
      <footer className="generation-footer">
        <button type="button" onClick={() => ws.openSettings('models')}>
          {quote?.displayName || t("读取模型服务")}
          <SettingsIcon />
        </button>
        <span className="generation-service-meta">{effectiveModel} · {quote ? quote.executionLocation === "remote" ? t("远端") : t("本机") : t("读取服务中")}</span>
        <div className="generation-quote"><span>{t("本次估算")}</span><strong>{quoteError || (quote ? t(providerCostLabel(quote)) : t("正在估算费用…"))}</strong></div>
        {confirmation && <div className="generation-confirmation" role="status"><span>{nodeId ? t("已准备 {{value0}} 个候选任务", { value0: config.candidateCount || 1 }) : t("参考检查包含提醒，请核对后提交")}</span><button type="button" onClick={() => setConfirmation('')}>{t("返回调整")}</button></div>}
        {!valid && <span className="generation-required">{!config.prompt.trim() ? t("填写生成提示词后可提交") : config.parentJobId && !config.changeNote.trim() ? t("填写修改意见后可提交") : t("请核对种子参数")}</span>}
        <button
          className="primary"
          disabled={
            busy ||
            !valid ||
            !supported ||
            !ws.project ||
            ws.saveStatus === "error"
            || !quote || quote.cost.details?.blocked
          }
          onClick={() => void run(Boolean(confirmation))}
        >
          {busy ? (
            <LoaderCircle className="spin" size={16} />
          ) : (
            <Sparkles size={16} />
          )}
          {confirmation
            ? nodeId ? t("确认提交 {{value0}} 个任务", { value0: config.candidateCount || 1 }) : t("确认参考警告并生成")
            : busy
              ? t("正在提交")
              : t("生成新版本")}
        </button>
      </footer>
    </section>
  );
}
function SettingsIcon() {
  return <ArrowRight size={13} />;
}
