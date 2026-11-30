"use client";

import { useUiTranslation } from "./ui-language-provider";
import { Check, Save, Sparkles, WandSparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  ContinuityState,
  GenerationConfig,
  getDesktopBridge,
  PlaybookCheck,
  PlaybookItem,
  PlaybookSettingsState,
  ProjectSettings,
} from "../lib/desktop-bridge";
import { useWorkspace } from "./workspace-provider";

const settingFields: { key: keyof ProjectSettings; label: string; placeholder: string; help: string }[] = [
  { key: "visualStyle", label: "视觉风格", placeholder: "例如：写实电影感，克制构图", help: "决定整体质感与画面表达。" },
  { key: "colorPalette", label: "色彩倾向", placeholder: "例如：低饱和冷色，局部暖光", help: "记录主色、对比度和光线倾向。" },
  { key: "mood", label: "氛围", placeholder: "例如：压抑、悬疑、逐步揭示", help: "描述镜头需要传达的情绪。" },
  { key: "cameraLanguage", label: "镜头语言", placeholder: "例如：稳定慢推，关键处保留停顿", help: "记录景别、运动和节奏偏好。" },
  { key: "continuityRules", label: "保持约束", placeholder: "例如：人物服装、主光方向保持一致", help: "列出生成时希望持续保持的要素。" },
];

const usageOptions = [
  ["general", "一般参考"], ["subject", "主体"], ["identity", "人物身份"],
  ["scene", "场景"], ["composition", "构图"], ["style", "风格"],
] as const;

function emptySettings(): ProjectSettings {
  return { visualStyle: "", colorPalette: "", mood: "", cameraLanguage: "", continuityRules: "" };
}

function copySettings(value: ProjectSettings | undefined): ProjectSettings {
  return { ...emptySettings(), ...(value || {}) };
}

export function PlaybookPanel({ shotId, config }: { shotId?: string; config?: GenerationConfig }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [state, setState] = useState<PlaybookSettingsState>();
  const [items, setItems] = useState<PlaybookItem[]>([]);
  const [references, setReferences] = useState<ContinuityState>();
  const [projectDraft, setProjectDraft] = useState<ProjectSettings>(emptySettings());
  const [shotDraft, setShotDraft] = useState<ProjectSettings>(emptySettings());
  const [presetName, setPresetName] = useState("");
  const [recipeName, setRecipeName] = useState("");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [check, setCheck] = useState<PlaybookCheck>();
  const [pendingItem, setPendingItem] = useState<PlaybookItem>();
  const bridge = getDesktopBridge();
  const sessionId = ws.project?.sessionId;
  const presets = useMemo(() => items.filter((item) => item.kind === "preset"), [items]);
  const recipes = useMemo(() => items.filter((item) => item.kind === "recipe"), [items]);
  const successfulJobs = useMemo(() => ws.jobs.filter((job) => job.status === "succeeded" && job.realGeneration && job.artifactId), [ws.jobs]);

  const load = async () => {
    if (!bridge || !sessionId) return;
    try {
      const [settings, nextItems, continuity] = await Promise.all([
        bridge.getPlaybookSettings(sessionId, shotId || null),
        bridge.listPlaybookItems(sessionId),
        shotId ? bridge.getContinuityState(sessionId, shotId, "assets") : Promise.resolve(undefined),
      ]);
      setState(settings);
      setProjectDraft(copySettings(settings.project.values));
      setShotDraft(copySettings(settings.shot?.values));
      setItems(nextItems);
      setReferences(continuity);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "设定读取失败");
    }
  };

  useEffect(() => {
    setNotice("");
    setError("");
    setCheck(undefined);
    setPendingItem(undefined);
    void load();
  }, [sessionId, shotId]);

  const run = async (operation: () => Promise<unknown>, success: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      setNotice(success);
      await load();
      await ws.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = (scope: "project" | "shot") => {
    if (!bridge || !sessionId || (scope === "shot" && !shotId) || !state) return;
    const revision = scope === "project" ? state.project.revision : state.shot?.revision;
    if (revision === undefined) return;
    void run(() => bridge.savePlaybookSettings(sessionId, {
      scope, shotId: scope === "shot" ? shotId : undefined, expectedRevision: revision,
      values: scope === "project" ? projectDraft : shotDraft,
    }), scope === "project" ? "项目设定已保存" : "镜头覆盖已保存");
  };

  const applyTemplate = async (templateId: string) => {
    if (!bridge || !sessionId || !shotId || !config || !state || busy || !ws.flush()) return;
    const workspace = bridge.readWorkspace(sessionId);
    const current = workspace.configs[config.id];
    if (!current) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await bridge.applyPlaybookTemplate(sessionId, {
        templateId, targetShotId: shotId, configId: current.id, workspaceRevision: workspace.revision,
        configRevision: current.revision, settingsRevision: state.project.revision,
      });
      ws.acceptWorkspace(result.workspace);
      setNotice("起步模板已应用");
      await load();
      await ws.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "模板应用失败");
    } finally {
      setBusy(false);
    }
  };

  const savePreset = () => {
    if (!bridge || !sessionId || !shotId || !config || !presetName.trim() || !ws.flush()) return;
    const workspace = bridge.readWorkspace(sessionId);
    void run(() => bridge.savePromptPreset(sessionId, {
      name: presetName.trim(), shotId, configId: config.id, workspaceRevision: workspace.revision,
    }), "提示词预设已保存");
    setPresetName("");
  };

  const saveRecipe = () => {
    if (!bridge || !sessionId || !selectedJobId || !recipeName.trim()) return;
    void run(() => bridge.saveSuccessRecipe(sessionId, { name: recipeName.trim(), jobId: selectedJobId }), "成功方案已保存");
    setRecipeName("");
  };

  const applyItem = async (item: PlaybookItem, confirmed = false) => {
    if (!bridge || !sessionId || !shotId || !config || !ws.flush()) return;
    const workspace = bridge.readWorkspace(sessionId);
    const current = workspace.configs[config.id];
    if (!current) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const inspected = await bridge.inspectPlaybookItem(sessionId, item.id, shotId);
      setCheck(inspected);
      if (!inspected.canApply) throw new Error(inspected.issues.find((issue) => issue.severity === "error")?.detail || "当前资料无法应用");
      if (!confirmed && inspected.issues.some((issue) => issue.severity === "warning")) {
        setPendingItem(item);
        return;
      }
      const result = await bridge.applyPlaybookItem(sessionId, {
        itemId: item.id, targetShotId: shotId, configId: current.id,
        workspaceRevision: workspace.revision, configRevision: current.revision,
      });
      ws.acceptWorkspace(result.workspace);
      setPendingItem(undefined);
      setNotice(`${item.kind === "recipe" ? "成功方案" : "提示词预设"}已应用`);
      await load();
      await ws.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "应用失败");
    } finally {
      setBusy(false);
    }
  };

  const updateReferenceUsage = (reference: NonNullable<ContinuityState["references"]>[number], usage: string) => {
    if (!bridge || !sessionId || !shotId) return;
    void run(() => bridge.setShotAssetReference(sessionId, shotId, reference.assetId, reference.versionId, usage as NonNullable<typeof reference.usage>), "参考用途已更新");
  };

  return <section className="playbook-panel" aria-label={t("项目设定与成功方案")}>
    {(t(notice) || t(error)) && <div className={error ? "playbook-feedback is-error" : "playbook-feedback"} role={error ? "alert" : "status"}>{t(error) || t(notice)}</div>}
    <details open>
      <summary>{t("项目设定")}<small>{state ? `R${state.project.revision}` : t("读取中")}</small></summary>
      <div className="playbook-form">
        {settingFields.map(({ key, label, placeholder, help }) => <label key={key}>
          <span>{t(label)}<small>{state?.effective.sources[key] === "project" ? t("项目默认") : state?.effective.sources[key] === "shot" ? t("镜头覆盖") : t(help)}</small></span>
          <textarea rows={2} maxLength={key === "continuityRules" ? 2000 : 1000} placeholder={t(placeholder)} value={projectDraft[key]} onChange={(event) => setProjectDraft((previous) => ({ ...previous, [key]: event.target.value }))} />
        </label>)}
        <button className="primary" type="button" disabled={busy || !state} onClick={() => saveSettings("project")}><Save size={15} />{t("保存项目设定")}</button>
      </div>
    </details>
    <details open={Boolean(shotId)}>
      <summary>{t("镜头覆盖")}<small>{state?.shot ? `R${state.shot.revision}` : t("未选择镜头")}</small></summary>
      {shotId ? <div className="playbook-form">
        {settingFields.map(({ key, label, placeholder }) => <label key={key}>
          <span>{t(label)}<small>{state?.effective.sources[key] === "shot" ? t("当前覆盖") : t("留空使用项目默认")}</small></span>
          <textarea rows={2} maxLength={key === "continuityRules" ? 2000 : 1000} placeholder={t(placeholder)} value={shotDraft[key]} onChange={(event) => setShotDraft((previous) => ({ ...previous, [key]: event.target.value }))} />
        </label>)}
        <button type="button" disabled={busy || !state?.shot} onClick={() => saveSettings("shot")}><Save size={15} />{t("保存镜头覆盖")}</button>
      </div> : <p className="playbook-empty">{t("选择镜头后可设置只对本镜头生效的差异。")}</p>}
    </details>
    <details>
      <summary>{t("参考用途")}<small>{references ? references.references.length : 0}</small></summary>
      {references?.references.length ? <div className="playbook-reference-list">{references.references.map((reference) => <label key={reference.versionId}>
        <span><strong>{reference.name} V{reference.version}</strong><small>{reference.continuityNote || t("无连续性说明")}</small></span>
        <select aria-label={t("{{value0}} 的参考用途", { value0: reference.name })} value={reference.usage || "general"} disabled={busy} onChange={(event) => updateReferenceUsage(reference, event.target.value)}>
          {usageOptions.map(([value, label]) => <option value={value} key={value}>{t(label)}</option>)}
        </select>
      </label>)}</div> : <p className="playbook-empty">{t("当前镜头还没有参考版本。")}</p>}
    </details>
    <details>
      <summary>{t("起步模板")}<small>{state?.templates.length || 0}</small></summary>
      <div className="playbook-card-list">{state?.templates.map((template) => <article key={template.id}>
        <div><strong>{template.name}</strong><p>{template.description}</p></div>
        <button type="button" disabled={busy || !config || !shotId} onClick={() => applyTemplate(template.id)}><WandSparkles size={14} />{t("应用")}</button>
      </article>)}</div>
    </details>
    <details>
      <summary>{t("提示词预设")}<small>{presets.length}</small></summary>
      <div className="playbook-inline-form"><input aria-label={t("预设名称")} value={presetName} maxLength={80} placeholder={t("保存当前方案为预设")} onChange={(event) => setPresetName(event.target.value)} /><button type="button" disabled={busy || !presetName.trim() || !config || !shotId} onClick={savePreset}><Save size={14} />{t("保存")}</button></div>
      <div className="playbook-card-list">{presets.map((item) => <article key={item.id}>
        <div><strong>{item.name}</strong><p>{item.payload.config.prompt}</p></div>
        <button type="button" disabled={busy || !config || !shotId} onClick={() => void applyItem(item)}><Check size={14} />{t("应用")}</button>
      </article>)}</div>
    </details>
    <details>
      <summary>{t("成功方案")}<small>{recipes.length}</small></summary>
      <div className="playbook-inline-form"><select aria-label={t("成功版本")} value={selectedJobId} onChange={(event) => setSelectedJobId(event.target.value)}><option value="">{t("选择已成功的真实版本")}</option>{successfulJobs.map((job) => <option value={job.id} key={job.id}>{job.shot} · {job.name || job.prompt.slice(0, 28)} · {job.model}</option>)}</select><input aria-label={t("方案名称")} value={recipeName} maxLength={80} placeholder={t("方案名称")} onChange={(event) => setRecipeName(event.target.value)} /><button type="button" disabled={busy || !selectedJobId || !recipeName.trim()} onClick={saveRecipe}><Save size={14} />{t("保存")}</button></div>
      {!successfulJobs.length && <p className="playbook-empty">{t("暂无带真实产物的成功版本；演示任务不会保存为成功方案。")}</p>}
      <div className="playbook-card-list">{recipes.map((item) => <article key={item.id}>
        <div><strong>{item.name}</strong><p>{item.payload.source?.shotNumber ? `${item.payload.source.shotNumber} · ` : ""}{item.payload.config.prompt}</p><small>{item.payload.source?.provider || t("来源服务未知")} {t("· 来源任务")}{item.sourceJobId || t("未知")} {t("· 来源产物")}{item.sourceArtifactId || t("未知")} · {item.payload.assetRefs?.length || 0} {t("个参考版本")}</small></div>
        <button type="button" disabled={busy || !config || !shotId} onClick={() => void applyItem(item)}><Sparkles size={14} />{t("检查并应用")}</button>
      </article>)}</div>
    </details>
    {check && <div className="playbook-check" aria-label={t("应用检查结果")}><strong>{check.canApply ? t("应用检查通过") : t("需要处理问题")}</strong>{check.issues.map((issue) => <p className={`is-${issue.severity}`} key={issue.code}>{t(issue.title)}：{t(issue.detail)}</p>)}{pendingItem && check.canApply && <button className="primary" type="button" disabled={busy} onClick={() => void applyItem(pendingItem, true)}><Sparkles size={14} />{t("确认仍然应用")}</button>}</div>}
  </section>;
}
