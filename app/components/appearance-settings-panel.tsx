"use client";

import { useUiTranslation, useUiLanguage } from "./ui-language-provider";
import { Moon, Sun } from 'lucide-react';
import { useSettingsState } from './workspace-provider';

const themes = [
  { id: 'light', label: '明亮', description: '暖白底色，清晰舒适', icon: Sun },
  { id: 'dark', label: '暗色', description: '深色底色，专注创作', icon: Moon },
] as const;

export function AppearanceSettingsPanel() {
  const { t } = useUiTranslation();
  const ws = useSettingsState();
  const { language, setLanguage, storageError } = useUiLanguage();
  return <div className="appearance-settings-panel">
    <h3>{t("外观")}</h3>
    <p id="appearance-description">{t("选择适合你的界面配色。切换即时生效，并自动保存到本机。")}</p>
    <label className="interface-language">{t('界面语言')}
      <select aria-label={t('界面语言')} value={language} onChange={event => setLanguage(event.target.value === 'en' ? 'en' : 'zh-CN')}>
        <option value="zh-CN" lang="zh-CN">简体中文</option>
        <option value="en" lang="en">English</option>
      </select>
    </label>
    <p>{t('语言切换立即生效，不会改写项目内容、聊天记录或模型提示词。')}</p>
    {storageError && <p className="appearance-error" role="alert">{t('语言已切换，但无法保存到本机；下次启动会使用上次保存的语言。')}</p>}
    <fieldset aria-describedby="appearance-description">
      <legend>{t("界面主题")}</legend>
      <div className="appearance-options">
        {themes.map(({ id, label, description, icon: Icon }) => <label key={id} className="appearance-option">
          <div className="appearance-preview" data-preview-theme={id} aria-hidden="true">
            <div className="appearance-preview-bar"><i /><span /><span /></div>
            <div className="appearance-preview-body"><div /><div><i /><i /><i /></div><div><i /><i /></div></div>
          </div>
          <span className="appearance-option-label"><Icon size={16} aria-hidden="true" /><strong>{t(label)}</strong>
            <input type="radio" name="interface-theme" value={id} checked={ws.theme === id} onChange={() => ws.saveTheme(id)} />
          </span>
          <small>{t(description)}</small>
        </label>)}
      </div>
    </fieldset>
    {ws.themeSettingsError && <p className="appearance-error" role="alert">{t(ws.themeSettingsError)}</p>}
  </div>;
}
