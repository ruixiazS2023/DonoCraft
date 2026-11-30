'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { getDesktopBridge, type OpenPluginView, type PluginCommandProposal, type PluginViewEntry } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';
import { useUiTranslation } from './ui-language-provider';

export type PluginViewController = { close: () => Promise<boolean> };
export const PluginView = forwardRef<PluginViewController, { entry: PluginViewEntry; documentId: string; visible: boolean; previewSession?: string; onProposal: (proposal: PluginCommandProposal) => void }>(function PluginView({ entry, documentId, visible: requestedVisible, previewSession, onProposal }, ref) {
  const root = useRef<HTMLDivElement>(null);
  const [intersected, setIntersected] = useState(false);
  const visible = requestedVisible && intersected;
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setIntersected(entry.isIntersecting));
    if (root.current) observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  const ws = useWorkspace(); const { t, language } = useUiTranslation();
  const bridge = getDesktopBridge(); const sessionId = previewSession || ws.project!.sessionId;
  const [opened, setOpened] = useState<OpenPluginView | null>(null);
  const [staging, setStaging] = useState(false);
  const [saveError, setSaveError] = useState('');
  const pendingStage = useRef<{ value: unknown } | null>(null);
  const [dirty, setDirty] = useState(false), [error, setError] = useState(''), [restart, setRestart] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null), port = useRef<MessagePort | null>(null);
  const lastPong = useRef(Date.now());
  const connected = useRef<{ frame: HTMLIFrameElement; token: string } | null>(null);
  const current = useRef<OpenPluginView | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const revision = useRef({ script: ws.state.script, value: 0 });
  if (revision.current.script !== ws.state.script) revision.current = { script: ws.state.script, value: revision.current.value + 1 };
  const context = useRef({ theme: ws.theme, language, visible, readOnly: previewSession ? false : !ws.canCreate, revision: previewSession ? 0 : revision.current.value, selection: { shotId: previewSession ? '' : ws.state.activeShotId }, state: opened?.state });
  context.current = { theme: ws.theme, language, visible, readOnly: previewSession ? false : !ws.canCreate, revision: previewSession ? 0 : revision.current.value, selection: { shotId: previewSession ? '' : ws.state.activeShotId }, state: opened?.state };
  const sendContext = (extra = {}) => port.current?.postMessage({ type: 'context', context: { ...context.current, ...extra } });
  useEffect(() => {
    let disposed = false;
    setError(''); setSaveError(''); setStaging(false); pendingStage.current = null; setOpened(null);
    void bridge!.openPluginView(sessionId, entry.handle, documentId).then(value => {
      if (disposed) { void bridge!.closePluginView(sessionId, value.id, true).catch(() => {}); return; }
      current.current = value; setOpened(value); setDirty(value.dirty);
    }).catch(cause => { if (!disposed) setError(cause.message); });
    return () => {
      disposed = true; port.current?.close(); port.current = null;
      const value = current.current; current.current = null;
      if (value) void bridge!.closePluginView(sessionId, value.id, true).catch(() => {});
    };
  }, [bridge, sessionId, entry.handle, documentId, restart]);
  // A duplicate load must not replace a live port; only the initialized SDK starts a connection.
  useEffect(() => {
    const ready = (event: MessageEvent) => {
      const element = frame.current, value = current.current;
      if (!element || !value || event.source !== element.contentWindow || event.data?.type !== 'donocraft-view-ready') return;
      const token = value.html.match(/<script nonce="([a-f0-9]+)">/)?.[1];
      if (!token || event.data.token !== token || (connected.current?.frame === element && connected.current.token === token)) return;
      connected.current = { frame: element, token };

      port.current?.close();
      const channel = new MessageChannel(); port.current = channel.port1; lastPong.current = Date.now();
      let requests = 0;
      channel.port1.onmessage = ({ data }) => {
        if (data?.type === 'pong') { lastPong.current = Date.now(); return; }
        if (data?.type === 'error') { fail(String(data.message)); return; }
        if (data?.type !== 'request' || !Number.isSafeInteger(data.id) || typeof data.method !== 'string') return;
        if (++requests > 32) { channel.port1.postMessage({ type: 'response', id: data.id, error: '视图请求过多' }); requests--; return; }
        const stage = data.method === 'view.stage' ? { value: data.args } : null;
        if (stage) { pendingStage.current = stage; setStaging(true); setDirty(true); }
        // One queue orders state edits, Save and Close; authority comes only from this opened instance.
        queue.current = queue.current.catch(() => {}).then(async () => {
          try {
            if (port.current !== channel.port1) return;
            if (data.method === 'command.invoke' && (previewSession || !ws.flush())) throw new Error(t('项目保存失败'));
            const result = await bridge!.requestPluginView(sessionId, value.id, data.method, data.args);
            if (port.current !== channel.port1) return;
            if (stage && pendingStage.current === stage) { pendingStage.current = null; setStaging(false); setSaveError(''); setDirty((result as { dirty: boolean }).dirty); }
            if (data.method === 'view.save' || data.method === 'view.discard') setDirty(false);
            if (data.method === 'command.invoke') onProposal(result as PluginCommandProposal);
            channel.port1.postMessage({ type: 'response', id: data.id, value: result });
          } catch (cause) { if (stage) { setStaging(false); setSaveError((cause as Error).message); } channel.port1.postMessage({ type: 'response', id: data.id, error: (cause as Error).message }); }
          finally { requests--; }
        });
      };
      frame.current?.contentWindow?.postMessage({ type: 'donocraft-view-connect', context: { ...context.current, state: value.state } }, '*', [channel.port2]);

    };
    window.addEventListener('message', ready);
    return () => window.removeEventListener('message', ready);
  }, [bridge, sessionId, entry.handle, documentId, previewSession, ws.flush, t, onProposal]);
  useEffect(() => { sendContext(); }, [ws.theme, language, visible, ws.canCreate, ws.state.activeShotId]);
  useEffect(() => { const timer = setTimeout(() => { if (!previewSession) ws.flush(); sendContext(); }, 500); return () => clearTimeout(timer); }, [ws.state.script]); // live selection/theme, no document remount
  useEffect(() => {
    const timer = setInterval(() => {
      if (!port.current || !visible || document.hidden) { lastPong.current = Date.now(); return; }
      if (Date.now() - lastPong.current > 15000) { fail(t('插件视图没有响应')); return; }
      port.current.postMessage({ type: 'ping' });
    }, 3000);
    return () => clearInterval(timer);
  }, [visible, sessionId]);
  useEffect(() => {
    const prepare = (event: Event) => {
      const task = (async () => {
        await queue.current;
        const stage = pendingStage.current, value = current.current;
        if (stage && value) {
          await bridge!.requestPluginView(sessionId, value.id, 'view.stage', stage.value);
          if (pendingStage.current === stage) pendingStage.current = null;
        }
      })();
      (event as CustomEvent<{ waitUntil: (task: Promise<void>) => void }>).detail.waitUntil(task);
    };
    window.addEventListener('donocraft:prepare-quit', prepare);
    return () => window.removeEventListener('donocraft:prepare-quit', prepare);
  }, [bridge, sessionId]);
  useImperativeHandle(ref, () => ({ close: async () => {
    await queue.current.catch(() => {});
    const value = current.current;
    if (!value) return true;
    if (pendingStage.current) { await bridge!.requestPluginView(sessionId, value.id, 'view.stage', pendingStage.current.value); pendingStage.current = null; }
    const closed = await bridge!.closePluginView(sessionId, value.id);
    if (closed) current.current = null;
    return closed;
  } }));
  async function save(discard = false) {
    try {
      await queue.current;
      if (!current.current) return;
      if (pendingStage.current && !discard) { await bridge!.requestPluginView(sessionId, current.current.id, 'view.stage', pendingStage.current.value); }
      pendingStage.current = null;
      const value = await bridge!.requestPluginView(sessionId, current.current.id, discard ? 'view.discard' : 'view.save') as { state: unknown; dirty: boolean };
      setStaging(false); setSaveError(''); setDirty(false); if (discard) sendContext({ state: value.state, reset: true });
    } catch (cause) { setSaveError((cause as Error).message); }
  }
  const fail = (message: string) => {
    setError(message); port.current?.close(); port.current = null;
    if (current.current) void bridge!.errorPluginView(sessionId, current.current.id, message).catch(() => {});
    current.current = null;
  };
  return <div ref={root} className="plugin-view" data-plugin-view={entry.id}>
    <div className="plugin-view-toolbar">
      <span role="status">{staging ? t('正在保存恢复草稿') : dirty ? t(saveError ? '未保存 · 草稿写入失败' : '未保存 · 恢复草稿已保留') : t('已保存')}</span>
      <button disabled={!opened || !dirty || Boolean(error)} onClick={() => void save()}>{t('保存')}</button>
      <button disabled={!opened || !dirty || Boolean(error)} onClick={() => void save(true)}>{t('放弃更改')}</button>
      <button onClick={() => { setRestart(value => value + 1); }}>{t('重新打开视图')}</button>
    </div>
    {saveError && <p className="agent-inline-error" role="alert">{saveError}</p>}
    {error ? <div className="plugin-view-error" role="alert"><strong>{t('插件视图暂时不可用')}</strong><p>{t(error)}</p><p>{t('恢复草稿已保留，可以重新打开视图。')}</p></div>
      : opened ? <iframe ref={frame} title={entry.title} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={opened.html} /> : <p role="status">{t('正在打开插件视图')}</p>}
  </div>;
});
