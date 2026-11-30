"use client";

import { useUiTranslation } from "./ui-language-provider";
import { BookOpenText, Clapperboard, PanelLeft, Plus, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseScript, replaceScriptText, type ScriptChapter, type ScriptRange, type ScriptScene } from '../lib/script-structure';
import { useWorkspace } from './workspace-provider';
import { ScriptEntitiesPanel } from './script-entities-panel';

type Position = { chapter: number; scene: number };

export function StructuredScriptEditor({ focusRange, shotId, onAgentSelection, onExtract, onImport }: { onImport: () => void; focusRange?: { range: ScriptRange } | null; shotId?: string; onAgentSelection?: (range: ScriptRange) => void; onExtract?: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const script = ws.state.script;
  const chapters = useMemo(() => parseScript(script), [script]);
  const [position, setPosition] = useState<Position>({ chapter: 0, scene: 0 });
  const [selection, setSelection] = useState<ScriptRange | null>(null);
  const [view, setView] = useState<'text' | 'entities'>('text');
  const body = useRef<HTMLTextAreaElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState<boolean | null>(null);
  const outlineVisible = outlineOpen ?? !compact;
  useEffect(() => {
    const element = workspace.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 560));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { setPosition({ chapter: 0, scene: 0 }); setSelection(null); setView('text'); setOutlineOpen(null); }, [ws.project?.id]);
  const chapterIndex = Math.min(position.chapter, chapters.length - 1);
  const selectedChapter = chapters[chapterIndex];
  const sceneIndex = Math.min(position.scene, selectedChapter.scenes.length - 1);
  const selectedScene = selectedChapter.scenes[sceneIndex];
  const activeShot = ws.shots.find(shot => shot.id === (shotId || ws.state.activeShotId));

  const moveTo = (range: ScriptRange) => {
    setView('text');
    for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex++) {
      const sceneIndex = chapters[chapterIndex].scenes.findIndex(scene => range.start >= scene.titleStart && range.start <= scene.bodyEnd);
      if (sceneIndex < 0) continue;
      const scene = chapters[chapterIndex].scenes[sceneIndex];
      setPosition({ chapter: chapterIndex, scene: sceneIndex });
      requestAnimationFrame(() => {
        const editor = body.current;
        if (!editor) return;
        const start = Math.max(0, Math.min(range.start - scene.contentStart, editor.value.length));
        const end = Math.max(start, Math.min(range.end - scene.contentStart, editor.value.length));
        editor.focus();
        editor.setSelectionRange(start, end);
        editor.scrollTop = Math.max(0, editor.scrollHeight * start / Math.max(1, editor.value.length) - editor.clientHeight / 3);
        setSelection({ start: scene.contentStart + start, end: scene.contentStart + end });
      });
      return;
    }
  };

  useEffect(() => {
    if (focusRange) moveTo(focusRange.range);
    // A new focus request is a new object, even when it selects the same passage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRange]);

  const replace = (start: number, end: number, value: string) => {
    const next = replaceScriptText(script, ws.state.scriptRanges, start, end, value);
    if (next.script.length > 200000) { ws.setError('剧本不能超过 20 万字'); return false; }
    ws.patch(previous => ({ ...previous, ...next }));
    setSelection(null);
    return true;
  };
  const select = (chapter: number, scene: number) => { setPosition({ chapter, scene }); setSelection(null); };
  const rename = (part: ScriptChapter | ScriptScene, kind: 'chapter' | 'scene', title: string) => {
    if (title.includes('\n')) return;
    const marker = kind === 'chapter' ? '# ' : '## ';
    if (!part.explicit) {
      if (!title.trim()) return;
      replace(kind === 'chapter' ? selectedChapter.start : selectedScene.bodyStart, kind === 'chapter' ? selectedChapter.start : selectedScene.bodyStart, `${marker}${title}\n`);
      return;
    }
    const isMarkdown = script.slice(part.titleStart - marker.length, part.titleStart) === marker;
    replace(part.titleStart, part.titleEnd, isMarkdown ? title : `${marker}${title}`);
  };
  const addChapter = () => {
    const prefix = script ? (script.endsWith('\n\n') ? '' : script.endsWith('\n') ? '\n' : '\n\n') : '';
    const next = replaceScriptText(script, ws.state.scriptRanges, script.length, script.length, `${prefix}# 新章节\n\n`);
    if (next.script.length > 200000) { ws.setError('剧本不能超过 20 万字'); return; }
    ws.patch(previous => ({ ...previous, ...next }));
    const nextChapters = parseScript(next.script);
    setPosition({ chapter: nextChapters.length - 1, scene: 0 });
    setSelection(null);
  };
  const addScene = (chapterIndex: number) => {
    const chapter = chapters[chapterIndex];
    const at = chapter.end;
    const before = script.slice(0, at);
    const prefix = before ? (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') : '';
    const suffix = at < script.length && !script.slice(at).startsWith('\n') ? '\n' : '';
    const next = replaceScriptText(script, ws.state.scriptRanges, at, at, `${prefix}## 新场景\n\n${suffix}`);
    if (next.script.length > 200000) { ws.setError('剧本不能超过 20 万字'); return; }
    ws.patch(previous => ({ ...previous, ...next }));
    const nextChapters = parseScript(next.script);
    const sceneIndex = nextChapters[chapterIndex].scenes.findIndex(item => item.titleStart === at + prefix.length + 3);
    setPosition({ chapter: chapterIndex, scene: sceneIndex < 0 ? nextChapters[chapterIndex].scenes.length - 1 : sceneIndex });
    setSelection(null);
  };
  const linked = ws.shots.flatMap(shot => {
    const range = ws.state.scriptRanges[shot.id];
    return range && range.start < selectedScene.bodyEnd && range.end > selectedScene.bodyStart ? [{ shot, range }] : [];
  });
  const rememberSelection = () => {
    const editor = body.current;
    if (!editor) return;
    setSelection({ start: selectedScene.contentStart + editor.selectionStart, end: selectedScene.contentStart + editor.selectionEnd });
  };
  const bodyText = script.slice(selectedScene.contentStart, selectedScene.contentEnd);
  const paragraphs = bodyText.trim() ? bodyText.trim().split(/\n\s*\n/).length : 0;

  const selectedLength = selection ? Math.max(0, selection.end - selection.start) : 0;
  return <div ref={workspace} className="script-workspace" data-outline={outlineVisible} data-compact={compact}>
    <div className="script-toolbar">
      <div className="script-view-tabs segmented" aria-label={t("剧本视图")}><button type="button" aria-pressed={view === 'text'} onClick={() => setView('text')}>{t("正文")}</button><button type="button" aria-pressed={view === 'entities'} onClick={() => setView('entities')}>{t("角色 / 场景 / 道具")}</button></div>
      <div className="script-toolbar-actions">
        <span className="script-word-count" title={ws.state.fileName || undefined}>{script.length} {t("字")}</span>
        <button type="button" className="script-import" disabled={!ws.project} onClick={onImport} title={t("导入 TXT / MD")} aria-label={t("导入 TXT / MD")}><Upload size={15} aria-hidden="true" /></button>
        {view === 'text' && <button type="button" className="script-focus-toggle" aria-label={outlineVisible ? t("收起剧本目录") : t("显示剧本目录")} title={outlineVisible ? t("收起目录，专注写作") : t("显示章节与场景目录")} aria-pressed={!outlineVisible} onClick={() => setOutlineOpen(!outlineVisible)}><PanelLeft size={15} aria-hidden="true" /></button>}
      </div>
    </div>
    {view === 'entities' ? <ScriptEntitiesPanel onSource={moveTo} onExtract={onExtract} /> : <div className="script-structure">
    <aside className="script-outline" aria-label={t("剧本目录")} hidden={!outlineVisible}>
      <header><span><BookOpenText size={16} aria-hidden="true" />{t("剧本目录")}</span><button type="button" title={t("新建章节")} aria-label={t("新建章节")} onClick={addChapter}><Plus size={16} /></button></header>
      <nav aria-label={t("章节与场景")}>{chapters.map((chapter, outlineChapterIndex) => <div className="script-outline-chapter" key={`${chapter.start}-${outlineChapterIndex}`}>
        <div className="script-outline-chapter-row"><button type="button" className={chapterIndex === outlineChapterIndex ? 'is-current' : ''} onClick={() => select(outlineChapterIndex, 0)}><span>{String(outlineChapterIndex + 1).padStart(2, '0')}</span><strong>{chapter.title || t("未命名章节")}</strong></button><button type="button" title={t("在{{value0}}中新增场景", { value0: chapter.title || t("本章") })} aria-label={t("在{{value0}}中新增场景", { value0: chapter.title || t("本章") })} onClick={() => addScene(outlineChapterIndex)}><Plus size={14} /></button></div>
        <div className="script-outline-scenes">{chapter.scenes.map((scene, outlineSceneIndex) => <button type="button" key={`${scene.titleStart}-${outlineSceneIndex}`} aria-current={chapterIndex === outlineChapterIndex && sceneIndex === outlineSceneIndex ? 'true' : undefined} className={chapterIndex === outlineChapterIndex && sceneIndex === outlineSceneIndex ? 'is-current' : ''} onClick={() => select(outlineChapterIndex, outlineSceneIndex)}><span>{String(outlineSceneIndex + 1).padStart(2, '0')}</span><strong>{scene.title || t("未命名场景")}</strong></button>)}</div>
      </div>)}</nav>
    </aside>
    <section className="script-scene" aria-label={t("场景正文")}>
      <header className="script-scene-context"><span>{t("第")}{chapterIndex + 1} {t("章 / 场景")}{sceneIndex + 1}</span><span>{bodyText.length} {t("字 ·")}{paragraphs} {t("段")}</span></header>
      <label className="script-chapter-title"><span className="visually-hidden">{t("章节标题")}</span><input aria-label={t("章节标题")} value={selectedChapter.explicit ? selectedChapter.title : ''} placeholder={selectedChapter.title} maxLength={80} onChange={event => rename(selectedChapter, 'chapter', event.target.value)} /></label>
      <label className="script-scene-title"><span className="visually-hidden">{t("场景标题")}</span><input aria-label={t("场景标题")} value={selectedScene.explicit ? selectedScene.title : ''} placeholder={selectedScene.title} maxLength={80} onChange={event => rename(selectedScene, 'scene', event.target.value)} /></label>
      <label htmlFor="structured-script-body" className="visually-hidden">{t("正文")}</label>
      <textarea readOnly={!ws.canCreate} id="structured-script-body" ref={body} value={bodyText} maxLength={200000} placeholder={t("写下这个场景的动作、对白与画面。")} onChange={event => {
        const nextBody = event.target.value;
        const needsBoundary = selectedScene.contentEnd === selectedScene.bodyEnd && selectedScene.bodyEnd < script.length && nextBody && !nextBody.endsWith('\n');
        replace(selectedScene.contentStart, selectedScene.contentEnd, nextBody + (needsBoundary ? '\n' : ''));
      }} onSelect={rememberSelection} />
      {linked.length > 0 && <div className="script-scene-links"><span><Clapperboard size={14} aria-hidden="true" />{t("关联镜头")}</span>{linked.map(({ shot, range }) => <button type="button" key={shot.id} onClick={() => moveTo(range)}>{shot.shotNumber} · {shot.title}</button>)}</div>}
      {(onAgentSelection || activeShot) && <footer className="script-selection-toolbar">
        <span className="script-selection-status" role="status">{selectedLength ? t("已选择 {{value0}} 字{{value1}}", { value0: selectedLength, value1: selectedLength > 12000 && onAgentSelection ? t(" · Dono 每次最多处理 12000 字") : '' }) : t("选中文字，可交给 Dono 或关联镜头")}</span>
        {selectedLength > 0 && <div className="script-selection-actions">
          {onAgentSelection && <button type="button" disabled={selectedLength > 12000} onClick={() => selection && onAgentSelection(selection)}>{t("交给 Dono")}</button>}
          {activeShot && <button type="button" onClick={() => { if (selection) ws.patch(previous => ({ ...previous, scriptRanges: { ...previous.scriptRanges, [activeShot.id]: selection } })); }}>{t("关联到")}{activeShot.shotNumber}</button>}
        </div>}
      </footer>}
    </section>
  </div>}
  </div>;
}
