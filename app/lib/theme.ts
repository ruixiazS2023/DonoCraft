export type Theme = 'dark' | 'light';
export const themeStorageKey = 'donocraft:theme';

// Run in the document head, before the first paint, including in the static desktop export.
export const themeInitializationScript = `(function(){try{var t=localStorage.getItem("${themeStorageKey}");document.documentElement.dataset.theme=t==="light"?"light":"dark"}catch(e){}})()`;
