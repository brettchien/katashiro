// loop-ui.js — the side panel's /loop (ADR docs/adr/loop.md): the typed command, the send when the
// service worker's alarm fires, the 🔁 on a conversation's tab and the status bar above the input.
// Loaded after cards.js, before sidepanel.js; declarations only (sidepanel-load-order.test.js).
//
// The schedule is LoopCore's and lives in chrome.storage.local (`loop:<convId>`); the service
// worker owns the alarms after the first one. This panel keeps a copy of its open conversations'
// loops (`panelLoops`), refreshed from storage.onChanged, for the tab strip and the bar.

const panelLoops = new Map();             // convId → stored loop, for conversations open in this panel

/** Re-read the loops of this panel's open conversations (on load, and when the open set changes). */
async function refreshLoops() {
  const ids = [...convs.keys()];
  let got = {};
  if (ids.length) {
    try { got = await chrome.storage.local.get(ids.map(LoopCore.loopKey)); } catch (_) { got = {}; }
  }
  panelLoops.clear();
  for (const id of ids) {
    const loop = LoopCore.normalizeLoop(got[LoopCore.loopKey(id)]);
    if (loop) panelLoops.set(id, loop);
  }
  renderLoopUi();
}

/** storage.onChanged: a loop of one of this panel's conversations was set, advanced or removed. */
function onLoopStorageChanged(changes, area) {
  if (area !== "local") return;
  let touched = false;
  for (const [k, ch] of Object.entries(changes)) {
    const id = LoopCore.convIdOfKey(k);
    if (!id || !convs.has(id)) continue;
    const loop = LoopCore.normalizeLoop(ch.newValue);
    if (loop) panelLoops.set(id, loop);
    else panelLoops.delete(id);
    touched = true;
  }
  if (touched) renderLoopUi();
}

function hasLoop(id) { return panelLoops.has(id); }

function renderLoopUi() {
  renderConvTabs();
  renderLoopBar();
}

// The bar above the input for the conversation on screen: "🔁 every 5 min · next 20:15 · 3/10 sent"
// and Stop. The prompt is its tooltip.
function renderLoopBar() {
  if (!loopBar) return;
  const loop = conversationId ? panelLoops.get(conversationId) : null;
  loopBar.replaceChildren();
  loopBar.hidden = !loop;
  if (!loop) return;
  const text = document.createElement("span");
  text.className = "loop-bar-text";
  text.textContent = LoopCore.statusText(loop);
  text.title = loop.prompt;                              // textContent / title: the user's own text
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "loop-bar-stop";
  stop.textContent = "Stop";
  stop.title = "Stop this conversation's loop (/loop stop)";
  const convId = conversationId;
  stop.addEventListener("click", () => {
    stopLoop(convId).then(() => appendSystemMessage(LoopCore.TEXT.stopped, convs.get(convId)));
  });
  loopBar.append(text, stop);
}

// Write a loop and arm its first alarm (due now). Under the loop's lock, like the worker's fire.
async function startLoop(convId, loop) {
  await navigator.locks.request(LoopCore.lockName(convId), async () => {
    await chrome.storage.local.set({ [LoopCore.loopKey(convId)]: loop });
    await chrome.alarms.create(LoopCore.alarmName(convId), { when: LoopCore.alarmWhen(loop, Date.now()) });
  });
}

// Remove a loop and its alarm. Idempotent: archiving a conversation with no loop does nothing.
async function stopLoop(convId) {
  try {
    await navigator.locks.request(LoopCore.lockName(convId), async () => {
      await chrome.alarms.clear(LoopCore.alarmName(convId));
      await chrome.storage.local.remove(LoopCore.loopKey(convId));
    });
  } catch (e) {
    console.warn("katashiro: stopping a loop failed:", e);
  }
  panelLoops.delete(convId);
  renderLoopUi();
}

/**
 * Typed `/loop …` for the conversation on screen (CommandCore.parseCommand → { id: "loop", arg }).
 * → true if it ran (the composer is cleared), false if refused with a hint.
 */
function runLoopCommand(arg) {
  const conv = currentConv;
  if (!conv) { showComposerHint(LoopCore.TEXT.noLoop); return false; }
  const a = LoopCore.parseArgs(arg, Date.now());
  if (a.action === "error") { showComposerHint(`${a.error}. ${LoopCore.TEXT.usage}`); return false; }
  if (a.action === "status") {
    const loop = panelLoops.get(conv.id);
    appendSystemMessage(loop ? `${LoopCore.statusText(loop)} — ${RoomCore.excerpt(loop.prompt, 120)}` : `${LoopCore.TEXT.noLoop}. ${LoopCore.TEXT.usage}`, conv);
    return true;
  }
  if (a.action === "stop") {
    if (!panelLoops.has(conv.id)) { showComposerHint(LoopCore.TEXT.noLoop); return false; }
    stopLoop(conv.id).then(() => appendSystemMessage(LoopCore.TEXT.stopped, conv));
    return true;
  }
  const loop = LoopCore.createLoop({ convId: conv.id, ...a }, Date.now());
  const begin = (replaced) => startLoop(conv.id, loop).then(
    () => {
      panelLoops.set(conv.id, loop);
      renderLoopUi();
      appendSystemMessage(`${replaced ? `${LoopCore.TEXT.replaced}. ` : ""}${LoopCore.TEXT.started(loop)}`, conv);
    },
    (e) => appendSystemMessage(`Loop not started: ${errText(e)}`, conv),
  );
  const old = panelLoops.get(conv.id);
  if (!old) { begin(false); return true; }
  // §3 Q2: one loop per conversation — a new one replaces the old, after a yes.
  commandCard({
    conv,
    title: "Replace loop",
    question: "This conversation already has a loop. Replace it?",
    detail: `Now: ${LoopCore.statusText(old)} — ${RoomCore.excerpt(old.prompt, 80)}`,
    options: [{ label: "Replace" }, { label: "Keep" }],
    onPick: async (i) => {
      if (i !== 0) return "Kept the current loop";
      await begin(true);
      return "Replaced";
    },
  });
  return true;
}

/**
 * The service worker's fire for conversation `msg.convId`: answered only by the panel that holds
 * it (→ { outcome }), so another panel's answer never wins. Sends `msg.text` ("[loop #n] …") as
 * a user message when the conversation is idle and its agent connected (LoopCore.fireDecision); a
 * turn in flight, a queued message, a ⚡ command, a card waiting for the user or an archive under
 * way skips this one — it is never queued behind them.
 * → the outcome, or null when this panel does not hold the conversation.
 */
function handleLoopFire(msg) {
  const conv = convs.get(msg.convId);
  if (!conv || typeof msg.text !== "string" || !msg.text) return null;
  const c = convAgentMissing(conv.id) ? null : connOfConv(conv.id);
  const st = c && c.enabled ? c.stateFor(conv.id) : null;
  const outcome = LoopCore.fireDecision({
    connected: !!(st && c.ws && c.ws.readyState === WebSocket.OPEN && c.initialized),
    agentMissing: convAgentMissing(conv.id),
    replying: !!(st && st.turnActive),
    queued: st ? st.promptQueue.length : 0,
    commandActive: !!(st && st.commandActive),
    waitingCard: hasWaitingCard(conv.id),   // an ask_user ends its turn, then waits for the answer
    archiving: !!conv.archiving,            // archiveConversation got past its block check
  });
  if (outcome !== "sent") return outcome;
  const sentAt = uniqueMsgMs(Date.now());
  const msgId = inConv(conv, () => appendMessage({ senderId: myUserId, senderName: myUserName, text: msg.text, timestamp: sentAt }));
  const framed = RoomCore.framePrompt({ timestamp: sentAt, senderName: "user", replyTo: null }, msg.text);
  // §7 I8, as postUserText: a resend flag left by a failed resend is not this send's (idle, empty queue).
  st.resendPending = false;
  c.enqueue(framed, [], st, msgId);
  return "sent";
}

/** The worker's note that a loop ended by itself (--max, --until, failures): said in its conversation. */
function handleLoopEnded(msg) {
  const conv = convs.get(msg.convId);
  if (!conv) return;
  panelLoops.delete(conv.id);
  renderLoopUi();
  if (typeof msg.text === "string" && msg.text) appendSystemMessage(msg.text, conv);
}

// --- the agent's tools (katashiro.loop_set / loop_status / loop_stop, ADR loop §2.7) ------------
// Bound to the calling conversation by Conn.mcpDeps (`st`). loop_set asks on a 🔒 card in the
// agent's turn every time, like canvas_delete / canvas_move; its first send is one interval out
// (the agent's own turn is still running). status and stop need no card: stopping is always safe.

/** loop_status: the calling conversation's loop for the agent, or null. */
function agentLoopStatus(convId) {
  const loop = panelLoops.get(convId);
  return loop ? LoopCore.agentView(loop) : null;
}

/**
 * loop_set: → { loop, replaced } | { declined: "no" | "skipped" | "ended" } | { error }.
 * The card's lines are agent text shown as plain text (confirmOutcome renders textContent).
 */
async function agentSetLoop(args, conn, st) {
  const conv = convs.get(st.convId);
  if (!conv) return { error: "this conversation is not open in the side panel" };
  if (conv.archiving) return { error: "this conversation is being archived" };
  const now = Date.now();
  const a = LoopCore.startFromParts(args, now);
  if (a.action === "error") return { error: a.error };
  const loop = LoopCore.createLoop({ convId: conv.id, ...a }, now, { delayFirst: true });
  if (LoopCore.endsBeforeFirst(loop)) return { error: LoopCore.TEXT.untilBeforeFirst };
  const old = panelLoops.get(conv.id);
  const answer = await confirmOutcome({
    title: `${conn.name} 要在這段對話設定 loop`,
    lines: [
      `${LoopCore.describeEvery(loop.everyMs)} 送出：「${RoomCore.excerpt(loop.prompt, 150)}」`,
      [
        `第一次 ${LoopCore.clock(loop.nextAt)}`,
        loop.max ? `最多 ${loop.max} 次` : "",
        loop.until != null ? `${LoopCore.clock(loop.until)} 後不再送` : "",
      ].filter(Boolean).join("，"),
      ...(old ? [`會取代目前的 loop（${LoopCore.statusText(old)}）。`] : []),
      "每次送出都是這段對話裡的一則你的訊息，會讓 agent 開始新的回合；可隨時按狀態列的 Stop 或打 /loop stop 停止。",
    ],
  }, { conn, st, notAskedNote: `${conn.name} 的回合已結束，設定 loop 的要求未執行（沒有詢問你）。` });
  const ok = answer === true || !!(answer && typeof answer === "object" && answer.ok === true);
  if (!ok) return { declined: (answer && typeof answer === "object" && answer.state) || "no" };
  if (!convs.has(conv.id)) return { error: "this conversation was closed while asking" };
  if (conv.archiving) return { error: "this conversation is being archived" };
  // Due one interval after the yes, not after the call (the card may have waited).
  const at = Date.now();
  const fresh = { ...loop, createdAt: at, nextAt: at + loop.everyMs };
  if (LoopCore.endsBeforeFirst(fresh)) return { error: LoopCore.TEXT.untilBeforeFirst };
  await startLoop(conv.id, fresh);
  panelLoops.set(conv.id, fresh);
  renderLoopUi();
  appendSystemMessage(`🔁 ${conn.name} set a loop — ${LoopCore.statusText(fresh)}. /loop stop ends it.`, conv);
  return { loop: LoopCore.agentView(fresh), replaced: !!old };
}

/** loop_stop: → { stopped } (false when there was none). */
async function agentStopLoop(convId, conn) {
  if (!panelLoops.has(convId)) {
    // The panel's copy can lag storage by a tick: check the store before saying there is none.
    let stored = null;
    try { stored = LoopCore.normalizeLoop((await chrome.storage.local.get(LoopCore.loopKey(convId)))[LoopCore.loopKey(convId)]); } catch (_) { stored = null; }
    if (!stored) return { stopped: false };
  }
  await stopLoop(convId);
  appendSystemMessage(`🔁 ${conn.name} stopped the loop`, convs.get(convId));
  return { stopped: true };
}
