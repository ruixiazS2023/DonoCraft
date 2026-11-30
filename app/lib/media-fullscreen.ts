// Keep Dono and the media preview in one fullscreen subtree, so both can receive input.
let restorePreview: (() => void) | null = null;

export async function enterMediaFullscreen(preview: HTMLElement) {
  const workspace = preview.closest<HTMLElement>('.agent-workspace');
  if (!workspace) { await preview.requestFullscreen(); return; }
  if (preview.classList.contains('dono-media-fullscreen-preview')) { await document.exitFullscreen(); return; }
  restorePreview?.();
  const previousPopover = preview.getAttribute('popover');
  const previousTabIndex = preview.getAttribute('tabindex');
  const restore = () => {
    document.removeEventListener('fullscreenchange', changed);
    window.removeEventListener('keydown', escape);
    if (preview.matches(':popover-open')) preview.hidePopover();
    if (previousPopover === null) preview.removeAttribute('popover'); else preview.setAttribute('popover', previousPopover);
    preview.classList.remove('dono-media-fullscreen-preview');
    if (previousTabIndex === null) preview.removeAttribute('tabindex'); else preview.setAttribute('tabindex', previousTabIndex);
    if (restorePreview === restore) restorePreview = null;
  };
  const changed = () => { if (document.fullscreenElement !== workspace) restore(); };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement !== workspace ||
      document.querySelector('dialog[open], :popover-open:not(.dono-media-fullscreen-preview):not(#dono-conversation)') ||
      [...document.querySelectorAll<HTMLElement>('[role="menu"]')].some(menu => menu.getClientRects().length)) return;
    // Exit the shared fullscreen root explicitly while preserving nested menu/editor Escape.
    event.preventDefault();
    void document.exitFullscreen().catch(() => {});
  };
  restorePreview = restore;
  try {
    if (document.fullscreenElement && document.fullscreenElement !== workspace) await document.exitFullscreen();
    if (document.fullscreenElement !== workspace) await workspace.requestFullscreen();
    preview.setAttribute('popover', 'manual');
    preview.classList.add('dono-media-fullscreen-preview');
    if (previousTabIndex === null) preview.tabIndex = -1;
    preview.showPopover();
    preview.focus();
    document.addEventListener('fullscreenchange', changed);
    window.addEventListener('keydown', escape);
  } catch (error) {
    restore();
    if (document.fullscreenElement === workspace) await document.exitFullscreen().catch(() => {});
    throw error;
  }
}
