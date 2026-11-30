"use client";

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe2, Monitor } from 'lucide-react';
import { modelConnections } from '../../shared/model-connections.cjs';
import { useUiTranslation } from './ui-language-provider';

const logos: Record<string, string> = {
  openai: 'openai', aliyun: 'qwen-color', deepseek: 'deepseek-color', zhipu: 'zhipu-color',
  kimi: 'moonshot', anthropic: 'claude-color', 'volcengine-ark': 'volcengine-color',
  minimax: 'minimax-color', kling: 'kling-color', 'aliyun-wan': 'alibabacloud-color', elevenlabs: 'elevenlabs',
};
const providers = ['custom', ...Object.keys(modelConnections).filter(id => id !== 'custom' && id !== 'local-demo')];
function ProviderLogo({ id }: { id: string }) {
  return <span className="provider-logo" aria-hidden="true">{logos[id]
    ? <img src={`/provider-logos/${logos[id]}.svg`} alt="" width={24} height={24} />
    : id === 'custom' ? <Globe2 size={22} /> : <Monitor size={22} />}</span>;
}
export function ProviderSelect({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (id: string) => void }) {
  const { t } = useUiTranslation();
  const [open, setOpen] = useState(false), [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const revealActive = (index: number) => {
    const list = menu.current, option = list?.children[index] as HTMLElement | undefined;
    if (!list || !option) return;
    const top = option.offsetTop, bottom = top + option.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  };
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    menu.current?.focus({ preventScroll: true });
    revealActive(providers.indexOf(value));
  }, [open, value]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const choose = (id: string) => { if (id !== value) onChange(id); setOpen(false); trigger.current?.focus(); };
  return <div className="provider-select" ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button id="connection-provider" type="button" ref={trigger} disabled={disabled} aria-labelledby="connection-provider-label"
      aria-haspopup="listbox" aria-expanded={open} aria-controls="connection-provider-options"
      onClick={() => { setActive(providers.indexOf(value)); setOpen(!open); }}
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(providers.indexOf(value)); setOpen(true); } }}>
      <ProviderLogo id={value} /><span>{t(modelConnections[value].name)}</span><ChevronDown size={16} />
    </button>
    {open && <div id="connection-provider-options" className="provider-options" role="listbox" aria-labelledby="connection-provider-label"
      tabIndex={0} ref={menu} aria-activedescendant={`provider-option-${providers[active]}`}
      onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? providers.length - 1 : (active + (event.key === 'ArrowDown' ? 1 : -1) + providers.length) % providers.length;
          setActive(next); revealActive(next);
        } else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(providers[active]); }
        else if (event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
      }}>
      {providers.map((id, index) => <div id={`provider-option-${id}`} key={id} role="option" aria-selected={value === id}
        className={active === index ? 'is-active' : ''} onMouseMove={() => setActive(index)} onClick={() => choose(id)}>
        <ProviderLogo id={id} /><span>{t(modelConnections[id].name)}</span>{value === id && <Check size={16} />}
      </div>)}
    </div>}
  </div>;
}
