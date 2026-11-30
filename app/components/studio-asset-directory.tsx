"use client";

import { useUiTranslation } from "./ui-language-provider";
import { ChevronDown, ChevronRight, File, Files, Film, Folder, FolderInput, FolderOpen, ImageIcon, ImagePlus, LoaderCircle, RefreshCw, X } from "lucide-react";
import { KeyboardEvent, MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileImportResult, getDesktopBridge, ProjectFile } from "../lib/desktop-bridge";

import { startProjectFileDrag } from "../lib/project-file-drag";

type MenuPosition = { x: number; y: number; directory: string; target: string; trigger: HTMLElement };

function FileMenu({ position, onClose, onAction }: {
  position: MenuPosition;
  onClose: (restoreFocus?: boolean) => void;
  onAction: (action: "files" | "folder" | "reveal" | "refresh") => void;
}) {
  const { t } = useUiTranslation();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menu.current!;
    const { width, height } = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(position.x, innerWidth - width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(position.y, innerHeight - height - 8))}px`;
    element.querySelector<HTMLButtonElement>("button")?.focus();
  }, [position]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) onClose(false); };
    const dismiss = () => onClose(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [onClose]);
  return createPortal(<div ref={menu} className="project-file-menu" role="menu" aria-label={t("项目文件操作")}
    onContextMenu={(event) => event.preventDefault()} onKeyDown={(event) => {
      const buttons = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>("button"));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      } else if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onClose(true); }
    }}>
    <button role="menuitem" onClick={() => onAction("files")}><Files size={15} />{t("批量导入文件")}</button>
    <button role="menuitem" onClick={() => onAction("folder")}><FolderInput size={15} />{t("导入文件夹")}</button>
    <div role="separator" />
    <button role="menuitem" onClick={() => onAction("reveal")}><FolderOpen size={15} />{t("在文件管理器中显示")}</button>
    <button role="menuitem" onClick={() => onAction("refresh")}><RefreshCw size={15} />{t("刷新")}</button>
  </div>, document.body);
}

export function StudioAssetDirectory({ sessionId, refreshToken, onOpenFile, onCanvas }: {
  sessionId: string | null;
  refreshToken: number;
  onOpenFile: (file: ProjectFile) => void;
  onCanvas?: (file: ProjectFile) => void;
}) {
  const { t } = useUiTranslation();
  const [entries, setEntries] = useState<Record<string, ProjectFile[]>>({});
  const [expanded, setExpanded] = useState<string[]>([""]);
  const [revision, setRevision] = useState(0);
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<FileImportResult | null>(null);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const alive = useRef(true);
  const importLock = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!sessionId) return;
    let mounted = true;
    let fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const bridge = getDesktopBridge();
        if (!bridge) return;
        const results = await Promise.all(expanded.map(async (directory) => {
          try { return [directory, await bridge.listProjectFiles(sessionId, directory)] as const; }
          catch (cause) { if (!directory) throw cause; return [directory, []] as const; }
        }));
        if (mounted) { const next = Object.fromEntries(results); setEntries(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next); setReadError(""); }
      } catch { if (mounted) setReadError("项目文件读取失败"); }
      finally { fetching = false; if (mounted) setLoading(false); }
    };
    void refresh();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => { await refresh(); if (mounted) timer = setTimeout(poll, document.hidden ? 30000 : 10000); };
    const resume = () => { if (!document.hidden) void refresh(); };
    const unsubscribe = getDesktopBridge()?.onWorkspaceChanged(change => { if (change.files) void refresh(); });
    timer = setTimeout(poll, 10000);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => { mounted = false; clearTimeout(timer); unsubscribe?.(); window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume); };
  }, [sessionId, refreshToken, revision, expanded]);

  const closeMenu = (restoreFocus = true) => {
    if (restoreFocus) menu?.trigger.focus();
    setMenu(null);
  };
  const openMenu = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
    event.preventDefault(); event.stopPropagation();
    if (!sessionId || importing) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-file-path]");
    const filePath = target?.dataset.filePath || "";
    const directory = target?.dataset.kind === "directory" ? filePath : filePath.split("/").slice(0, -1).join("/");
    const trigger = target || event.currentTarget;
    const rect = trigger.getBoundingClientRect();
    setMenu({ directory, target: filePath, trigger, ...("clientX" in event ? { x: event.clientX, y: event.clientY } : { x: rect.left + 16, y: rect.bottom }) });
  };
  const act = async (action: "files" | "folder" | "reveal" | "refresh") => {
    if (!sessionId || !menu || importLock.current) return;
    const { directory, target } = menu;
    closeMenu();
    setError("");
    if (action === "refresh") { setRevision((value) => value + 1); return; }
    importLock.current = true;
    try {
      const bridge = getDesktopBridge()!;
      if (action === "reveal") { await bridge.revealProjectFile(sessionId, target); return; }
      setImporting(true); setResult(null);
      const imported = await bridge.importProjectFiles(sessionId, directory, action);
      if (alive.current && imported) {
        setResult(imported);
        setExpanded((items) => items.includes(directory) ? items : [...items, directory]);
        setRevision((value) => value + 1);
      }
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { importLock.current = false; if (alive.current) setImporting(false); }
  };
  const renderFiles = (directory: string, depth: number) => (entries[directory] || []).map((file) => {
    const folder = file.kind === "directory";
    const open = expanded.includes(file.relativePath);
    const Icon = folder ? open ? FolderOpen : Folder : file.kind === "image" ? ImageIcon : file.kind === "video" ? Film : File;
    return <div key={file.relativePath} role="none">
      <div className="project-file-entry">
      <button className="project-file-row" role="treeitem" aria-expanded={folder ? open : undefined} aria-level={depth + 1}
        draggable={!folder && Boolean(sessionId)} onDragStart={event => {
          if (!folder && sessionId) startProjectFileDrag(event.dataTransfer, sessionId, file.relativePath);
        }} data-file-path={file.relativePath} data-kind={file.kind} title={file.relativePath} style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => folder ? setExpanded((items) => open ? items.filter((item) => item !== file.relativePath && !item.startsWith(file.relativePath + "/")) : [...items, file.relativePath]) : onOpenFile(file)}>
        {folder ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : <span className="file-row-indent" />}
        <Icon size={15} /><span>{file.name}</span>
      </button>
      {onCanvas && /\.(png|jpe?g|webp|mp4|mov|mkv|webm)$/i.test(file.name) && <button className="project-file-add-canvas" type="button" title={t("添加到画布")} aria-label={t("将 {{value0}} 添加到画布", { value0: file.name })} onClick={() => onCanvas(file)}><ImagePlus size={14} /></button>}
      </div>
      {folder && open && <div role="group">{entries[file.relativePath] ? entries[file.relativePath].length ? renderFiles(file.relativePath, depth + 1) : <p className="project-folder-empty">{t("空文件夹")}</p> : <p className="project-folder-empty">{t("读取中")}</p>}</div>}
    </div>;
  });
  return <section className="studio-asset-directory" aria-label={t("项目文件")} tabIndex={0} onContextMenu={openMenu}
    onKeyDown={(event) => { if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event); }}>
    <div className="studio-asset-directory-head"><h2>{t("项目文件")}</h2></div>
    {importing && <p className="asset-import-progress" role="status"><LoaderCircle size={14} className="spin" />{t("正在导入")}</p>}
    {result && <div className="asset-import-result" role="status"><div><span>{t("已导入")}{result.imported.length} {t("项")}{result.failures.length ? t("，失败 {{value0}} 项", { value0: result.failures.length }) : ""}</span>
      <button title={t("关闭导入结果")} aria-label={t("关闭导入结果")} onClick={() => setResult(null)}><X size={14} /></button></div>
      {result.failures.length > 0 && <details><summary>{t("失败详情")}</summary><ul>{result.failures.map((failure, index) => <li key={index}>{failure.name}：{t(failure.error)}</li>)}</ul></details>}</div>}
    {error && <p className="asset-import-error" role="alert">{t(error)}</p>}
    {readError && <p className="asset-import-error" role="alert">{t(readError)}</p>}
    <div role="tree" aria-label={t("项目文件目录")}>{renderFiles("", 0)}</div>
    {!entries[""]?.length && <p className="project-folder-empty">{loading ? t("读取中") : t("空文件夹")}</p>}
    {menu && <FileMenu position={menu} onClose={closeMenu} onAction={(action) => void act(action)} />}
  </section>;
}
