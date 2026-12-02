// Daily activity timer, client half (moved here from public/scripts/activity-tracker.js
// on 2 December 2026 so it can honour the learner's switch). Same thresholds as before:
// counts time only while the tab is visible and the learner moved, typed, scrolled or
// touched in the last 30 seconds; sends at most 120 seconds about once a minute.
//
// It runs only for a signed-in learner whose switch is on (/api/me -> activityTimer),
// and stops for good if the server answers that the timer is off.

export const IDLE_THRESHOLD_MS = 30_000;
export const TICK_MS = 5_000;
export const FLUSH_MS = 60_000;
export const MAX_SECONDS_PER_FLUSH = 120;
const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'scroll', 'wheel', 'touchstart', 'touchmove'];

/** Should the timer run for this /api/me answer? Signed in, and the switch not off. */
export function shouldTrack(me: { user?: { activityTimer?: boolean } | null } | null | undefined): boolean {
  return !!(me && me.user && me.user.activityTimer !== false);
}

export function startActivityTracker(): void {
  let lastInteraction = Date.now();
  let pendingSeconds = 0;
  let stopped = false;
  const timers: number[] = [];

  const onActivity = () => { lastInteraction = Date.now(); };
  const tick = () => {
    if (Date.now() - lastInteraction <= IDLE_THRESHOLD_MS && document.visibilityState === 'visible') pendingSeconds += TICK_MS / 1000;
  };
  const stop = () => {
    stopped = true; pendingSeconds = 0;
    timers.forEach((t) => clearInterval(t));
    ACTIVITY_EVENTS.forEach((evt) => window.removeEventListener(evt, onActivity));
  };
  const flush = (useBeacon: boolean) => {
    if (stopped || pendingSeconds <= 0) return;
    const activeSeconds = Math.min(Math.round(pendingSeconds), MAX_SECONDS_PER_FLUSH);
    pendingSeconds = 0;
    const body = JSON.stringify({ activeSeconds });
    if (useBeacon && navigator.sendBeacon) {
      navigator.sendBeacon('/api/activity/heartbeat', new Blob([body], { type: 'application/json' }));
      return;
    }
    fetch('/api/activity/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'same-origin', keepalive: true })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d && d.timer === 'off') stop(); })
      .catch(() => {});
  };
  const start = () => {
    ACTIVITY_EVENTS.forEach((evt) => window.addEventListener(evt, onActivity, { passive: true }));
    timers.push(window.setInterval(tick, TICK_MS));
    timers.push(window.setInterval(() => flush(false), FLUSH_MS));
    window.addEventListener('pagehide', () => flush(true));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
    // The dashboard switch tells a running timer to stop at once.
    window.addEventListener('su:activity-timer', (e) => { if ((e as CustomEvent).detail === false) stop(); });
  };

  fetch('/api/me', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : { user: null }))
    .then((d) => { if (shouldTrack(d)) start(); })
    .catch(() => {});
}
