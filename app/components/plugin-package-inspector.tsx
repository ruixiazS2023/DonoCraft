'use client';
import { useEffect, useRef, useState } from 'react';
import { getDesktopBridge, type DesktopBridge, type PluginViewEntry } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';
import { useUiTranslation } from './ui-language-provider';
import { PluginView } from './plugin-view';

type Source = Awaited<ReturnType<DesktopBridge['readPluginSource']>>;
type Preview = Awaited<ReturnType<DesktopBridge['startPluginPreview']>>;
export function PluginPackageInspector({ id, version }: { id: string; version: string }) {
  const { t } = useUiTranslation(), ws = useWorkspace();
  const [open, setOpen] = useState(false), [source, setSource] = useState<Source | null>(null), [preview, setPreview] = useState<Preview | null>(null);
  const [file, setFile] = useState(''), [view, setView] = useState(''), [layout, setLayout] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null), previewRef = useRef<Preview | null>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
  useEffect(() => () => { generation.current++; if (previewRef.current) void getDesktopBridge()!.closePluginPreview(previewRef.current.sessionId).catch(() => {}); }, []);
  const close = () => { generation.current++; if (previewRef.current) void getDesktopBridge()!.closePluginPreview(previewRef.current.sessionId).catch(() => {}); previewRef.current = null; setPreview(null); setOpen(false); };
  const inspect = async () => {
    setOpen(true); setError(''); setSource(null);
    try { const value = await getDesktopBridge()!.readPluginSource(id, version); setSource(value); setFile('manifest.json'); }
    catch (cause) { setError((cause as Error).message); }
  };
  const start = async () => {
    if (!ws.project || busy) return;
    setBusy(true); setError(''); const request = ++generation.current;
    try {
      if (previewRef.current) await getDesktopBridge()!.closePluginPreview(previewRef.current.sessionId);
      const value = await getDesktopBridge()!.startPluginPreview(ws.project.sessionId, id, version);
      if (request !== generation.current) { await getDesktopBridge()!.closePluginPreview(value.sessionId); return; }
      previewRef.current = value; setPreview(value); setLayout(''); setView(value.catalog.views[0]?.id || '');
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  };
  const workspace = preview?.catalog.workspaces.find(item => item.id === layout);
  const primary = workspace?.definition.primary;
  const primaryName = primary && 'view' in primary ? primary.view : null;
  const selected = workspace ? preview?.catalog.views.find(item => item.pluginId === ((primary && 'view' in primary && primary.plugin) || workspace.pluginId) && item.id.endsWith(`/view/${primaryName}`)) : preview?.catalog.views.find(item => item.id === view);
  const secondary = workspace && preview?.catalog.views.find(item => item.pluginId === (workspace.definition.secondary.plugin || workspace.pluginId) && item.id.endsWith(`/view/${workspace.definition.secondary.view}`));
  const render = (entry: PluginViewEntry, documentId: string) => <PluginView key={`${preview!.sessionId}/${entry.id}/${documentId}`} entry={entry} documentId={documentId} previewSession={preview!.sessionId} visible={open} onProposal={() => setError(t('预览不应用正式项目修改'))} />;
  return <>
    <button type="button" onClick={() => void inspect()}>{t('源码与预览')}</button>
    <dialog ref={dialog} className="plugin-package-dialog" aria-label={t('插件源码与隔离预览')} onCancel={event => { event.preventDefault(); close(); }}>
      <header><strong>{source?.manifest.name || id} · {version}</strong><button autoFocus onClick={close}>{t('关闭')}</button></header>
      <p>{t('预览使用独立示例项目；编辑和草稿不会写入正式项目，关闭后清理。')}</p>
      {error && <p role="alert" className="agent-inline-error">{error}</p>}
      {source && <>
        <nav className="plugin-package-actions">
          <button disabled={busy || !ws.project || !(source.manifest.contributes?.views?.length || source.manifest.contributes?.workspaces?.length)} onClick={() => void start()}>{t('打开隔离预览')}</button>
          <button onClick={() => void getDesktopBridge()!.exportPluginSource(id, version).catch(cause => setError(cause.message))}>{t('导出源码包')}</button>
          <label>{t('源码文件')}<select aria-label={t('源码文件')} value={file} onChange={event => setFile(event.target.value)}><option value="manifest.json">manifest.json</option>{Object.keys(source.files).map(name => <option key={name}>{name}</option>)}</select></label>
        </nav>
        <details><summary>{t('版本差异与反馈')}</summary><ul>{source.changes.map(change => <li key={change.file}><details><summary>{change.type} · {change.file}</summary><strong>{t("上一版本")}</strong><pre>{change.before || "—"}</pre><strong>{t("当前版本")}</strong><pre>{change.after || "—"}</pre></details></li>)}</ul>{source.preview && <p role="status">{source.preview.error}</p>}<pre>{JSON.stringify(source.test, null, 2)}</pre></details>
        {preview ? <>
          <nav className="plugin-package-actions"><label>{t('预览视图')}<select aria-label={t('预览视图')} value={view} onChange={event => { setLayout(''); setView(event.target.value); }}>{preview.catalog.views.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}</select></label>
            <label>{t('预览布局')}<select aria-label={t('预览布局')} value={layout} onChange={event => setLayout(event.target.value)}><option value="">{t('单独视图')}</option>{preview.catalog.workspaces.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
          </nav>
          <div className="plugin-package-preview"><section>{selected ? render(selected, 'main') : <pre aria-label={t('示例剧本')}>{preview.fixture}</pre>}</section>{secondary && <aside style={{ width: workspace.definition.secondary.width }}>{render(secondary, 'sidebar')}</aside>}</div>
        </> : <pre className="plugin-package-source">{file === 'manifest.json' ? JSON.stringify(source.manifest, null, 2) : source.files[file]}</pre>}
      </>}
    </dialog>
  </>;
}
