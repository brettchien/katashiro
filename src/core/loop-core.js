// loop-core.js — the pure half of /loop (ADR docs/adr/loop.md): a prompt the panel sends to one
// open conversation on a schedule, as if the user typed it.
//
// Who does what: the schedule lives in chrome.storage.local (`loop:<convId>`, one loop per
// conversation), chrome.alarms only wakes the service worker (one one-shot alarm per loop, re-armed
// after every fire), the service worker asks the panels to send, and the panel that holds the
// conversation sends it — or answers why not. Nothing here touches chrome.*: the times, the parsing,
// what a fire's outcome does to the loop, and the texts are decided here and unit-tested.
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
  else root.LoopCore = mod;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const KEY_PREFIX = "loop:";
  const ALARM_PREFIX = "katashiro-loop:";
  const LOCK_PREFIX = "katashiro-loop:";
  // Runtime messages: service worker → panels.
  const FIRE_MSG = "katashiro-loop-fire";
  const ENDED_MSG = "katashiro-loop-ended";

  // §3 Q1: one minute at least (anything denser belongs in a broker goal-cron, not in the browser),
  // one day at most.
  const MIN_EVERY_MS = 60 * 1000;
  const MAX_EVERY_MS = 24 * 60 * 60 * 1000;
  const MAX_COUNT = 1000;
  const MAX_PROMPT = 4000;
  // §2.4: failed sends in a row (the agent not connected) before the loop stops.
  const MAX_FAILS = 3;

  // What the panel answers to a fire. "absent" is what the service worker assumes when no panel
  // answers (the panel is closed, or no panel holds the conversation): skipped silently (§2.4).
  const OUTCOMES = Object.freeze(["sent", "busy", "failed", "absent"]);

  const UNIT_MS = Object.freeze({ s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 });

  // Panel strings (English UI, like the rest of the command feature).
  const TEXT = Object.freeze({
    usage: "Usage: /loop <interval> [--max N] [--until HH:MM] <prompt> — e.g. /loop 5m check the build · /loop stop",
    needInterval: "Give an interval first, e.g. /loop 5m <prompt> (s / m / h / d)",
    tooShort: "The shortest interval is 1 minute",
    tooLong: "The longest interval is 1 day",
    badMax: `--max takes a whole number from 1 to ${MAX_COUNT}`,
    badUntil: "--until takes a time of day, HH:MM (24-hour)",
    noPrompt: "What should the loop send? Put the prompt after the interval",
    promptTooLong: `The prompt is too long (at most ${MAX_PROMPT} characters)`,
    badEvery: "`every` takes an interval like 5m, 90s, 2h or 1d",
    untilBeforeFirst: "`until` comes before the first send (one interval from now), so the loop would never send; give a later `until` or a shorter `every`",
    noLoop: "No loop in this conversation",
    stopped: "🔁 Loop stopped",
    replaced: "🔁 The previous loop was replaced",
    started: (loop) => `🔁 Loop started — ${describeEvery(loop.everyMs)}${loop.max ? `, ${loop.max} times` : ""}${loop.until != null ? `, until ${clock(loop.until)}` : ""}. The first one goes now. /loop stop ends it.`,
    ended: {
      max: (n) => `🔁 Loop finished — sent ${n} time${n === 1 ? "" : "s"}`,
      until: (n) => `🔁 Loop ended — its end time passed (sent ${n} time${n === 1 ? "" : "s"})`,
      failed: () => `🔁 Loop stopped — ${MAX_FAILS} sends in a row failed (the agent was not connected)`,
    },
  });

  const pad2 = (n) => String(n).padStart(2, "0");
  /** HH:MM of `ms` in the panel's local time zone. */
  function clock(ms) {
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  /** "every 30 s" / "every 5 min" / "every 2 h" / "every 1 d" — the largest whole unit. */
  function describeEvery(ms) {
    if (ms % UNIT_MS.d === 0) return `every ${ms / UNIT_MS.d} d`;
    if (ms % UNIT_MS.h === 0) return `every ${ms / UNIT_MS.h} h`;
    if (ms % UNIT_MS.m === 0) return `every ${ms / UNIT_MS.m} min`;
    return `every ${Math.round(ms / 1000)} s`;
  }

  /** "5m" → 300000; anything else → null. */
  function parseInterval(tok) {
    const m = /^(\d{1,6})([smhd])$/i.exec(String(tok || ""));
    return m ? Number(m[1]) * UNIT_MS[m[2].toLowerCase()] : null;
  }

  /**
   * The next moment the local clock reads `hhmm` ("18:00") after `now`: today if it is still ahead,
   * else tomorrow. → ms, or null for a malformed time.
   */
  function untilAt(hhmm, now) {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ""));
    if (!m) return null;
    const d = new Date(now);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  /**
   * The text after "/loop" → what to do:
   *   ""  / "list"  → { action: "status" }
   *   "stop"        → { action: "stop" }
   *   "<interval> [--max N] [--until HH:MM] <prompt>" → { action: "start", everyMs, max, until, prompt }
   *   anything wrong → { action: "error", error }
   * The options come right after the interval, in any order; the prompt is everything after them,
   * line breaks kept. `now` resolves --until.
   */
  function parseArgs(arg, now) {
    const s = String(arg == null ? "" : arg).trim();
    if (!s || s.toLowerCase() === "list") return { action: "status" };
    if (s.toLowerCase() === "stop") return { action: "stop" };
    let rest = s;
    const take = () => {
      const m = /^(\S+)\s*/.exec(rest);
      if (!m) return null;
      rest = rest.slice(m[0].length);
      return m[1];
    };
    const first = take();
    const everyMs = parseInterval(first);
    if (everyMs == null) return { action: "error", error: TEXT.needInterval };
    if (everyMs < MIN_EVERY_MS) return { action: "error", error: TEXT.tooShort };
    if (everyMs > MAX_EVERY_MS) return { action: "error", error: TEXT.tooLong };
    let max = 0;
    let until = null;
    for (;;) {
      const m = /^--(max|until)(?=\s|$)/i.exec(rest);
      if (!m) break;
      take();
      const v = take();
      if (m[1].toLowerCase() === "max") {
        if (!/^\d+$/.test(v || "") || Number(v) < 1 || Number(v) > MAX_COUNT) return { action: "error", error: TEXT.badMax };
        max = Number(v);
      } else {
        until = untilAt(v, now);
        if (until == null) return { action: "error", error: TEXT.badUntil };
      }
    }
    const prompt = rest.trim();
    if (!prompt) return { action: "error", error: TEXT.noPrompt };
    if (prompt.length > MAX_PROMPT) return { action: "error", error: TEXT.promptTooLong };
    return { action: "start", everyMs, max, until, prompt };
  }

  /**
   * The agent tool's arguments (katashiro.loop_set: { every: "5m", prompt, max?, until?: "HH:MM" })
   * → the same { action: "start", … } as a typed /loop, or { action: "error", error }. Same limits.
   */
  function startFromParts(p, now) {
    const o = p && typeof p === "object" ? p : {};
    const everyMs = parseInterval(typeof o.every === "string" ? o.every.trim() : "");
    if (everyMs == null) return { action: "error", error: TEXT.badEvery };
    if (everyMs < MIN_EVERY_MS) return { action: "error", error: TEXT.tooShort };
    if (everyMs > MAX_EVERY_MS) return { action: "error", error: TEXT.tooLong };
    let max = 0;
    if (o.max != null) {
      if (!Number.isInteger(o.max) || o.max < 1 || o.max > MAX_COUNT) return { action: "error", error: TEXT.badMax.replace("--max", "`max`") };
      max = o.max;
    }
    let until = null;
    if (o.until != null) {
      until = untilAt(typeof o.until === "string" ? o.until.trim() : "", now);
      if (until == null) return { action: "error", error: TEXT.badUntil.replace("--until", "`until`") };
    }
    const prompt = typeof o.prompt === "string" ? o.prompt.trim() : "";
    if (!prompt) return { action: "error", error: "`prompt` is required: what each send says" };
    if (prompt.length > MAX_PROMPT) return { action: "error", error: TEXT.promptTooLong };
    return { action: "start", everyMs, max, until, prompt };
  }

  const loopKey = (convId) => `${KEY_PREFIX}${convId}`;
  const isLoopKey = (k) => typeof k === "string" && k.startsWith(KEY_PREFIX) && k.length > KEY_PREFIX.length;
  const convIdOfKey = (k) => (isLoopKey(k) ? k.slice(KEY_PREFIX.length) : null);
  const alarmName = (convId) => `${ALARM_PREFIX}${convId}`;
  const convIdOfAlarm = (name) => (typeof name === "string" && name.startsWith(ALARM_PREFIX) && name.length > ALARM_PREFIX.length ? name.slice(ALARM_PREFIX.length) : null);
  const lockName = (convId) => `${LOCK_PREFIX}${convId}`;

  /**
   * A new loop for `convId` from a start result. The first send is due at once (a typed /loop), or
   * one interval from now with `delayFirst` (an agent's loop_set: its own turn is still running, so
   * a send now would only be skipped as busy).
   */
  function createLoop({ convId, everyMs, max = 0, until = null, prompt }, now, { delayFirst = false } = {}) {
    return { v: 1, convId, prompt, everyMs, max, until, sent: 0, fails: 0, createdAt: now, nextAt: delayFirst ? now + everyMs : now };
  }

  /** Would the loop's end time pass before its first send? (A delayFirst loop then never fires.) */
  function endsBeforeFirst(loop) {
    return loop.until != null && loop.nextAt > loop.until;
  }

  /** What the agent tools report about a loop (times as ISO strings and the panel's local HH:MM). */
  function agentView(loop) {
    return {
      every: describeEvery(loop.everyMs).replace(/^every /, ""),
      everySeconds: Math.round(loop.everyMs / 1000),
      prompt: loop.prompt,
      max: loop.max || null,
      sent: loop.sent,
      nextAt: new Date(loop.nextAt).toISOString(),
      nextLocal: clock(loop.nextAt),
      until: loop.until != null ? new Date(loop.until).toISOString() : null,
      untilLocal: loop.until != null ? clock(loop.until) : null,
    };
  }

  /** A stored loop, checked → the loop, or null (missing, or not one we wrote). */
  function normalizeLoop(raw) {
    if (!raw || typeof raw !== "object" || raw.v !== 1) return null;
    const ok = typeof raw.convId === "string" && raw.convId
      && typeof raw.prompt === "string" && raw.prompt
      && Number.isFinite(raw.everyMs) && raw.everyMs >= MIN_EVERY_MS && raw.everyMs <= MAX_EVERY_MS
      && Number.isInteger(raw.max) && raw.max >= 0
      && (raw.until == null || Number.isFinite(raw.until))
      && Number.isInteger(raw.sent) && raw.sent >= 0
      && Number.isInteger(raw.fails) && raw.fails >= 0
      && Number.isFinite(raw.nextAt);
    return ok ? raw : null;
  }

  /**
   * What a fire's outcome does to the loop. → { loop, ended }: `loop` is the loop to store (its
   * nextAt the next fire), or null with `ended` saying why ("max" | "until" | "failed").
   *   sent   → one more sent, the failure streak reset
   *   failed → the streak grows; MAX_FAILS in a row ends it
   *   busy / absent → nothing counted: the turn in flight, or no open panel, just skips this one
   * The next fire is one interval after the one that was due; fires missed while the computer slept
   * are not made up (alarms fire once on wake), so it is never in the past.
   */
  function afterFire(loop, outcome, now) {
    const next = { ...loop };
    if (outcome === "sent") { next.sent += 1; next.fails = 0; }
    else if (outcome === "failed") next.fails += 1;
    if (next.max && next.sent >= next.max) return { loop: null, ended: "max", sent: next.sent };
    if (next.fails >= MAX_FAILS) return { loop: null, ended: "failed", sent: next.sent };
    let at = loop.nextAt + loop.everyMs;
    if (at <= now) at = now + loop.everyMs;
    if (next.until != null && at > next.until) return { loop: null, ended: "until", sent: next.sent };
    next.nextAt = at;
    return { loop: next, ended: null, sent: next.sent };
  }

  /** When to arm the alarm for a stored loop: its nextAt, but never in the past (a second from now). */
  function alarmWhen(loop, now) {
    return Math.max(loop.nextAt, now + 1000);
  }

  /** The text that goes out for the n-th send: "[loop #3/10] <prompt>" (no /N without --max). */
  function promptText(loop, n) {
    return `[loop #${n}${loop.max ? `/${loop.max}` : ""}] ${loop.prompt}`;
  }

  /** The status bar: "🔁 every 5 min · next 20:15 · 3/10 sent · until 18:00". */
  function statusText(loop) {
    const parts = [`🔁 ${describeEvery(loop.everyMs)}`, `next ${clock(loop.nextAt)}`];
    parts.push(loop.max ? `${loop.sent}/${loop.max} sent` : `${loop.sent} sent`);
    if (loop.until != null) parts.push(`until ${clock(loop.until)}`);
    return parts.join(" · ");
  }

  /** The system line when a loop ends by itself. */
  function endedText(reason, sent) {
    const f = TEXT.ended[reason];
    return f ? f(sent) : TEXT.stopped;
  }

  /**
   * Can the panel send a fire now? From the conversation's state there: → "sent" (go ahead) |
   * "busy" (a turn, a queued message, a ⚡ command, an ask / 🔒 card waiting for the user or an
   * archive under way holds it: skip this one, never queue behind it) | "failed" (its agent is not
   * connected, or is gone).
   */
  function fireDecision({ connected = false, agentMissing = false, replying = false, queued = 0, commandActive = false, waitingCard = false, archiving = false } = {}) {
    if (agentMissing || !connected) return "failed";
    if (replying || queued > 0 || commandActive || waitingCard || archiving) return "busy";
    return "sent";
  }

  return {
    KEY_PREFIX, ALARM_PREFIX, FIRE_MSG, ENDED_MSG, MIN_EVERY_MS, MAX_EVERY_MS, MAX_COUNT, MAX_PROMPT, MAX_FAILS,
    OUTCOMES, TEXT,
    clock, describeEvery, parseInterval, untilAt, parseArgs, startFromParts, agentView,
    loopKey, isLoopKey, convIdOfKey, alarmName, convIdOfAlarm, lockName,
    createLoop, endsBeforeFirst, normalizeLoop, afterFire, alarmWhen, promptText, statusText, endedText, fireDecision,
  };
});
