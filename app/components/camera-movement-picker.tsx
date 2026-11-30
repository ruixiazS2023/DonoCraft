"use client";

import { useId, useState } from 'react';
import { useUiTranslation } from './ui-language-provider';

import { cameraMovements as movements } from '../../shared/camera-movements.cjs';

export function CameraMovementPicker({ prompt, onChange, compact = false }: { prompt: string; onChange: (prompt: string) => void; compact?: boolean }) {
  const { t, language } = useUiTranslation();
  const menuId = useId();
  const [selected, setSelected] = useState(0);
  const movement = movements[selected];
  const phrase = language.startsWith('en') ? movement.english : movement.prompt;
  const next = `${prompt.trimEnd()}${prompt.trim() ? '\n' : ''}${phrase}`;
  const content = <>
    <div className="camera-movement-options" role="group" aria-label={t("选择运镜")}>
      {movements.map((item, index) => <button type="button" key={item.id} aria-pressed={selected === index} onClick={() => setSelected(index)}>
        <svg viewBox="0 0 80 60" aria-hidden="true"><path d={item.path} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <span>{language.startsWith('en') ? item.en : item.name}</span>
      </button>)}
    </div>
    <p>{phrase}</p>
    <button type="button" disabled={next.length > 4000 || prompt.includes(phrase)} onClick={() => onChange(next)}>{t("插入运镜描述")}</button>
    <small>{next.length > 4000 ? t("提示词已达长度限制，请缩短后插入") : t("仅添加可编辑描述，实际效果取决于模型")}</small>
  </>;
  return compact ? <div className="camera-movement-picker is-compact"><button type="button" className="camera-movement-trigger" popoverTarget={menuId}>{t("运镜辅助")}</button><div id={menuId} className="camera-movement-menu" popover="auto" role="group" aria-label={t("运镜辅助")}><header><strong>{t("运镜辅助")}</strong><button type="button" popoverTarget={menuId} popoverTargetAction="hide" aria-label={t("关闭运镜辅助")}>×</button></header>{content}</div></div>
    : <details className="camera-movement-picker"><summary>{t("运镜辅助")}</summary>{content}</details>;
}
