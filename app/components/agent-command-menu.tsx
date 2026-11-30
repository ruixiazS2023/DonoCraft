"use client";

import { useUiTranslation } from "./ui-language-provider";
import { ArrowUpRight, Slash, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

export type AgentCommand = {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  prompt?: string;
  run?: () => void;
  disabled?: string;
};

export function AgentCommandMenu({ input, commands, active, onSelect, onHighlight, onDismiss }: {
  input: RefObject<HTMLTextAreaElement | null>;
  commands: AgentCommand[];
  active: number;
  onSelect: (command: AgentCommand) => void;
  onHighlight: (index: number) => void;
  onDismiss: () => void;
}) {
  const { t } = useUiTranslation();
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = panel.current, anchor = input.current?.closest('form');
    if (!element || !anchor) return;
    if (!element.matches(':popover-open')) element.showPopover();
    const position = () => {
      const box = anchor.getBoundingClientRect();
      const above = box.top - 12, below = innerHeight - box.bottom - 12;
      const up = above >= 180 || above >= below;
      element.style.width = `${Math.min(box.width, innerWidth - 24)}px`;
      element.style.maxHeight = `${Math.max(80, Math.min(360, up ? above : below))}px`;
      element.style.left = `${Math.max(12, Math.min(box.left, innerWidth - element.offsetWidth - 12))}px`;
      element.style.top = `${up ? Math.max(8, box.top - element.offsetHeight - 8) : box.bottom + 8}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(element);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [input, commands.length]);
  useEffect(() => {
    panel.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && event.target !== input.current) onDismiss();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [input, onDismiss]);
  return <section ref={panel} popover="manual" className="agent-command-menu" aria-label={t("Dono 快捷命令")}>
    <header><Slash size={14} aria-hidden="true" /><strong>{t("快捷命令")}</strong><span>{commands.length} {t("项")}</span></header>
    <div role="listbox" id="agent-command-list" aria-label={t("Dono 命令")}>
      {commands.map((command, index) => <button type="button" role="option" tabIndex={-1} id={`agent-command-${command.id}`} key={command.id}
        aria-selected={active === index} disabled={Boolean(command.disabled)} title={command.disabled ? t(command.disabled) : undefined}
        onPointerDown={event => event.preventDefault()} onPointerMove={() => { if (!command.disabled) onHighlight(index); }} onClick={() => onSelect(command)}>
        <span className="agent-command-icon"><command.icon size={17} aria-hidden="true" /></span>
        <span className="agent-command-copy"><strong>{t(command.label)}<code>/{command.id}</code></strong><small>{t(command.disabled || command.description)}</small></span>
        <ArrowUpRight size={13} aria-hidden="true" />
      </button>)}
      {!commands.length && <p className="agent-command-empty" role="status">{t("没有匹配的命令，试试「剧本」或「画布」")}</p>}
    </div>
    <footer><span>{t("↑ ↓ 选择 · Enter 确认 · Esc 关闭")}</span><span>{t("创作指令先填入草稿")}</span></footer>
  </section>;
}
