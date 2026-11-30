import { flushSync } from 'react-dom';

let active: ViewTransition | null = null;
let applyPending: (() => void) | null = null;

// Keyboard dismissal must observe the latest layout, even before snapshot capture.
export function settleWorkspaceTransition() {
  applyPending?.();
  active?.skipTransition();
}

// Finish a superseded update once, then let the newest gesture own the animation.
// This keeps rapid toggles in order without delaying input or remounting content.
export function transitionWorkspace(update: () => void) {
  settleWorkspaceTransition();
  if (!document.startViewTransition || document.hidden || document.fullscreenElement ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return;
  }
  let applied = false;
  const apply = () => {
    if (applied) return;
    applied = true;
    if (applyPending === apply) applyPending = null;
    flushSync(update);
  };
  applyPending = apply;
  const transition = document.startViewTransition(apply);
  active = transition;
  const interrupt = () => transition.skipTransition();
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  window.addEventListener('resize', interrupt, { once: true });
  preference.addEventListener('change', interrupt, { once: true });
  // Skipping an animation rejects ready; the state update still runs.
  void transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    window.removeEventListener('resize', interrupt);
    preference.removeEventListener('change', interrupt);
    if (active === transition) active = null;
    if (applyPending === apply) applyPending = null;
  }).catch(() => {});
}
