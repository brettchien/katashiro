// loop-core.test.js — /loop (ADR docs/adr/loop.md): parsing the command, the keys and alarm names,
// what a fire's outcome does to a loop (counts, the failure streak, --max / --until, no catch-up after
// sleep), whether the panel may send, and the texts.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../src/core/loop-core.js");

const MIN = 60 * 1000;
const NOW = new Date(2026, 11, 1, 20, 0, 0, 0).getTime();   // local 20:00

test("parseArgs: status and stop", () => {
  assert.deepEqual(L.parseArgs("", NOW), { action: "status" });
  assert.deepEqual(L.parseArgs("  ", NOW), { action: "status" });
  assert.deepEqual(L.parseArgs("list", NOW), { action: "status" });
  assert.deepEqual(L.parseArgs("STOP", NOW), { action: "stop" });
});

test("parseArgs: interval + prompt, line breaks in the prompt kept", () => {
  assert.deepEqual(L.parseArgs("5m check the build", NOW), { action: "start", everyMs: 5 * MIN, max: 0, until: null, prompt: "check the build" });
  assert.deepEqual(L.parseArgs("2h  line one\nline two ", NOW).prompt, "line one\nline two");
  assert.equal(L.parseArgs("1d x", NOW).everyMs, 24 * 60 * MIN);
  assert.equal(L.parseArgs("90s x", NOW).everyMs, 90 * 1000);
  assert.equal(L.parseArgs("10M x", NOW).everyMs, 10 * MIN);
});

test("parseArgs: --max and --until in any order, right after the interval", () => {
  const a = L.parseArgs("5m --max 10 --until 22:30 ping", NOW);
  assert.equal(a.max, 10);
  assert.equal(a.until, new Date(2026, 11, 1, 22, 30, 0, 0).getTime());
  assert.equal(a.prompt, "ping");
  const b = L.parseArgs("5m --until 22:30 --max 3 ping", NOW);
  assert.equal(b.max, 3);
  assert.equal(b.until, a.until);
  // After the prompt starts, -- is just text.
  assert.equal(L.parseArgs("5m say --max 3", NOW).prompt, "say --max 3");
});

test("parseArgs: --until already passed today means tomorrow", () => {
  const a = L.parseArgs("5m --until 08:00 x", NOW);
  assert.equal(a.until, new Date(2026, 11, 2, 8, 0, 0, 0).getTime());
  assert.equal(L.parseArgs("5m --until 20:00 x", NOW).until, new Date(2026, 11, 2, 20, 0, 0, 0).getTime());
});

test("parseArgs: errors", () => {
  const err = (s) => L.parseArgs(s, NOW).error;
  assert.equal(err("check the build"), L.TEXT.needInterval);           // agent-paced mode is not in P1
  assert.equal(err("5 x"), L.TEXT.needInterval);
  assert.equal(err("30s x"), L.TEXT.tooShort);
  assert.equal(err("59s x"), L.TEXT.tooShort);
  assert.equal(err("25h x"), L.TEXT.tooLong);
  assert.equal(err("2d x"), L.TEXT.tooLong);
  assert.equal(err("5m"), L.TEXT.noPrompt);
  assert.equal(err("5m --max 3"), L.TEXT.noPrompt);
  assert.equal(err("5m --max 0 x"), L.TEXT.badMax);
  assert.equal(err("5m --max 1001 x"), L.TEXT.badMax);
  assert.equal(err("5m --max two x"), L.TEXT.badMax);
  assert.equal(err("5m --until 25:00 x"), L.TEXT.badUntil);
  assert.equal(err("5m --until 6pm x"), L.TEXT.badUntil);
  assert.equal(err(`5m ${"x".repeat(L.MAX_PROMPT + 1)}`), L.TEXT.promptTooLong);
  assert.equal(L.parseArgs("1m x", NOW).action, "start");                // exactly the minimum
  assert.equal(L.parseArgs("24h x", NOW).action, "start");               // exactly the maximum
});

test("keys, alarm names and lock names round-trip; foreign names are refused", () => {
  assert.equal(L.loopKey("c1"), "loop:c1");
  assert.equal(L.convIdOfKey("loop:c1"), "c1");
  assert.equal(L.convIdOfKey("loop:"), null);
  assert.equal(L.convIdOfKey("conv:c1"), null);
  assert.ok(L.isLoopKey("loop:c1") && !L.isLoopKey("conv:index"));
  assert.equal(L.convIdOfAlarm(L.alarmName("c1")), "c1");
  assert.equal(L.convIdOfAlarm("other-alarm"), null);
  assert.equal(L.convIdOfAlarm(L.ALARM_PREFIX), null);
  assert.equal(L.lockName("c1"), "katashiro-loop:c1");
});

const start = (extra = {}) => L.createLoop({ convId: "c1", everyMs: 5 * MIN, prompt: "ping", ...extra }, NOW);

test("createLoop: due at once, nothing sent yet; normalizeLoop accepts it and refuses junk", () => {
  const loop = start();
  assert.equal(loop.nextAt, NOW);
  assert.equal(loop.sent, 0);
  assert.equal(loop.fails, 0);
  assert.equal(L.normalizeLoop(loop), loop);
  assert.equal(L.normalizeLoop(null), null);
  assert.equal(L.normalizeLoop({ ...loop, v: 2 }), null);
  assert.equal(L.normalizeLoop({ ...loop, everyMs: 1000 }), null);
  assert.equal(L.normalizeLoop({ ...loop, prompt: "" }), null);
  assert.equal(L.normalizeLoop({ ...loop, nextAt: "soon" }), null);
});

test("afterFire: sent counts and schedules one interval after the due time", () => {
  const r = L.afterFire(start(), "sent", NOW + 200);
  assert.equal(r.ended, null);
  assert.equal(r.loop.sent, 1);
  assert.equal(r.loop.nextAt, NOW + 5 * MIN);
});

test("afterFire: busy and absent skip without counting", () => {
  for (const o of ["busy", "absent"]) {
    const r = L.afterFire({ ...start(), sent: 2, fails: 1 }, o, NOW);
    assert.equal(r.loop.sent, 2);
    assert.equal(r.loop.fails, 1);
    assert.equal(r.loop.nextAt, NOW + 5 * MIN);
  }
});

test("afterFire: missed fires after a sleep are not made up", () => {
  const r = L.afterFire(start(), "sent", NOW + 60 * MIN);
  assert.equal(r.loop.nextAt, NOW + 65 * MIN);
});

test("afterFire: --max ends it on the last send", () => {
  let loop = start({ max: 2 });
  let r = L.afterFire(loop, "sent", NOW);
  assert.equal(r.ended, null);
  r = L.afterFire(r.loop, "sent", NOW + 5 * MIN);
  assert.deepEqual([r.loop, r.ended, r.sent], [null, "max", 2]);
});

test("afterFire: a next fire past --until ends it", () => {
  const r = L.afterFire(start({ until: NOW + 7 * MIN }), "sent", NOW);
  assert.equal(r.ended, null);
  const r2 = L.afterFire(r.loop, "busy", NOW + 5 * MIN);
  assert.deepEqual([r2.loop, r2.ended, r2.sent], [null, "until", 1]);
});

test("afterFire: MAX_FAILS failed sends in a row stop it; a send resets the streak", () => {
  let loop = start();
  for (let i = 1; i < L.MAX_FAILS; i++) {
    const r = L.afterFire(loop, "failed", NOW);
    assert.equal(r.ended, null);
    loop = r.loop;
  }
  assert.equal(L.afterFire(loop, "sent", NOW).loop.fails, 0);
  assert.equal(L.afterFire(loop, "failed", NOW).ended, "failed");
});

test("alarmWhen: never in the past", () => {
  const loop = start();
  assert.equal(L.alarmWhen(loop, NOW - 5000), NOW);
  assert.equal(L.alarmWhen(loop, NOW + 60 * MIN), NOW + 60 * MIN + 1000);
});

test("fireDecision: send only to an idle, connected conversation", () => {
  assert.equal(L.fireDecision({ connected: true }), "sent");
  assert.equal(L.fireDecision({ connected: false }), "failed");
  assert.equal(L.fireDecision({ connected: true, agentMissing: true }), "failed");
  assert.equal(L.fireDecision({ connected: true, replying: true }), "busy");
  assert.equal(L.fireDecision({ connected: true, queued: 1 }), "busy");
  assert.equal(L.fireDecision({ connected: true, commandActive: true }), "busy");
  assert.equal(L.fireDecision({ connected: true, waitingCard: true }), "busy");
  assert.equal(L.fireDecision({ connected: true, archiving: true }), "busy");
  assert.equal(L.fireDecision({ connected: false, replying: true }), "failed");
});

test("texts: the prompt prefix, the status bar, the end lines", () => {
  assert.equal(L.promptText(start(), 3), "[loop #3] ping");
  assert.equal(L.promptText(start({ max: 10 }), 3), "[loop #3/10] ping");
  assert.equal(L.describeEvery(5 * MIN), "every 5 min");
  assert.equal(L.describeEvery(120 * MIN), "every 2 h");
  assert.equal(L.describeEvery(24 * 60 * MIN), "every 1 d");
  assert.equal(L.describeEvery(90 * 1000), "every 90 s");
  const loop = { ...start({ max: 10, until: new Date(2026, 11, 1, 22, 30).getTime() }), sent: 3, nextAt: new Date(2026, 11, 1, 20, 15).getTime() };
  assert.equal(L.statusText(loop), "🔁 every 5 min · next 20:15 · 3/10 sent · until 22:30");
  assert.equal(L.statusText({ ...loop, max: 0, until: null }), "🔁 every 5 min · next 20:15 · 3 sent");
  assert.match(L.endedText("max", 10), /finished — sent 10 times/);
  assert.match(L.endedText("until", 1), /sent 1 time\)/);
  assert.match(L.endedText("failed", 0), /in a row failed/);
  assert.equal(L.endedText("bogus", 0), L.TEXT.stopped);
  assert.match(L.TEXT.started({ everyMs: 5 * MIN, max: 3, until: null }), /every 5 min, 3 times\. The first one goes now/);
});

test("startFromParts: the agent tool's arguments, same limits as /loop", () => {
  const a = L.startFromParts({ every: "10m", prompt: " check CI ", max: 3, until: "22:30" }, NOW);
  assert.deepEqual(a, { action: "start", everyMs: 10 * MIN, max: 3, until: new Date(2026, 11, 1, 22, 30).getTime(), prompt: "check CI" });
  assert.deepEqual(L.startFromParts({ every: "1h", prompt: "x" }, NOW), { action: "start", everyMs: 60 * MIN, max: 0, until: null, prompt: "x" });
  const err = (p) => L.startFromParts(p, NOW).error;
  assert.equal(err({ prompt: "x" }), L.TEXT.badEvery);
  assert.equal(err({ every: "5", prompt: "x" }), L.TEXT.badEvery);
  assert.equal(err({ every: 5, prompt: "x" }), L.TEXT.badEvery);
  assert.equal(err({ every: "30s", prompt: "x" }), L.TEXT.tooShort);
  assert.equal(err({ every: "2d", prompt: "x" }), L.TEXT.tooLong);
  assert.match(err({ every: "5m", prompt: "x", max: 0 }), /`max` takes a whole number/);
  assert.match(err({ every: "5m", prompt: "x", max: 2.5 }), /`max`/);
  assert.match(err({ every: "5m", prompt: "x", until: "25:00" }), /`until` takes a time of day/);
  assert.match(err({ every: "5m", prompt: "  " }), /`prompt` is required/);
  assert.equal(err({ every: "5m", prompt: "x".repeat(L.MAX_PROMPT + 1) }), L.TEXT.promptTooLong);
  assert.equal(err(null), L.TEXT.badEvery);
});

test("createLoop delayFirst: the first send one interval out (an agent's own turn is running)", () => {
  const loop = L.createLoop({ convId: "c1", everyMs: 5 * MIN, prompt: "p" }, NOW, { delayFirst: true });
  assert.equal(loop.nextAt, NOW + 5 * MIN);
  assert.equal(L.createLoop({ convId: "c1", everyMs: 5 * MIN, prompt: "p" }, NOW).nextAt, NOW);
});

test("endsBeforeFirst: a delayFirst loop whose until comes before its first send", () => {
  const until = new Date(2026, 11, 1, 20, 5).getTime();   // local 20:05
  const mk = (everyMs, opts, extra = { until }) => L.createLoop({ convId: "c1", everyMs, prompt: "p", ...extra }, NOW, opts);
  assert.equal(L.endsBeforeFirst(mk(10 * MIN, { delayFirst: true })), true);
  assert.equal(L.endsBeforeFirst(mk(5 * MIN, { delayFirst: true })), false);
  assert.equal(L.endsBeforeFirst(mk(10 * MIN)), false);
  assert.equal(L.endsBeforeFirst(mk(10 * MIN, { delayFirst: true }, {})), false);
});

test("agentView: what loop_status / loop_set report", () => {
  const loop = { ...L.createLoop({ convId: "c1", everyMs: 5 * MIN, prompt: "p", max: 4, until: new Date(2026, 11, 1, 22, 30).getTime() }, NOW), sent: 1, nextAt: new Date(2026, 11, 1, 20, 15).getTime() };
  assert.deepEqual(L.agentView(loop), {
    every: "5 min", everySeconds: 300, prompt: "p", max: 4, sent: 1,
    nextAt: new Date(2026, 11, 1, 20, 15).toISOString(), nextLocal: "20:15",
    until: new Date(2026, 11, 1, 22, 30).toISOString(), untilLocal: "22:30",
  });
  const v = L.agentView({ ...loop, max: 0, until: null });
  assert.equal(v.max, null);
  assert.equal(v.until, null);
  assert.equal(v.untilLocal, null);
});
