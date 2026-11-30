"use client";

import { useUiTranslation } from "../components/ui-language-provider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArchiveRestore, ArrowLeft, ArrowRight, BookOpen, Clock3, DatabaseBackup, FolderOpen, HardDrive, Pencil, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { getDesktopBridge, LocalProject, RecentProject } from "../lib/desktop-bridge";
import { DonoOrbit } from '../components/dono-orbit';
import { GettingStartedGuide } from '../components/getting-started-guide';

const guideDismissedKey = 'donocraft:getting-started-dismissed';

export default function ProjectsPage() {
  const { t, language } = useUiTranslation();
  const router = useRouter();
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [active, setActive] = useState<LocalProject | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [renaming, setRenaming] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const load = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) { setLoaded(true); return; }
    try {
      const [items, current] = await Promise.all([bridge.listRecentProjects(), bridge.getActiveProject()]);
      setProjects(items); setActive(current);
      try { setShowGuide(items.length === 0 && localStorage.getItem(guideDismissedKey) !== '1'); } catch { setShowGuide(items.length === 0); }
    } catch { setNotice('最近项目读取失败，请重新打开项目库'); }
    finally { setLoaded(true); }
  };
  useEffect(() => { void load(); return getDesktopBridge()?.onProjectChanged((project) => { setActive(project); void load(); }); }, []);
  const openRecent = async (id: string) => {
    if (active?.id === id) { router.push('/agent'); return; }
    setBusy(id); setNotice("");
    try { await getDesktopBridge()!.openRecentProject(id); }
    catch { setNotice("项目无法打开，已从最近列表移除；请检查项目是否被移动或损坏"); await load(); }
    finally { setBusy(""); }
  };
  const choose = async (action: "createProject" | "openProject") => {
    const bridge = getDesktopBridge();
    if (!bridge) { setNotice("请在 DonoCraft 桌面版中管理本地项目"); return; }
    setBusy(action); setNotice("");
    try { await bridge[action](); await load(); } catch { setNotice("项目切换失败，请先处理当前草稿保存问题"); }
    finally { setBusy(""); }
  };
  const rename = async () => {
    if (!active || !renameValue.trim()) return;
    setBusy("rename"); setNotice("");
    try { await getDesktopBridge()!.renameProject(active.sessionId, renameValue); setRenaming(""); await load(); }
    catch { setNotice("重命名失败；名称需为 1—80 个可见字符，并确保项目文件可写"); }
    finally { setBusy(""); }
  };
  const remove = async (id: string) => {
    setBusy(id); setNotice("");
    try { await getDesktopBridge()!.removeRecentProject(id); await load(); }
    catch { setNotice("无法从最近项目中移除"); }
    finally { setBusy(""); }
  };
  const reveal = async (id: string) => {
    setBusy(id); setNotice("");
    try { await getDesktopBridge()!.revealRecentProject(id); }
    catch { setNotice("无法定位项目，请检查文件夹是否仍然存在"); }
    finally { setBusy(""); }
  };
  const backup = async () => {
    if (!active) return;
    setBusy("backup"); setNotice("");
    try { const result = await getDesktopBridge()!.backupProject(active.sessionId); if (result) setNotice(`备份已创建：${result.rootPath}`); }
    catch { setNotice("备份失败。请确认没有生成或媒体任务正在运行，并选择一个不存在的新目录"); }
    finally { setBusy(""); }
  };
  const restore = async () => {
    setBusy("restore"); setNotice("");
    try { const result = await getDesktopBridge()!.restoreProject(); if (result) { await load(); setNotice(`已恢复并打开：${result.name}`); } }
    catch { setNotice("恢复失败。请选择有效的 DonoCraft 备份和一个不存在的新目录"); }
    finally { setBusy(""); }
  };
  const dismissGuide = () => {
    setShowGuide(false);
    try { localStorage.setItem(guideDismissedKey, '1'); } catch { /* The guide remains dismissible when local storage is unavailable. */ }
  };
  return <main className="projects-page">
    <section className="projects-content">
      {active && <nav className="projects-return" aria-label={t("返回当前项目")}><Link href="/agent"><ArrowLeft size={16} aria-hidden="true" />{t("返回项目")}</Link><span title={active.name}>{active.name}</span></nav>}
      <div className="creation-welcome">
        <DonoOrbit />
        <p className="creation-eyebrow">{t("你的下一部作品，从这里开始")}</p>
        <h1>{t("让想法，")}<span>{t("开始成形。")}</span></h1>
        <p className="creation-description">{t("与 Dono 一起，把一句灵感变成剧本、分镜与影像。")}</p>
        <div className="projects-actions creation-primary-actions">
          <button className="primary" onClick={() => void choose('createProject')} disabled={Boolean(busy)}><Plus size={17} />{busy === 'createProject' ? t("正在创建…") : t("新建项目")}<span className="creation-action-arrow"><ArrowRight size={17} /></span></button>
          <button onClick={() => void choose('openProject')} disabled={Boolean(busy)}><FolderOpen size={17} />{t("打开项目")}</button>
        </div>
      </div>
      {notice && <div className="projects-notice" role="status">{t(notice)}</div>}
      <div className="projects-guide-toggle"><button type="button" aria-expanded={showGuide} onClick={() => showGuide ? dismissGuide() : setShowGuide(true)}><BookOpen size={15} aria-hidden="true" />{t('新手指引')}</button></div>
      {showGuide && <GettingStartedGuide onDismiss={dismissGuide} />}
      <section className="creation-recents" aria-labelledby="recent-projects-heading">
        <header><div><h2 id="recent-projects-heading">{t("最近创作")}</h2><span>{projects.length ? t("{{value0}} 个本地项目", { value0: projects.length }) : t("为每个想法，留一个专属空间")}</span></div><div className="projects-actions"><button onClick={() => void restore()} disabled={Boolean(busy)}><ArchiveRestore size={15} />{t("恢复备份")}</button>{active && <button onClick={() => void backup()} disabled={Boolean(busy)}><DatabaseBackup size={15} />{t("备份当前项目")}</button>}</div></header>
      {projects.length ? <div className="project-grid">{projects.map((project) => <article className={`project-card ${active?.id === project.id ? "is-active" : ""}`} key={project.id}>
        <div className="project-card-icon"><HardDrive size={20}/></div><div className="project-card-copy"><span>{active?.id === project.id ? t("当前项目") : t("本地项目")}</span>{renaming === project.id ? <div className="project-rename"><label htmlFor={`rename-${project.id}`}>{t("项目名称")}</label><input id={`rename-${project.id}`} autoFocus maxLength={80} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void rename(); if (event.key === "Escape") setRenaming(""); }}/><button onClick={() => void rename()} disabled={Boolean(busy) || !renameValue.trim()}>{t("保存")}</button><button onClick={() => setRenaming("")}>{t("取消")}</button></div> : <h2>{project.name}</h2>}<p title={project.rootPath}>{project.rootPath}</p><small><Clock3 size={13}/>{t("最近打开")}{new Date(project.lastOpenedAt).toLocaleString(language)}</small></div>
        <div className="project-card-actions">
          <button onClick={() => void openRecent(project.id)} disabled={Boolean(busy)}>{active?.id === project.id ? t("继续创作") : busy === project.id ? t("正在打开…") : t("打开")}</button>
          {active?.id === project.id && <button aria-label={t("重命名项目")} title={t("重命名项目")} onClick={() => { setRenaming(project.id); setRenameValue(project.name); }} disabled={Boolean(busy)}><Pencil size={15}/></button>}
          <button aria-label={t("在 Finder 中显示")} title={t("在 Finder 中显示")} onClick={() => void reveal(project.id)} disabled={Boolean(busy)}><FolderOpen size={15}/></button>
          <button aria-label={t("从最近项目移除")} title={t("从最近项目移除（不会删除文件）")} onClick={() => void remove(project.id)} disabled={Boolean(busy)}><X size={15}/></button>
        </div>
      </article>)}</div> : <div className="projects-empty"><FolderOpen size={22}/><div><h3>{loaded ? t("还没有本地项目") : t("正在读取最近项目…")}</h3><p>{t("新建项目默认保存在 DonoCraftProjects，可更改位置；也可以打开任意位置的项目文件夹。")}</p></div></div>}
      </section>
      <p className="creation-local-note"><HardDrive size={13} />{t("创作内容保存在本地，由你掌控。")}</p>
    </section>
  </main>;
}
