"use client";

import { ChevronDown } from 'lucide-react';
import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type Ref } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'list' | 'onChange'> & {
  showAllOnFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  value: string;
  options: readonly (string | undefined)[];
  onValueChange: (value: string) => void;
};

export function SuggestionInput({ inputRef, showAllOnFocus = false, value, options, onValueChange, disabled, readOnly, onKeyDown, onFocus, onBlur, onClick, ...props }: Props) {
  const { t } = useUiTranslation();
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [filtering, setFiltering] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const composing = useRef(false);
  const choices = [...new Set(options.filter((option): option is string => Boolean(option)))].filter(option => (showAllOnFocus && !filtering) || option.toLowerCase().includes(value.toLowerCase()));
  const visible = open && !disabled && !readOnly && choices.length > 0;
  useEffect(() => {
    const element = menu.current;
    if (!element) return;
    if (visible && !element.matches(':popover-open')) element.showPopover();
    if (!visible && element.matches(':popover-open')) element.hidePopover();
  }, [visible]);
  useEffect(() => {
    if (active >= 0) menu.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const choose = (option: string) => { onValueChange(option); setOpen(false); setActive(-1); };
  return <span className={`studio-suggestion-field ${showAllOnFocus ? "has-dropdown" : ""}`}>
    <input {...props} ref={inputRef} value={value} disabled={disabled} readOnly={readOnly} autoComplete="off"
      role="combobox" aria-autocomplete="list" aria-expanded={visible} aria-controls={id}
      aria-activedescendant={visible && active >= 0 && active < choices.length ? `${id}-${active}` : undefined}
      onChange={event => { setFiltering(true); onValueChange(event.target.value); setActive(-1); setOpen(true); }}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onFocus={event => { setFiltering(false); setOpen(true); onFocus?.(event); }}
      onClick={event => { setOpen(true); onClick?.(event); }}
      onBlur={event => { setOpen(false); setActive(-1); onBlur?.(event); }}
      onKeyDown={event => {
        if (composing.current || event.nativeEvent.isComposing) return;
        if (['ArrowDown', 'ArrowUp'].includes(event.key) && choices.length) {
          event.preventDefault(); event.stopPropagation(); setOpen(true);
          setActive(current => event.key === 'ArrowDown' ? Math.min(current + 1, choices.length - 1) : current <= 0 ? choices.length - 1 : current - 1);
        } else if (visible && event.key === 'Enter' && active >= 0 && choices[active]) {
          event.preventDefault(); event.stopPropagation(); choose(choices[active]);
        } else if (visible && event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); setOpen(false); setActive(-1);
        } else { if (event.key === 'Tab') setOpen(false); onKeyDown?.(event); }
      }} />
    {showAllOnFocus && <button type="button" className="model-dropdown-toggle" aria-label={t("展开模型建议")} disabled={disabled || readOnly}
      onMouseDown={event => event.preventDefault()} onClick={event => {
        event.currentTarget.parentElement?.querySelector('input')?.focus(); setFiltering(false); setOpen(true);
      }}><ChevronDown size={14} aria-hidden="true" /></button>}
    <div ref={menu} id={id} className="studio-suggestions" role="listbox" popover="auto"
      aria-label={t("模型建议")} onToggle={event => { if (event.newState === 'closed' && !menu.current?.matches(':popover-open')) { setOpen(false); setActive(-1); } }}
      onPointerDown={event => event.preventDefault()}>
      {choices.map((option, index) => <button type="button" role="option" id={`${id}-${index}`} key={option}
        tabIndex={-1} aria-selected={value === option} data-active={active === index} data-index={index}
        onClick={() => choose(option)}>{option}</button>)}
    </div>
  </span>;
}
