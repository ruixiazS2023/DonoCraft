"use client";

import { useRouter } from "next/navigation";
import { useUiTranslation } from "./ui-language-provider";
import { useWorkspace } from "./workspace-provider";
import { Check, ChevronDown, ChevronUp, FolderOpen, HardDrive, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getDesktopBridge, LocalProject, RecentProject } from "../lib/desktop-bridge";

type LocalProjectControlsProps = {
  compact?: boolean;
};

export function LocalProjectControls({ compact = false }: LocalProjectControlsProps) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const router = useRouter();
  const [project, setProject] = useState<LocalProject | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    let mounted = true;
    void Promise.all([bridge.getActiveProject(), bridge.listRecentProjects()]).then(([current, recent]) => {
      if (mounted) { setProject(current); setRecentProjects(recent); }
    }).catch(() => {
      if (mounted) setNotice("无法读取本地项目状态");
    });
    const unsubscribe = bridge.onProjectChanged((current) => {
      if (mounted) setProject(current);
      void bridge.listRecentProjects().then((recent) => { if (mounted) setRecentProjects(recent); }).catch(() => undefined);
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const positionMenu = () => {
      const container = pickerRef.current;
      const menu = menuRef.current;
      if (!container || !menu) return;
      const containerRect = container.getBoundingClientRect();
      const menuWidth = menu.getBoundingClientRect().width;
      const minLeft = 12 - containerRect.left;
      const maxLeft = window.innerWidth - 12 - menuWidth - containerRect.left;
      menu.style.left = `${Math.max(minLeft, Math.min(0, maxLeft))}px`;
    };
    positionMenu();
    window.addEventListener("resize", positionMenu);
    return () => window.removeEventListener("resize", positionMenu);
  }, [open]);

  const refreshRecent = async (bridge: NonNullable<ReturnType<typeof getDesktopBridge>>) => {
    try { setRecentProjects(await bridge.listRecentProjects()); } catch { /* Recent list is optional UI state. */ }
  };

  const run = async (action: "createProject" | "openProject") => {
    const bridge = getDesktopBridge();
    setOpen(false);
    if (!bridge) {
      setNotice("请在 DonoCraft 桌面版中打开本地项目");
      window.setTimeout(() => setNotice(""), 3000);
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const nextProject = await bridge[action]();
      if (nextProject) {
        setProject(nextProject);
        await refreshRecent(bridge);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "无法切换项目，请检查草稿保存状态");
    } finally {
      setBusy(false);
    }
  };

  const openRecent = async (id: string) => {
    const bridge = getDesktopBridge();
    if (!bridge) {
      setNotice("请在 DonoCraft 桌面版中打开本地项目");
      window.setTimeout(() => setNotice(""), 3000);
      return;
    }
    setBusy(true);
    setNotice("");
    setOpen(false);
    try {
      const nextProject = await bridge.openRecentProject(id);
      setProject(nextProject);
      await refreshRecent(bridge);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "无法打开最近项目，请检查项目路径");
    } finally {
      setBusy(false);
    }
  };

  const projectLabel = project?.name || t("未打开本地项目");
  const projectPath = project?.rootPath || "桌面版可直接管理视频文件";

  return (
    <div ref={pickerRef} className={`local-project-controls ${compact ? "is-compact" : ""} ${open ? "is-open" : ""}`}>
      <button className="local-project-picker-trigger" type="button" onClick={() => !busy && setOpen((value) => !value)} aria-haspopup="dialog" aria-expanded={open} title={projectPath} disabled={busy}>
        <HardDrive size={14} aria-hidden="true" />
        <span><strong>{projectLabel}</strong><small>{project ? t("本地项目") : t("选择项目")}</small></span>
        {open ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
      </button>
      {open && <div ref={menuRef} className="local-project-menu" role="dialog" aria-label={t("选择项目")}>
        <div className="local-project-menu-actions">
          <button className="local-project-menu-action" type="button" onClick={() => { if (!ws.flush()) return; setOpen(false); router.push('/projects'); }}><HardDrive size={16} aria-hidden="true" /><span>{t("项目库")}</span></button>
          <button className="local-project-menu-action" type="button" onClick={() => void run("openProject")} disabled={busy}><FolderOpen size={16} aria-hidden="true" /><span>{t("打开文件夹")}</span></button>
          <button className="local-project-menu-action" type="button" onClick={() => void run("createProject")} disabled={busy || !ws.canCreate}><Plus size={16} aria-hidden="true" /><span>{t("新建项目")}</span></button>
        </div>
        <div className="local-project-menu-heading"><span>{t("最近项目")}</span><b>{recentProjects.length}</b></div>
        <div className="local-project-recent-list">
          {recentProjects.map((item, index) => <button className={`local-project-recent ${item.id === project?.id ? "is-active" : ""}`} key={item.id} type="button" onClick={() => void openRecent(item.id)} disabled={busy}>
            <span className={`local-project-recent-avatar tone-${index % 4}`}>{item.name.slice(0, 1) || "V"}</span>
            <span className="local-project-recent-copy"><strong>{item.name}</strong><small title={item.rootPath}>{item.rootPath}</small></span>
            {item.id === project?.id && <Check size={16} aria-label={t("当前项目")} />}
          </button>)}
          {!recentProjects.length && <div className="local-project-recent-empty">{t("还没有最近项目")}</div>}
        </div>
      </div>}
      {notice && <span className="local-project-notice" role="status">{t(notice)}</span>}
    </div>
  );
}
