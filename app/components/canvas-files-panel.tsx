"use client";

import { useUiTranslation } from "./ui-language-provider";
import { ArrowLeft, X } from 'lucide-react';
import { useState } from 'react';
import type { ProjectFile } from '../lib/desktop-bridge';
import { StudioAssetDirectory } from './studio-asset-directory';
import { ProjectFilePreview } from './project-file-preview';
import { useWorkspace } from './workspace-provider';

export function CanvasFilesPanel({ onClose, onAttach }: { onClose: () => void; onAttach?: (file: ProjectFile) => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [file, setFile] = useState<ProjectFile | null>(null);
  if (!ws.project) return null;
  return <aside className="canvas-files-panel" aria-label={t("画布项目文件")}>
    <header>{file ? <button type="button" aria-label={t("返回项目文件")} title={t("返回项目文件")} onClick={() => setFile(null)}><ArrowLeft size={15} /></button> : null}
      <strong>{t("项目文件")}</strong><button type="button" aria-label={t("收起项目文件")} title={t("收起项目文件")} onClick={onClose}><X size={15} /></button></header>
    <div className="canvas-files-body">{file ? <ProjectFilePreview key={file.relativePath} file={file} sessionId={ws.project.sessionId} shotId={ws.state.activeShotId || undefined}
      onChanged={() => void ws.refresh()} onAttach={onAttach ? () => onAttach(file) : undefined} onCanvas={() => {
        ws.setCanvasFileRequest({ id: crypto.randomUUID(), sessionId: ws.project!.sessionId, relativePath: file.relativePath });
      }} /> : <StudioAssetDirectory sessionId={ws.project.sessionId} refreshToken={0} onOpenFile={setFile} onCanvas={file => {
        ws.setCanvasFileRequest({ id: crypto.randomUUID(), sessionId: ws.project!.sessionId, relativePath: file.relativePath });
      }} />}</div>
  </aside>;
}
