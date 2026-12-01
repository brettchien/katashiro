// /loop (ADR docs/adr/loop.md; loop-core.js, loop-ui.js, the service worker's fireLoop): a typed
// /loop is Katashiro's own (nothing reaches the gateway for it), its first send goes out on the
// real alarm, the bar and the tab's 🔁 show it; a fire while a turn runs is skipped, never queued;
// --max ends it with a line in the conversation; one loop per conversation (a card to replace);
// /loop stop and archiving remove it and its alarm. Later fires are driven by calling the worker's
// own fireLoop (the alarm's handler) instead of waiting a minute.
import * as h from "../helpers.mjs";
import { FakeGateway } from "../fake-gateway.mjs";

const loopState = (ctx, convId) => ctx.control.evaluate(async (id) => {
  const k = `loop:${id}`;
  const v = (await chrome.storage.local.get(k))[k] || null;
  const alarm = await chrome.alarms.get(`katashiro-loop:${id}`);
  return { loop: v, alarm: !!alarm };
}, convId);
const bar = (panel) => panel.evaluate(() => {
  const b = document.getElementById("loop-bar");
  return b.hidden ? null : b.querySelector(".loop-bar-text").textContent;
});
const tabLoop = (panel, title) => panel.evaluate((t) => {
  const tab = [...document.querySelectorAll(".conv-tab")].find((x) => x.querySelector(".conv-tab-title").textContent === t);
  const m = tab && tab.querySelector(".conv-tab-loop");
  return !!m && !m.hidden;
}, title);
const lastSystem = (panel) => panel.evaluate(() => {
  const l = [...document.querySelectorAll(".conv-messages")].find((e) => !e.hidden);
  const s = [...l.querySelectorAll(".system-text")];
  return s.length ? s[s.length - 1].textContent : "";
});
const hint = (panel) => panel.evaluate(() => { const e = document.getElementById("composer-hint"); return e.hidden ? null : e.textContent; });
const typeCommand = (panel, text) => panel.evaluate((t) => {
  const i = document.getElementById("message-input");
  i.value = t;
  i.dispatchEvent(new Event("input"));
  i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}, text);
async function fire(ctx, convId) {
  const worker = await ctx.swTarget.worker();
  await worker.evaluate((id) => fireLoop(`katashiro-loop:${id}`), convId);
}
const pickCard = (panel, label) => panel.evaluate((l) => {
  const c = [...document.querySelectorAll(".conv-messages:not([hidden]) .command-card.pending")].pop();
  const b = c && [...c.querySelectorAll(".ask-card-option")].find((x) => x.textContent === l);
  if (b) b.click();
  return !!b;
}, label);

export default [
  {
    name: "/loop sends on the alarm, skips a busy turn, ends at --max",
    async run(ctx, t) {
      const { gw, panel } = ctx;
      const sid = await h.namedConversation(ctx, panel, "Loop", { fresh: false });
      const convId = await h.convIdByTitle(ctx, "Loop");
      const before = gw.prompts.length;

      await typeCommand(panel, "/loop 1m --max 2 ping the build");
      // The first send is due at once: the real alarm (≈1 s) wakes the worker, which asks this panel.
      const p1 = await gw.waitPrompt((p) => p.sessionId === sid, { since: before, ms: 20000 });
      t.check(p1.userText.includes("[loop #1/2] ping the build"), "the first send went out with its [loop #1/2] prefix", p1.userText);
      t.check(gw.commands.length === 0 && !gw.prompts.slice(before).some((p) => p.text.includes("/loop")), "the /loop command itself never reached the gateway");
      await h.idle(panel);
      await h.until(panel, () => !document.getElementById("loop-bar").hidden, "the loop bar");
      const b = await bar(panel);
      t.check(/every 1 min · next \d\d:\d\d · 1\/2 sent/.test(b || ""), "the bar shows interval, next time and the count", b);
      t.check(await tabLoop(panel, "Loop"), "the tab shows 🔁");
      let s = await loopState(ctx, convId);
      t.check(s.loop && s.loop.sent === 1 && s.alarm, "stored with one sent, the next alarm armed", s);

      // A fire while a turn runs: skipped, not queued, not counted.
      gw.hold = true;
      let since = gw.prompts.length;
      await h.send(panel, "a long answer please");
      await gw.waitPrompt((p) => p.sessionId === sid, { since });
      await h.until(panel, () => !document.getElementById("stop-btn").hidden, "⏹ while replying");
      since = gw.prompts.length;
      await fire(ctx, convId);
      gw.hold = false;
      gw.endTurn(sid, "end_turn", "done");
      await h.idle(panel);
      await h.sleep(500);
      t.check(gw.prompts.length === since, "nothing was sent or queued for the busy fire", gw.prompts.slice(since).map((p) => p.userText));
      s = await loopState(ctx, convId);
      t.check(s.loop && s.loop.sent === 1, "the busy fire did not count", s.loop);

      // The second send reaches --max 2: the loop ends and says so.
      since = gw.prompts.length;
      await fire(ctx, convId);
      const p2 = await gw.waitPrompt((p) => p.sessionId === sid, { since });
      t.check(p2.userText.includes("[loop #2/2] ping the build"), "the second send", p2.userText);
      await h.idle(panel);
      await h.until(panel, () => document.getElementById("loop-bar").hidden, "the bar hidden once it ended");
      s = await loopState(ctx, convId);
      t.check(!s.loop && !s.alarm, "removed with no alarm left", s);
      t.check((await lastSystem(panel)).includes("Loop finished — sent 2 times"), "the end is said in the conversation", await lastSystem(panel));
      t.check(!(await tabLoop(panel, "Loop")), "no 🔁 any more");
      const hist = await panel.evaluate(() => currentConv.messages.filter((m) => m.kind === "sent").map((m) => m.text));
      t.check(hist.filter((x) => x.startsWith("[loop #")).length === 2, "both sends are in the history as user messages", hist);
    },
  },
  {
    name: "/loop errors, status, replace on a card, stop, and archive removes it",
    async run(ctx, t) {
      const { gw, panel } = ctx;
      await h.namedConversation(ctx, panel, "Loop2", { fresh: false });
      const convId = await h.convIdByTitle(ctx, "Loop2");
      const before = gw.prompts.length;

      await typeCommand(panel, "/loop 30s too fast");
      t.check((await hint(panel) || "").startsWith("The shortest interval is 1 minute"), "under a minute is refused with a hint", await hint(panel));
      t.check((await panel.evaluate(() => document.getElementById("message-input").value)) === "/loop 30s too fast", "the refused text stays in the composer");
      await typeCommand(panel, "/loop stop");
      t.check(await hint(panel) === "No loop in this conversation", "stop with no loop: a hint", await hint(panel));

      await typeCommand(panel, "/loop 1h --max 5 hourly report");
      await h.until(panel, () => !document.getElementById("loop-bar").hidden, "the loop bar");
      await gw.waitPrompt((p) => p.userText.includes("[loop #1/5] hourly report"), { since: before, ms: 20000 });
      await h.idle(panel);

      await typeCommand(panel, "/loop");
      t.check((await lastSystem(panel)).startsWith("🔁 every 1 h"), "/loop alone shows the status", await lastSystem(panel));

      await typeCommand(panel, "/loop 2h other");
      await h.until(panel, () => !!document.querySelector(".conv-messages:not([hidden]) .command-card.pending"), "the replace card");
      t.check(await pickCard(panel, "Keep"), "Keep on the card");
      let s = await loopState(ctx, convId);
      t.check(s.loop && s.loop.prompt === "hourly report", "Keep leaves the old loop", s.loop);
      await typeCommand(panel, "/loop 2h other");
      await h.until(panel, () => !!document.querySelector(".conv-messages:not([hidden]) .command-card.pending"), "the replace card again");
      t.check(await pickCard(panel, "Replace"), "Replace on the card");
      await h.until(panel, () => (document.querySelector("#loop-bar .loop-bar-text") || {}).textContent?.startsWith("🔁 every 2 h"), "the bar shows the new loop");
      s = await loopState(ctx, convId);
      t.check(s.loop && s.loop.prompt === "other" && s.alarm, "replaced, armed", s.loop);
      await gw.waitPrompt((p) => p.userText.includes("[loop #1] other"), { since: before, ms: 20000 });
      await h.idle(panel);

      await panel.click("#loop-bar .loop-bar-stop");
      await h.until(panel, () => document.getElementById("loop-bar").hidden, "the bar hidden after Stop");
      s = await loopState(ctx, convId);
      t.check(!s.loop && !s.alarm, "Stop removes the loop and its alarm", s);

      await typeCommand(panel, "/loop 1h again");
      await gw.waitPrompt((p) => p.userText.includes("[loop #1] again"), { since: before, ms: 20000 });
      await h.idle(panel);
      await h.pressClose(panel, "Loop2");
      await h.until(panel, () => ![...document.querySelectorAll(".conv-tab-title")].some((e) => e.textContent === "Loop2"), "Loop2 archived");
      s = await loopState(ctx, convId);
      t.check(!s.loop && !s.alarm, "archiving removes the loop and its alarm", s);
    },
  },
  {
    name: "the agent's loop_set asks on a 🔒 card (拒絕 / 允許), loop_status reports it, loop_stop ends it",
    async run(ctx, t) {
      const { gw, panel } = ctx;
      const pendingCard = ".conv-messages:not([hidden]) .confirm-card.pending";
      const sid = await h.namedConversation(ctx, panel, "AgentLoop", { fresh: false });
      const convId = await h.convIdByTitle(ctx, "AgentLoop");
      gw.hold = true;
      let since = gw.prompts.length;
      await h.send(panel, "watch the build for me");
      await gw.waitPrompt((p) => p.sessionId === sid, { since });

      let r = FakeGateway.text(await gw.callTool(sid, "katashiro.loop_set", { every: "10s", prompt: "x" }));
      t.check(r.isError && /shortest interval is 1 minute/.test(r.text), "under a minute refused without a card", r.text);

      // 拒絕 → nothing set.
      let call = gw.callTool(sid, "katashiro.loop_set", { every: "10m", prompt: "check the build", max: 3 });
      await h.until(panel, (sel) => !!document.querySelector(sel), "the confirm card", pendingCard);
      const card = await panel.evaluate((sel) => document.querySelector(sel).innerText, pendingCard);
      t.check(/要在這段對話設定 loop/.test(card) && /every 10 min 送出：「check the build」/.test(card) && /最多 3 次/.test(card), "the card says what, how often, how many", card);
      await panel.evaluate((sel) => document.querySelector(`${sel} .confirm-card-deny`).click(), pendingCard);
      r = FakeGateway.text(await call);
      t.check(/^declined: the user did not set the loop/.test(r.text), "拒絕 → declined", r.text);
      let s = await loopState(ctx, convId);
      t.check(!s.loop && !s.alarm, "nothing stored", s);

      // 允許 → set, first send one interval out (not now: this turn is running).
      call = gw.callTool(sid, "katashiro.loop_set", { every: "10m", prompt: "check the build", max: 3 });
      await h.until(panel, (sel) => !!document.querySelector(sel), "the second confirm card", pendingCard);
      await panel.evaluate((sel) => document.querySelector(`${sel} .confirm-card-allow`).click(), pendingCard);
      r = FakeGateway.text(await call);
      t.check(!r.isError && /^loop set: /.test(r.text), "允許 → set", r.text);
      s = await loopState(ctx, convId);
      t.check(s.loop && s.alarm && s.loop.max === 3 && s.loop.nextAt - Date.now() > 9 * 60 * 1000, "stored, armed, first send ~10 min out", s.loop);
      await h.until(panel, () => !document.getElementById("loop-bar").hidden, "the loop bar");
      t.check(await tabLoop(panel, "AgentLoop"), "the tab shows 🔁");
      r = FakeGateway.text(await gw.callTool(sid, "katashiro.loop_status", {}));
      const st = JSON.parse(r.text).loop;
      t.check(st && st.prompt === "check the build" && st.max === 3 && st.sent === 0 && st.everySeconds === 600, "loop_status reports it", st);

      // A fire now (driven, as the alarm would): busy — this agent's turn is still running.
      since = gw.prompts.length;
      await fire(ctx, convId);
      t.check(gw.prompts.length === since, "a fire during the agent's own turn is skipped");

      r = FakeGateway.text(await gw.callTool(sid, "katashiro.loop_stop", {}));
      t.check(r.text === "loop stopped", "loop_stop", r.text);
      s = await loopState(ctx, convId);
      t.check(!s.loop && !s.alarm, "removed with its alarm", s);
      r = FakeGateway.text(await gw.callTool(sid, "katashiro.loop_stop", {}));
      t.check(r.text === "there was no loop in this conversation", "a second stop says there is none", r.text);
      gw.endTurn(sid);
      await h.idle(panel);
      gw.hold = false;
      await h.until(panel, () => document.getElementById("loop-bar").hidden, "the bar hidden");
    },
  },
];
