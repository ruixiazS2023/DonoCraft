const english = require('./ui-english.json');
const uiLanguageStorageKey = 'donocraft:ui-language';
const parseUiLanguage = value => value === 'en' ? 'en' : 'zh-CN';
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patterns = Object.keys(english).filter(key => /\{\{value\d+\}\}/.test(key)).map(key => {
  const names = [];
  const parts = key.split(/(\{\{value\d+\}\})/);
  const expression = parts.map(part => {
    if (/^\{\{value\d+\}\}$/.test(part)) { names.push(part.slice(2, -2)); return '([\\s\\S]*?)'; }
    return escape(part);
  }).join('');
  return { key, names, regex: new RegExp('^' + expression + '$') };
});
function translateUiText(instance, text, values) {
  if (typeof text !== 'string') return '';
  if (instance.language !== 'en' || Object.hasOwn(english, text) || values) return instance.t(text, { ...values, defaultValue: text });
  if (!/[\u4e00-\u9fff]/.test(text)) return text;
  for (const pattern of patterns) {
    const match = pattern.regex.exec(text);
    if (match) return instance.t(pattern.key, { ...Object.fromEntries(pattern.names.map((name, i) => [name, match[i + 1]])), defaultValue: text });
  }
  return text;
}
module.exports = { uiLanguageStorageKey, parseUiLanguage, translateUiText };
