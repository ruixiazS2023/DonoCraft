'use client';
import { useCallback, useMemo, useState } from 'react';
import { pageStart } from '../lib/list-snapshots';
import { useUiTranslation } from './ui-language-provider';

export function usePagedItems<T extends { id: string }>(items: T[], scope: string, size = 50) {
  const [cursor, setCursor] = useState<{ scope: string; id: string | null }>({ scope, id: null });
  const start = pageStart(items, cursor.scope === scope ? cursor.id : null, size);
  const show = useCallback((index: number) => setCursor({ scope, id: items[Math.max(0, index)]?.id || null }), [items, scope]);
  const page = useMemo(() => items.slice(start, start + size), [items, start, size]);
  return { page, start, size, total: items.length, show };
}
export function ListPagination({ start, size, total, show }: { start: number; size: number; total: number; show: (index: number) => void }) {
  const { t } = useUiTranslation();
  if (total <= size) return null;
  return <div className="list-pagination" role="group" aria-label={t('列表分页')}>
    <button type="button" disabled={start === 0} onClick={() => show(start - size)}>{t('上一页')}</button>
    <span aria-live="polite">{start + 1}–{Math.min(total, start + size)} / {total}</span>
    <button type="button" disabled={start + size >= total} onClick={() => show(start + size)}>{t('下一页')}</button>
  </div>;
}
