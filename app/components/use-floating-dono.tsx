'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject, type HTMLAttributes, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { DonoIcon } from './dono-icon';
import { useUiTranslation } from './ui-language-provider';

const size = 56, margin = 16;
type Point = { x: number; y: number };
type Frame = Point & { width: number; height: number };
export type FloatingDonoControls = { titleBar: HTMLAttributes<HTMLElement>; resizeHandles: ReactNode; manipulating: boolean };
const limit = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

// Keep the existing conversation mounted; only its presentation changes.
export function useFloatingDono(active: boolean, container: RefObject<HTMLElement | null>, running: boolean, nodeLabel: (id: string) => string | null, onNodeDrop: (id: string) => boolean, compactHeight: number, fullscreen = false) {
  const { t } = useUiTranslation();
  const [phase, setPhase] = useState<'closed' | 'opening' | 'open' | 'closing'>('closed');
  const phaseRef = useRef(phase); phaseRef.current = phase;
  const motion = useRef<Animation[]>([]);
  const interrupted = useRef<{ transform: string; borderRadius: string } | null>(null);
  const focusAfterMotion = useRef<'composer' | 'launcher' | null>(null);
  const [dragVisual, setDragVisual] = useState({ dragging: false, lean: 0, stretch: 1, trailX: 0, trailY: 0 });
  const [dropTarget, setDropTarget] = useState<{ id: string; label: string; x: number; y: number } | null>(null);
  const highlightedNode = useRef<HTMLElement | null>(null);
  function clearDropTarget() {
    highlightedNode.current?.removeAttribute('data-dono-reference-drop'); highlightedNode.current = null; setDropTarget(null);
  }
  function findNodeAt(x: number, y: number) {
    // Ignore only this assistant, so menus/documents in front of the canvas still block a drop.
    const hit = document.elementsFromPoint(x, y).find(element => !element.closest('#dono-conversation, .dono-floating-launcher, .dono-reference-drop-hint'));
    const wrapper = hit?.closest<HTMLElement>('.react-flow__node[data-id]');
    const card = wrapper?.querySelector<HTMLElement>('.production-node');
    if (!wrapper || !card || card.inert || !container.current?.contains(wrapper)) return null;
    const id = wrapper.dataset.id!, label = nodeLabel(id);
    return label ? { id, label, card } : null;
  }
  function probeNode(x: number, y: number) {
    const node = findNodeAt(x, y);
    if (!node) { clearDropTarget(); return; }
    if (highlightedNode.current !== node.card) {
      highlightedNode.current?.removeAttribute('data-dono-reference-drop');
      highlightedNode.current = node.card; node.card.setAttribute('data-dono-reference-drop', 'true');
    }
    setDropTarget({ id: node.id, label: node.label, x, y });
  }
  function dropNode(x: number, y: number) {
    const node = findNodeAt(x, y); clearDropTarget();
    if (node && onNodeDrop(node.id)) reveal();
  }
  const open = phase !== 'closed';
  useLayoutEffect(() => {
    if (!fullscreen) return;
    const panel = container.current?.querySelector<HTMLElement>('#dono-conversation');
    if (!panel) return;
    if (open && !panel.matches(':popover-open')) panel.showPopover();
    else if (!open && panel.matches(':popover-open')) panel.hidePopover();
    return () => { if (panel.matches(':popover-open')) panel.hidePopover(); };
  }, [fullscreen, open, container]);
  const [point, setPoint] = useState<Point | null>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [panelPosition, setPanelPosition] = useState<Point | null>(null);
  const [panelSize, setPanelSize] = useState<{ width: number; height: number } | null>(null);
  const [manipulating, setManipulating] = useState(false);
  const panelGesture = useRef<{ id: number; edge: string; start: Point; frame: Frame; moved: boolean } | null>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; origin: Point; last: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const clamp = (p: Point, b = bounds): Point => ({
    x: Math.max(margin, Math.min(p.x, b.width - size - margin)),
    y: Math.max(margin, Math.min(p.y, b.height - size - margin)),
  });
  useLayoutEffect(() => {
    if (!active || !container.current) { setPhase('closed'); focusAfterMotion.current = null; return; }
    const element = container.current;
    const resize = () => {
      const next = { width: element.clientWidth, height: element.clientHeight };
      if (motion.current.some(animation => animation.playState === 'running')) {
        motion.current.forEach(animation => animation.cancel());
        setPhase(phaseRef.current === 'closing' ? 'closed' : 'open');
      }
      panelGesture.current = null; drag.current = null; setManipulating(false); clearDropTarget();
      setDragVisual({ dragging: false, lean: 0, stretch: 1, trailX: 0, trailY: 0 });
      setBounds(next);
      setPoint(previous => clamp(previous ?? { x: 24, y: next.height - size - 24 }, next));
    };
    resize();
    const observer = new ResizeObserver(resize); observer.observe(element);
    // Entering focus mode must not leave keyboard focus in the hidden conversation.
    if (!fullscreen && element.querySelector('.agent-conversation')?.contains(document.activeElement)) launcher.current?.focus();
    const cancelGesture = () => {
      panelGesture.current = null; drag.current = null; setManipulating(false); clearDropTarget();
      setDragVisual({ dragging: false, lean: 0, stretch: 1, trailX: 0, trailY: 0 }); suppressClick.current = true;
    };
    const escapeGesture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (!panelGesture.current && !drag.current)) return;
      event.preventDefault(); event.stopImmediatePropagation(); cancelGesture();
    };
    window.addEventListener('blur', cancelGesture); window.addEventListener('keydown', escapeGesture, true);
    return () => { observer.disconnect(); highlightedNode.current?.removeAttribute('data-dono-reference-drop');
      highlightedNode.current = null; window.removeEventListener('blur', cancelGesture); window.removeEventListener('keydown', escapeGesture, true); };

  }, [active, container]);
  useLayoutEffect(() => {
    if (!active || !open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open], :popover-open:not(#dono-conversation)') ||
        [...document.querySelectorAll<HTMLElement>('[role="menu"]')].some(menu => menu.getClientRects().length)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      minimize();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [active, open]);
  function transition(next: 'opening' | 'closing') {
    const panel = container.current?.querySelector<HTMLElement>('#dono-conversation');
    if (motion.current.some(animation => animation.playState === 'running') && panel) {
      const style = getComputedStyle(panel);
      interrupted.current = { transform: style.transform, borderRadius: style.borderRadius };
    }
    motion.current.forEach(animation => animation.cancel());
    panelGesture.current = null; setManipulating(false); clearDropTarget();
    focusAfterMotion.current = next === 'opening' ? 'composer' : 'launcher';
    setPhase(next);
  }
  function minimize() { if (phaseRef.current !== 'closed' && phaseRef.current !== 'closing') transition('closing'); }
  function toggle() { if (phaseRef.current === 'closed' || phaseRef.current === 'closing') reveal(); else minimize(); }
  function reveal() {
    if (phaseRef.current === 'open') document.getElementById('agent-input')?.focus();
    else if (phaseRef.current !== 'opening') transition('opening');
  }
  useLayoutEffect(() => {
    if (!active) return;
    if (phase === 'closed' || phase === 'open') {
      if (focusAfterMotion.current === 'composer') document.getElementById('agent-input')?.focus();
      if (focusAfterMotion.current === 'launcher') {
        const media = document.querySelector('.dono-media-fullscreen-preview:popover-open') ?? document.fullscreenElement;
        if (media) (media.querySelector<HTMLElement>('video, button, [tabindex]') ?? media as HTMLElement).focus();
        else launcher.current?.focus();
      }
      focusAfterMotion.current = null;
      return;
    }
    const panel = container.current?.querySelector<HTMLElement>('#dono-conversation');
    const ball = launcher.current;
    if (!panel || !ball) return;
    const finish = () => setPhase(phase === 'opening' ? 'open' : 'closed');
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { interrupted.current = null; finish(); return; }
    const surface = panel.getBoundingClientRect(), orb = ball.getBoundingClientRect();
    const sphere = { transform: `translate(${orb.left - surface.left}px, ${orb.top - surface.top}px) scale(${size / surface.width}, ${size / surface.height})`, borderRadius: '50%' };
    const expanded = { transform: 'translate(0px, 0px) scale(1, 1)', borderRadius: getComputedStyle(panel).borderRadius };
    const opening = phase === 'opening', duration = opening ? 440 : 300;
    const start = interrupted.current ?? (opening ? sphere : expanded); interrupted.current = null;
    const animation = panel.animate([start, opening ? expanded : sphere], {
      id: 'dono-surface-morph', duration, easing: opening ? 'cubic-bezier(.2,.82,.22,1)' : 'cubic-bezier(.55,0,.8,.35)', fill: 'both',
    });
    const content = Array.from(panel.children).map(child => child.animate(opening
      ? [{ opacity: 0, offset: 0 }, { opacity: 0, offset: .4 }, { opacity: 1, offset: 1 }]
      : [{ opacity: 1, offset: 0 }, { opacity: 0, offset: .35 }, { opacity: 0, offset: 1 }], { duration, fill: 'both' }));
    motion.current = [animation, ...content];
    void animation.finished.then(finish, () => {});
    return () => { motion.current.forEach(item => item.cancel()); motion.current = []; };
  }, [phase, active, container]);
  const p = point ?? { x: 24, y: Math.max(margin, bounds.height - size - 24) };
  const minHeight = compactHeight || 360;
  const width = Math.min(panelSize?.width ?? 560, bounds.width - margin * 2);
  const height = Math.min(Math.max(panelSize?.height ?? (compactHeight || 560), minHeight), bounds.height - margin * 2);
  const frame: Frame = {
    x: limit(panelPosition?.x ?? p.x, margin, bounds.width - width - margin),
    y: limit(panelPosition?.y ?? p.y - height - 12, margin, bounds.height - height - margin), width, height,
  };
  const panelStyle = {
    '--dono-panel-x': `${frame.x}px`, '--dono-panel-y': `${frame.y}px`,
    '--dono-panel-width': `${width}px`, '--dono-panel-height': `${height}px`,
  } as CSSProperties;
  function updateFrame(origin: Frame, edge: string, dx: number, dy: number) {
    let { x, y, width: w, height: h } = origin;
    const minWidth = Math.min(360, bounds.width - margin * 2), minimumHeight = Math.min(minHeight, bounds.height - margin * 2);
    if (edge === 'move') {
      x = limit(x + dx, margin, bounds.width - w - margin); y = limit(y + dy, margin, bounds.height - h - margin);
    } else {
      if (edge.includes('w')) { x = limit(x + dx, margin, origin.x + w - minWidth); w = origin.x + w - x; }
      if (edge.includes('e')) w = limit(w + dx, minWidth, bounds.width - margin - x);
      if (edge.includes('n')) { y = limit(y + dy, margin, origin.y + h - minimumHeight); h = origin.y + h - y; }
      if (edge.includes('s')) h = limit(h + dy, minimumHeight, bounds.height - margin - y);
      setPanelSize({ width: w, height: h });
    }
    setPanelPosition({ x, y });
    // The hidden orb follows the panel so collapsing returns to the new location.
    setPoint(clamp({ x, y: y + h + 12 }));
  }
  function beginPanelGesture(event: ReactPointerEvent<HTMLElement>, edge: string) {
    if (phaseRef.current !== 'open' || event.button !== 0 || !event.isPrimary) return;
    if (edge === 'move' && (event.target as HTMLElement).closest('button, a, input, textarea, select, [role="button"]')) return;
    event.preventDefault(); event.stopPropagation(); clearDropTarget(); event.currentTarget.setPointerCapture(event.pointerId);
    panelGesture.current = { id: event.pointerId, edge, start: { x: event.clientX, y: event.clientY }, frame, moved: false };
    setManipulating(true);
  }
  function movePanelGesture(event: ReactPointerEvent<HTMLElement>) {
    const gesture = panelGesture.current;
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.start.x, dy = event.clientY - gesture.start.y;
    if (Math.hypot(dx, dy) > 5) gesture.moved = true;
    updateFrame(gesture.frame, gesture.edge, dx, dy);
    if (gesture.edge === 'move' && gesture.moved) probeNode(event.clientX, event.clientY);
  }
  function endPanelGesture() { panelGesture.current = null; setManipulating(false); clearDropTarget(); }
  function finishPanelGesture(event: ReactPointerEvent<HTMLElement>) {
    const gesture = panelGesture.current; endPanelGesture();
    if (gesture?.id === event.pointerId && gesture.edge === 'move' && gesture.moved) dropNode(event.clientX, event.clientY);
  }
  const titleBar: HTMLAttributes<HTMLElement> = {
    tabIndex: 0, role: 'group', 'aria-label': t('移动 Dono 浮窗'), title: t('拖动标题栏移动，拖到节点上松手引用，方向键微调位置'),
    onPointerDown: event => beginPanelGesture(event, 'move'), onPointerMove: movePanelGesture,
    onPointerUp: finishPanelGesture, onPointerCancel: endPanelGesture, onLostPointerCapture: endPanelGesture,
    onKeyDown: event => {
      if (event.target !== event.currentTarget) return;
      const delta: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
      if (!delta[event.key]) return;
      event.preventDefault(); event.stopPropagation(); const step = event.shiftKey ? 32 : 8;
      updateFrame(frame, 'move', delta[event.key].x * step, delta[event.key].y * step);
    },
  };
  const resizeHandles = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'].map(edge => <div key={edge}
    className={`dono-floating-resize is-${edge}`} role={edge === 'se' ? 'button' : undefined} tabIndex={edge === 'se' ? 0 : undefined}
    aria-hidden={edge !== 'se' ? true : undefined} aria-label={edge === 'se' ? t('调整 Dono 浮窗大小') : undefined}
    title={t('拖动边缘或角落调整大小，方向键微调，Home 恢复大小')}
    onPointerDown={event => beginPanelGesture(event, edge)} onPointerMove={movePanelGesture}
    onPointerUp={finishPanelGesture} onPointerCancel={endPanelGesture} onLostPointerCapture={endPanelGesture}
    onKeyDown={event => {
      const delta: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
      if (event.key === 'Home') { event.preventDefault(); setPanelSize(null); }
      if (!delta[event.key]) return;
      event.preventDefault(); event.stopPropagation(); const step = event.shiftKey ? 32 : 8;
      updateFrame(frame, 'se', delta[event.key].x * step, delta[event.key].y * step);
    }} />);
  const controls: FloatingDonoControls = { titleBar, resizeHandles, manipulating };
  const release = () => { drag.current = null; clearDropTarget(); setDragVisual({ dragging: false, lean: 0, stretch: 1, trailX: 0, trailY: 0 }); };
  const ball = active && <button ref={launcher} type="button" className="dono-floating-launcher" style={{ left: p.x, top: p.y, '--dono-lean': `${dragVisual.lean}deg`, '--dono-stretch': dragVisual.stretch,
      '--dono-trail-x': `${dragVisual.trailX}px`, '--dono-trail-y': `${dragVisual.trailY}px` } as CSSProperties}
    data-phase={phase} data-dragging={dragVisual.dragging} aria-hidden={open} tabIndex={open ? -1 : 0}
    aria-label={t('Dono 悬浮助手')} aria-expanded={open} aria-controls="dono-conversation" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home"
    aria-describedby="dono-floating-help" title={`${t('点击打开 Dono，拖到节点上松手引用')} · ⌘/Ctrl+Shift+D`} data-running={running}
    onClick={event => { if (suppressClick.current && event.detail !== 0) { suppressClick.current = false; return; } if (open) minimize(); else reveal(); }}
    onKeyDown={event => {
      const delta: Record<string, Point> = { ArrowLeft: { x: -24, y: 0 }, ArrowRight: { x: 24, y: 0 }, ArrowUp: { x: 0, y: -24 }, ArrowDown: { x: 0, y: 24 } };
      if (event.key === 'Home' || delta[event.key]) {
        event.preventDefault(); event.stopPropagation();
        setPanelPosition(null);
        setPoint(clamp(event.key === 'Home' ? { x: 24, y: bounds.height - size - 24 } : { x: p.x + delta[event.key].x, y: p.y + delta[event.key].y }));
      }
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      suppressClick.current = false; clearDropTarget();
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: p, last: { x: event.clientX, y: event.clientY }, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const start = drag.current; if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (Math.hypot(dx, dy) > 5) start.moved = true;
      if (start.moved) {
        suppressClick.current = true; setPanelPosition(null); setPoint(clamp({ x: start.origin.x + dx, y: start.origin.y + dy }));
        const vx = event.clientX - start.last.x, vy = event.clientY - start.last.y;
        setDragVisual({ dragging: true, lean: Math.max(-14, Math.min(14, vx * .5)), stretch: 1 + Math.min(.1, Math.hypot(vx, vy) / 500),
          trailX: Math.max(-8, Math.min(8, -vx * .25)), trailY: Math.max(-8, Math.min(8, -vy * .25)) });
        start.last = { x: event.clientX, y: event.clientY };
        probeNode(event.clientX, event.clientY);
      }
    }}
    onPointerUp={event => {
      const moved = drag.current?.id === event.pointerId && drag.current.moved; release();
      if (moved) dropNode(event.clientX, event.clientY);
    }}
    onPointerCancel={() => { release(); suppressClick.current = true; }}
    onLostPointerCapture={release}>
    <span className="dono-floating-core"><DonoIcon size={32} spinning={running} /><span className="dono-floating-indicator" aria-hidden="true" /></span>
    <span id="dono-floating-help" className="visually-hidden">{t('点击展开对话，拖到节点上松手引用。方向键移动，Home 回到左下角。')}</span>
  </button>;
  const dropHint = active && dropTarget && <div className="dono-reference-drop-hint" role="status"
    style={{ left: Math.max(8, Math.min(dropTarget.x + 18, innerWidth - 248)), top: Math.max(8, Math.min(dropTarget.y + 22, innerHeight - 48)) }}>
    {t('松手引用「{{value0}}」', { value0: dropTarget.label })}
  </div>;
  return { open: active && open, panelStyle, ball, minimize, reveal, toggle, controls, dropHint };
}
