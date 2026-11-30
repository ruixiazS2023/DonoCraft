"use client";

import { CSSProperties, useRef } from 'react';

export function WorkspaceResizer({ label, axis = 'vertical', value, min, max, reverse = false, style, onChange }: {
  label: string; axis?: 'vertical' | 'horizontal'; value: number; min: number; max: number; reverse?: boolean;
  style?: CSSProperties; onChange: (value: number) => void;
}) {
  const drag = useRef<{ pointer: number; start: number; value: number } | null>(null);
  const sign = reverse ? -1 : 1;
  const update = (next: number) => onChange(Math.round(Math.min(max, Math.max(min, next))));
  return <div className="workspace-resizer" role="separator" tabIndex={0} aria-label={label} title={label}
    aria-orientation={axis} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value)} style={style}
    onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); drag.current = { pointer: event.pointerId, start: axis === 'vertical' ? event.clientX : event.clientY, value }; }}
    onPointerMove={(event) => { if (drag.current?.pointer !== event.pointerId) return; update(drag.current.value + ((axis === 'vertical' ? event.clientX : event.clientY) - drag.current.start) * sign); }}
    onPointerUp={(event) => { if (drag.current?.pointer === event.pointerId) { drag.current = null; event.currentTarget.releasePointerCapture(event.pointerId); } }}
    onLostPointerCapture={() => { drag.current = null; }}
    onKeyDown={(event) => {
      const direction: Record<string, number> = axis === 'vertical' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
      const delta = direction[event.key];
      if (delta !== undefined) { event.preventDefault(); update(value + delta * sign * (event.shiftKey ? 32 : 8)); }
      else if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); update(event.key === 'Home' ? min : max); }
    }} />;
}
