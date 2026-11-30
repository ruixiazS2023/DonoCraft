"use client";

import { useUiTranslation } from "./ui-language-provider";
import { File, FolderOpen, ImagePlus, LoaderCircle, Plus } from "lucide-react";
import { useState } from "react";
import { getDesktopBridge, ProjectFile } from "../lib/desktop-bridge";

import { startProjectFileDrag } from "../lib/project-file-drag";

export function ProjectFilePreview({ file, sessionId, shotId, onChanged, onAttach, onCanvas }: { file: ProjectFile; sessionId: string; shotId?: string; onChanged: () => void; onAttach?: () => void; onCanvas?: () => void }) {
  const { t } = useUiTranslation();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [broken, setBroken] = useState(false);
  const choose = async () => {
    if (!shotId || busy) return;
    setBusy(true); setMessage("");
    try {
      const result = await getDesktopBridge()!.selectReferenceImages(sessionId, shotId, file.relativePath);
      if (result?.assets.length) { setMessage("已用于当前镜头"); onChanged(); }
      else if (result?.failures.length) setMessage(result.failures[0].error);
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : "选择图片失败"); }
    finally { setBusy(false); }
  };
  return <section className="project-file-preview" aria-label={t("文件预览")}>
    <header><div><strong draggable onDragStart={event => startProjectFileDrag(event.dataTransfer, sessionId, file.relativePath)}>{file.name}</strong><small>{file.relativePath}</small></div>
      <button title={t("在文件管理器中显示")} aria-label={t("在文件管理器中显示")} onClick={() => void getDesktopBridge()!.revealProjectFile(sessionId, file.relativePath).catch(() => setMessage("文件已移动或无法访问"))}><FolderOpen size={16} /></button>
      {onAttach && <button type="button" onClick={onAttach}><Plus size={16} aria-hidden="true" />{t("添加到对话")}</button>}
      {onCanvas && /\.(png|jpe?g|webp|mp4|mov|mkv|webm)$/i.test(file.name) && <button type="button" onClick={onCanvas}><Plus size={16} />{t("添加到画布")}</button>}
      {file.kind === "image" && /\.(png|jpe?g|webp)$/i.test(file.name) && <button disabled={!shotId || busy} onClick={() => void choose()}>{busy ? <LoaderCircle size={15} className="spin" /> : <ImagePlus size={15} />}{t("用于当前镜头")}</button>}
    </header>
    <div className="project-file-stage" draggable onDragStart={event => startProjectFileDrag(event.dataTransfer, sessionId, file.relativePath)}>{!broken && file.previewUrl ? file.kind === "image" ? <img src={file.previewUrl} alt={file.name} onError={() => setBroken(true)} /> : <video src={file.previewUrl} controls onError={() => setBroken(true)} /> : <div><File size={40} /><p>{broken ? t("预览不可用") : file.name}</p></div>}</div>
    {message && <p role="status">{t(message)}</p>}
  </section>;
}
