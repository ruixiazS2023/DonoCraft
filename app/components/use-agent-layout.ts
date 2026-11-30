"use client";

import { useEffect, useRef, useState } from 'react';
import { agentLayoutBounds, agentLayoutKey, defaultAgentLayout, parseAgentLayout, type AgentLayout } from '../lib/agent-layout';

const layoutChangeEvent = 'donocraft:agent-layout-changed';

export function useAgentLayoutPreferences() {
  const [preferences, setPreferences] = useState<AgentLayout>(defaultAgentLayout);
  const [error, setError] = useState('');
  useEffect(() => {
    const load = () => {
      try {
        const saved = localStorage.getItem(agentLayoutKey);
        setPreferences(saved ? parseAgentLayout(saved) : defaultAgentLayout);
        setError('');
      } catch { setPreferences(defaultAgentLayout); setError('分栏设置读取失败，已使用默认布局'); }
    };
    const storage = (event: StorageEvent) => { if (event.key === agentLayoutKey || event.key === null) load(); };
    load();
    window.addEventListener(layoutChangeEvent, load);
    window.addEventListener('storage', storage);
    return () => { window.removeEventListener(layoutChangeEvent, load); window.removeEventListener('storage', storage); };
  }, []);
  const save = (next: AgentLayout) => {
    setPreferences(next);
    try {
      const raw = JSON.stringify(next);
      parseAgentLayout(raw);
      localStorage.setItem(agentLayoutKey, raw);
      setError('');
      window.dispatchEvent(new Event(layoutChangeEvent));
    } catch { setError('分栏设置未能保存到本机'); }
  };
  return { preferences, error, save, reset: () => save(defaultAgentLayout) };
}

export function useAgentLayout() {
  const container = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  const { preferences, error, save, reset } = useAgentLayoutPreferences();
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.borderBoxSize[0]?.inlineSize ?? entry.target.getBoundingClientRect().width));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const bounds = agentLayoutBounds(width, preferences);
  return { container, width, preferences, error, ...bounds,
    resizeSidebar: (value: number) => {
      if (Number.isFinite(value)) save({ ...preferences, sidebar: Math.round(Math.min(360, Math.max(0, value))) });
    },
    resizeConversation: (value: number) => {
      if (Number.isFinite(value) && bounds.available > 0) save({ ...preferences,
        conversationRatio: Math.min(bounds.conversationMax, Math.max(bounds.conversationMin, value)) / bounds.available,
      });
    },
    reset,
  };
}
