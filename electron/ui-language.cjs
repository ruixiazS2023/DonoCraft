const { createInstance } = require('i18next');
const english = require('../shared/ui-english.json');
const { translateUiText } = require('../shared/ui-language.cjs');
function createNativeUiLanguage() {
  const instance = createInstance();
  instance.init({ lng: 'zh-CN', fallbackLng: false, initAsync: false, keySeparator: false, nsSeparator: false,
    resources: { en: { translation: english } }, interpolation: { escapeValue: false } });
  const text = value => translateUiText(instance, value);
  return {
    setLanguage(value) {
      if (value !== 'zh-CN' && value !== 'en') throw new Error('Unsupported interface language');
      void instance.changeLanguage(value);
    },
    text,
    dialogOptions(options) {
      return { ...options,
        ...Object.fromEntries(['title', 'buttonLabel', 'message', 'detail'].filter(key => typeof options[key] === 'string').map(key => [key, text(options[key])])),
        ...(options.buttons ? { buttons: options.buttons.map(text) } : {}),
        ...(options.filters ? { filters: options.filters.map(filter => ({ ...filter, name: text(filter.name) })) } : {}),
      };
    },
  };
}
module.exports = { createNativeUiLanguage };
