/**
 * Attandance Pro - Sync Manager (v10.2)
 * ONE heartbeat for every background job (session refresh, offline queue, chat, dashboard).
 *  - never runs two jobs at the same time (no overlapping Apps Script requests)
 *  - runs jobs by priority: punches/security first, chat last
 *  - sleeps while the page is hidden, wakes (throttled) when it becomes visible / online again
 *  - exponential back-off per job after failures, resets on success
 */
export function createSyncManager({ heartbeatMs = 2000, minKickGapMs = 3000 } = {}) {
  const tasks = new Map();
  let timer = null;
  let busy = false;
  let lastKick = 0;

  function add(name, opts) {
    tasks.set(name, {
      name,
      everyMs: opts.everyMs || 40000,
      run: opts.run,
      when: opts.when || (() => true),
      priority: opts.priority ?? 5,
      backoffMax: opts.backoffMax ?? 4,
      fails: 0,
      nextDue: opts.runOnStart ? 0 : Date.now() + (opts.everyMs || 40000)
    });
  }

  function remove(name) { tasks.delete(name); }

  async function tick() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const now = Date.now();
      const due = [...tasks.values()].filter((t) => t.nextDue <= now).sort((a, b) => a.priority - b.priority);
      for (const t of due) {
        if (document.hidden) break;
        let allowed = false;
        try { allowed = !!t.when(); } catch (_) { allowed = false; }
        if (!allowed) { t.nextDue = Date.now() + Math.min(t.everyMs, 10000); continue; }
        try {
          await t.run();
          t.fails = 0;
          t.nextDue = Date.now() + t.everyMs;
        } catch (_) {
          t.fails = Math.min(t.fails + 1, 6);
          t.nextDue = Date.now() + t.everyMs * Math.min(t.backoffMax, Math.pow(2, t.fails));
        }
      }
    } finally {
      busy = false;
    }
  }

  /** Ask for an early run (all jobs, or just one). Throttled so focus/visibility storms cost nothing. */
  function kick(name) {
    const now = Date.now();
    if (now - lastKick < minKickGapMs) return;
    lastKick = now;
    tasks.forEach((t) => { if (!name || t.name === name) { t.nextDue = 0; t.fails = 0; } });
    tick();
  }

  function start() {
    if (timer) return;
    timer = setInterval(tick, heartbeatMs);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) kick(); });
    window.addEventListener("online", () => kick());
  }

  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  return { add, remove, kick, start, stop };
}
