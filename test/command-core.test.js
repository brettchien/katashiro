// command-core.test.js — the ⚡ command menu and typed commands: which entries the menu lists and
// in what order, its keys, the composer shortcuts, what counts as a command, when one is refused,
// and the OpenAB gateway's reply formats (pinned by test/fixtures/openab-slash-replies.json: a
// format change on the openab side must fail here, not silently fall back to raw text).
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../src/core/command-core.js");
const F = require("./fixtures/openab-slash-replies.json");

const ids = (items) => items.map((c) => c.id);

test("the menu has exactly Cancel / Reset session / Compact context / Switch model / Switch tab, with c / r / k / m / t", () => {
  assert.deepEqual(C.COMMANDS.map((c) => [c.label, c.key]), [["Cancel", "c"], ["Reset session", "r"], ["Compact context", "k"], ["Switch model", "m"], ["Switch tab", "t"]]);
  assert.equal(new Set(C.COMMANDS.map((c) => c.key)).size, C.COMMANDS.length, "no two entries share a key");
  for (const c of C.COMMANDS) assert.ok(c.desc && !c.desc.includes("\n"), `${c.id} has a one-line description`);
  assert.ok(!C.COMMANDS.some((c) => /help/i.test(c.label)), "no Help entry");
});

test("menuItems: Cancel first while replying, last when idle; a typed prefix filters", () => {
  assert.deepEqual(ids(C.menuItems({ replying: true })), ["cancel", "reset", "compact", "model", "tab"]);
  assert.deepEqual(ids(C.menuItems({ replying: false })), ["reset", "compact", "model", "tab", "cancel"]);
  assert.deepEqual(ids(C.menuItems({ query: "r" })), ["reset"]);
  assert.deepEqual(ids(C.menuItems({ query: "R" })), ["reset"]);
  assert.deepEqual(ids(C.menuItems({ query: "m" })), ["model"]);
  assert.deepEqual(ids(C.menuItems({ query: "models" })), ["model"]);
  assert.deepEqual(ids(C.menuItems({ query: "c", replying: true })), ["cancel", "compact"]);
  assert.deepEqual(ids(C.menuItems({ query: "co" })), ["compact"]);
  assert.deepEqual(ids(C.menuItems({ query: "help" })), []);
  assert.deepEqual(ids(C.menuItems({ query: "" })), ["reset", "compact", "model", "tab", "cancel"]);
  assert.deepEqual(ids(C.menuItems({ query: "t" })), ["tab"]);
  assert.deepEqual(ids(C.menuItems({ query: "tabs" })), ["tab"]);
  assert.deepEqual(ids(C.menuItems({ query: "s" })), ["model"], "'switch' stays Switch model's word");
});

test("menuQuery: only '/' plus letters keeps the typed menu open", () => {
  assert.equal(C.menuQuery("/"), "");
  assert.equal(C.menuQuery("/re"), "re");
  assert.equal(C.menuQuery("/models"), "models");
  assert.equal(C.menuQuery(" /re"), null);
  assert.equal(C.menuQuery("/model set 2"), null);
  assert.equal(C.menuQuery("/etc/hosts"), null);
  assert.equal(C.menuQuery("hello"), null);
  assert.equal(C.menuQuery(""), null);
});

test("menuKey: arrows move, Enter/Tab run, Esc closes; c/r/m run only when opened by ⚡ or shortcut", () => {
  assert.deepEqual(C.menuKey({ key: "ArrowDown" }), { type: "move", delta: 1 });
  assert.deepEqual(C.menuKey({ key: "ArrowUp" }), { type: "move", delta: -1 });
  assert.deepEqual(C.menuKey({ key: "Enter" }), { type: "run" });
  assert.deepEqual(C.menuKey({ key: "Tab" }), { type: "run" });
  assert.deepEqual(C.menuKey({ key: "Escape" }), { type: "close" });
  // opened by typing "/": letters filter (the composer gets them)
  assert.deepEqual(C.menuKey({ key: "r", via: "typed" }), { type: "pass" });
  // opened by ⚡ / Ctrl+/: the letter runs it
  assert.deepEqual(C.menuKey({ key: "c", via: "button" }), { type: "run", id: "cancel" });
  assert.deepEqual(C.menuKey({ key: "R", via: "button" }), { type: "run", id: "reset" });
  assert.deepEqual(C.menuKey({ key: "m", via: "button" }), { type: "run", id: "model" });
  assert.deepEqual(C.menuKey({ key: "k", via: "button" }), { type: "run", id: "compact" });
  assert.deepEqual(C.menuKey({ key: "t", via: "button" }), { type: "run", id: "tab" });
  assert.deepEqual(C.menuKey({ key: "t", via: "typed" }), { type: "pass" });
  // the /tab picker: 1–9 pick by its items' keys; arrows / Enter / Esc as in the menu
  const picks = [{ id: "tab:7", key: "1" }, { id: "tab:3", key: "2" }];
  assert.deepEqual(C.menuKey({ key: "2", via: "pick", items: picks }), { type: "run", id: "tab:3" });
  assert.deepEqual(C.menuKey({ key: "3", via: "pick", items: picks }), { type: "pass" });
  assert.deepEqual(C.menuKey({ key: "ArrowUp", via: "pick", items: picks }), { type: "move", delta: -1 });
  assert.deepEqual(C.menuKey({ key: "2", via: "typed", items: picks }), { type: "pass" }, "typed filter words: digits are text");
  assert.deepEqual(C.menuKey({ key: "x", via: "button" }), { type: "pass" });
  assert.deepEqual(C.menuKey({ key: "r", via: "button", ctrlKey: true }), { type: "pass" });
  // a letter whose entry is filtered out does nothing
  assert.deepEqual(C.menuKey({ key: "r", via: "button", items: C.menuItems({ query: "m" }) }), { type: "pass" });
});

test("moveSelection wraps", () => {
  assert.equal(C.moveSelection(0, 1, 3), 1);
  assert.equal(C.moveSelection(2, 1, 3), 0);
  assert.equal(C.moveSelection(0, -1, 3), 2);
  assert.equal(C.moveSelection(0, 1, 0), 0);
});

test("composerShortcut: Ctrl/⌘+/ opens the menu, Ctrl/⌘+. stops; Esc and plain keys do nothing", () => {
  assert.equal(C.composerShortcut({ key: "/", ctrlKey: true }), "menu");
  assert.equal(C.composerShortcut({ key: "/", metaKey: true }), "menu");
  assert.equal(C.composerShortcut({ key: "?", code: "Slash", ctrlKey: true }), "menu");   // a layout where Slash gives "?"
  assert.equal(C.composerShortcut({ key: ".", ctrlKey: true }), "stop");
  assert.equal(C.composerShortcut({ key: ".", metaKey: true }), "stop");
  assert.equal(C.composerShortcut({ key: "Escape" }), null);
  assert.equal(C.composerShortcut({ key: "Escape", ctrlKey: true }), null);
  assert.equal(C.composerShortcut({ key: "/" }), null);
  assert.equal(C.composerShortcut({ key: ".", ctrlKey: true, altKey: true }), null);
  assert.equal(C.composerShortcut({ key: "r", ctrlKey: true }), null, "no direct shortcut for Reset");
  assert.equal(C.composerShortcut({ key: "m", metaKey: true }), null, "no direct shortcut for Switch model");
});

test("parseCommand: our commands, typed", () => {
  assert.deepEqual(C.parseCommand("/cancel"), { id: "cancel" });
  assert.deepEqual(C.parseCommand("/reset"), { id: "reset" });
  assert.deepEqual(C.parseCommand("/reset  \n"), { id: "reset" });
  assert.deepEqual(C.parseCommand("/RESET"), { id: "reset" });
  assert.deepEqual(C.parseCommand("/models"), { id: "model" });
  assert.deepEqual(C.parseCommand("/model"), { id: "model" });
  assert.deepEqual(C.parseCommand("/model list"), { id: "model" });
  assert.deepEqual(C.parseCommand("/model set"), { id: "model" });
  assert.deepEqual(C.parseCommand("/model set 2"), { id: "model-set", arg: "2" });
  assert.deepEqual(C.parseCommand("/model   set   Opus (1M context)"), { id: "model-set", arg: "Opus (1M context)" });
  assert.deepEqual(C.parseCommand("/compact"), { id: "compact", arg: "" });
  assert.deepEqual(C.parseCommand("/Compact \n"), { id: "compact", arg: "" });
  assert.deepEqual(C.parseCommand("/compact keep the  API\nnotes"), { id: "compact", arg: "keep the API notes" });
});

test("parseCommand: a leading space or no letter after / is a message", () => {
  assert.equal(C.parseCommand(" /tmp is full"), null);
  assert.equal(C.parseCommand(" /reset"), null);
  assert.equal(C.parseCommand("hello /reset"), null);
  assert.equal(C.parseCommand("/"), null);
  assert.equal(C.parseCommand("/ 2"), null);
  assert.equal(C.parseCommand("//comment"), null);
  assert.equal(C.parseCommand("/1"), null);
  assert.equal(C.parseCommand(""), null);
});

test("parseCommand: any other /word is unknown (never sent) — /help, /agents, paths", () => {
  for (const s of ["/help", "/agents", "/clear", "/compactx", "/tmp foo", "/etc/hosts", "/reset now", "/cancel all", "/model foo", "/models 2"]) {
    assert.equal(C.parseCommand(s).id, "unknown", s);
  }
  assert.equal(C.parseCommand("/etc/hosts").name, "/etc/hosts");
});

test("parseCommand: /loop is ours; the rest of the text is its argument, line breaks kept", () => {
  assert.deepEqual(C.parseCommand("/loop"), { id: "loop", arg: "" });
  assert.deepEqual(C.parseCommand("/LOOP stop"), { id: "loop", arg: "stop" });
  assert.deepEqual(C.parseCommand("/loop 5m --max 3 check\n  the build "), { id: "loop", arg: "5m --max 3 check\n  the build" });
  assert.equal(C.parseCommand(" /loop 5m x"), null, "a leading space sends it as text");
  assert.equal(C.parseCommand("/loops").id, "unknown");
});

test("blocker: /loop needs no agent, only an empty composer around it", () => {
  assert.equal(C.blocker("loop", { connected: false, replying: true, running: true }), null);
  assert.equal(C.blocker("loop", { staged: 1 }), C.TEXT.pendingAttachments);
  assert.equal(C.blocker("loop", { quoted: true }), C.TEXT.pendingQuote);
});

test("blocker: when a command is refused, and why", () => {
  assert.equal(C.blocker("unknown"), C.TEXT.noSuchCommand);
  assert.match(C.TEXT.noSuchCommand, /start with a space to send it as text/, "the hint says how to send /xxx as a message (#179 review)");
  assert.equal(C.blocker("cancel", { replying: false }), C.TEXT.nothingToStop);
  assert.equal(C.blocker("cancel", { replying: true, staged: 2, quoted: true }), null, "Cancel sends no prompt: chips do not block it");
  assert.equal(C.blocker("reset", { staged: 1 }), C.TEXT.pendingAttachments);
  assert.equal(C.blocker("model", { quoted: true }), C.TEXT.pendingQuote);
  assert.equal(C.blocker("model-set", { connected: false }), C.TEXT.notConnected);
  assert.equal(C.blocker("reset", { running: true }), C.TEXT.commandRunning);
  assert.equal(C.blocker("model", { replying: true }), C.TEXT.stopBeforeModel);
  assert.equal(C.blocker("model-set", { replying: true }), C.TEXT.stopBeforeModel);
  assert.equal(C.blocker("reset", { replying: true }), null, "reset while replying: the reply is stopped first");
  assert.equal(C.blocker("reset"), null);
  assert.equal(C.blocker("model"), null);
  assert.equal(C.blocker("compact", { replying: true }), C.TEXT.stopBeforeCompact);
  assert.equal(C.blocker("compact", { connected: false }), C.TEXT.notConnected);
  assert.equal(C.blocker("compact", { running: true }), C.TEXT.commandRunning);
  assert.equal(C.blocker("compact", { staged: 1 }), C.TEXT.pendingAttachments);
  assert.equal(C.blocker("compact"), null);
});

test("wire text: the bare command, no header", () => {
  assert.equal(C.RESET_TEXT, "/reset");
  assert.equal(C.MODELS_TEXT, "/models");
  assert.equal(C.modelSetText(2), "/model set 2");
  assert.equal(C.modelSetText(" Opus "), "/model set Opus");
  assert.equal(C.compactText(""), "/compact");
  assert.equal(C.compactText(undefined), "/compact");
  assert.equal(C.compactText(" keep the API notes "), "/compact keep the API notes");
});

// What openab forwards for Claude's compaction (claude-agent-acp 0.102 via openab ToolCallProgress):
// title "compact", _meta.openab.name "compact", kind "think" (acp_server.rs tool_progress_update).
const compactCall = (status, isNew) => ({ sessionUpdate: isNew ? "tool_call" : "tool_call_update", toolCallId: "t1", status, ...(isNew ? { title: "compact", kind: "think", _meta: { openab: { name: "compact" } } } : {}) });

test("compactMessage: the compaction call's last status decides", () => {
  assert.equal(C.compactMessage("Jelly", { tools: [compactCall("in_progress", true), compactCall("completed")], text: "_(no response)_" }), C.TEXT.compacted);
  assert.equal(C.compactMessage("Jelly", { tools: [compactCall("in_progress", true), compactCall("failed")] }), C.TEXT.compactFailed);
  assert.equal(C.compactMessage("Jelly", { tools: [compactCall("in_progress", true)] }), C.TEXT.compactFailed, "started, never finished");
  // the agent's own shape (no gateway in between): title "Compact conversation", _meta tool name
  const raw = [{ toolCallId: "a", title: "Compact conversation", status: "in_progress", _meta: { claudeCode: { toolName: "compact" } } }, { toolCallId: "a", status: "completed" }];
  assert.equal(C.compactMessage("Jelly", { tools: raw }), C.TEXT.compacted);
  // another tool's status does not count
  assert.equal(C.compactMessage("Jelly", { tools: [compactCall("in_progress", true), { toolCallId: "b", title: "Bash", status: "completed" }] }), C.TEXT.compactFailed);
});

test("compactMessage: no compaction call → the agent did not compact; its reply is quoted, shortened", () => {
  assert.equal(C.compactMessage("Mira", {}), C.TEXT.compactNotRun("Mira"));
  assert.equal(C.compactMessage("Mira", { text: "_(no response)_" }), C.TEXT.compactNotRun("Mira"));
  assert.equal(C.compactMessage("Mira", { text: "I can't compact.\nSorry" }), `${C.TEXT.compactNotRun("Mira")}: I can't compact. Sorry`);
  const long = C.compactMessage("Mira", { text: "x".repeat(500) });
  assert.ok(long.endsWith("…") && long.length < 300);
});

// --- the gateway's formats (pinned) ------------------------------------------------------------

test("parseModelList: the gateway's numbered list, current one marked ✅", () => {
  const r = C.parseModelList(F.modelsList);
  assert.deepEqual(r.options.map((o) => [o.n, o.name, o.current]), [
    [1, "Default (recommended)", false],
    [2, "Opus", true],
    [3, "Sonnet", false],
    [4, "Haiku", false],
    [5, "Opus (1M context)", false],
  ]);
  assert.equal(r.current, 1);
  assert.equal(C.parseModelList(F.modelsList.replace(/\n/g, "\r\n")).options.length, 5);
  assert.equal(C.parseModelList(F.modelsList.replace(" ✅", "")).current, -1);
});

test("parseModelList: anything else is null (the panel shows the raw text)", () => {
  assert.equal(C.parseModelList(F.modelsNoOptions), null);
  assert.equal(C.parseModelList(""), null);
  assert.equal(C.parseModelList(null), null);
  // A change of the gateway's format must fail parsing, not half-parse.
  assert.equal(C.parseModelList(F.modelsList.replace("🔧 Available models:", "Available models:")), null);
  assert.equal(C.parseModelList(F.modelsList.replace("Usage: /model set <number or name>", "Usage: /model set <n>")), null);
  assert.equal(C.parseModelList(F.modelsList.replace("\n\nUsage: /model set <number or name>", "")), null);
  assert.equal(C.parseModelList(F.modelsList.replace("  2. Opus", "  3. Opus")), null, "numbering must run 1..N");
  assert.equal(C.parseModelList(F.modelsList.replace("  1. ", "1) ")), null);
  assert.equal(C.parseModelList("🔧 Available models:\n\nUsage: /model set <number or name>"), null, "no options");
  assert.equal(C.parseModelList(F.modelsList.replace("🔧 Available models:", "🔧 Available agents:").replace("/model set", "/agent set")), null);
});

test("parseSwitchReply / switchMessage", () => {
  assert.deepEqual(C.parseSwitchReply(F.modelSetOk), { ok: true, name: "Sonnet" });
  assert.equal(C.switchMessage(F.modelSetOk), "✅ Switched to Sonnet");
  assert.equal(C.parseSwitchReply(F.modelSetFailed), null);
  assert.equal(C.switchMessage(F.modelSetFailed), F.modelSetFailed, "a failure shows the gateway's text");
  assert.equal(C.switchMessage(F.modelSetInvalidNumber), F.modelSetInvalidNumber);
  assert.equal(C.switchMessage(""), C.TEXT.noReply);
  assert.equal(C.parseSwitchReply("✅ Switched to Sonnet"), null, "the ** around the name are part of the format");
});

test("parseResetReply / resetMessage", () => {
  assert.deepEqual(C.parseResetReply(F.resetOk), { ok: true, none: false, dropped: 0 });
  assert.deepEqual(C.parseResetReply(F.resetDropped), { ok: true, none: false, dropped: 2 });
  assert.deepEqual(C.parseResetReply(F.resetNoSession), { ok: true, none: true, dropped: 0 });
  assert.deepEqual(C.parseResetReply(F.resetNoSessionDropped), { ok: true, none: true, dropped: 2 }, "(Err, n): no session, buffer dropped");
  assert.deepEqual(C.parseResetReply(F.resetNoSessionDropped.replace("2", "1")), { ok: true, none: true, dropped: 1 });
  assert.equal(C.resetMessage(F.resetOk), C.TEXT.resetDone);
  assert.equal(C.resetMessage(F.resetNoSession), C.TEXT.resetNothing);
  assert.equal(C.resetMessage(F.resetDropped), C.TEXT.resetDone + C.TEXT.resetDropped(2));
  assert.equal(C.resetMessage(F.resetNoSessionDropped), C.TEXT.resetNothing + C.TEXT.resetDropped(2));
  assert.match(C.resetMessage(F.resetNoSessionDropped), /^🔄 Session reset — there was no active session to clear \(the gateway dropped 2 messages it was still holding\)$/);
  assert.match(C.TEXT.resetDropped(1), /1 message it/);
  assert.ok(!C.resetMessage(F.resetNoSessionDropped).includes("buffered message(s)"), "not the gateway's raw English");
  assert.equal(C.parseResetReply("🔄 Dropped 2 buffered message(s)."), null);
  assert.equal(C.parseResetReply("🔄 Dropped two buffered message(s). No active session to reset."), null);
  assert.ok(!C.resetMessage(F.resetOk).includes("Start a new conversation"), "not the gateway's raw English");
  assert.equal(C.parseResetReply("🔄 Session reset"), null);
  assert.equal(C.resetMessage("something else"), "something else");
  assert.equal(C.resetMessage(""), C.TEXT.noReply);
});

test("resetDetail: the Reset card's line, from the state now", () => {
  const base = "Orca starts a new session and forgets what was said here; the messages stay on screen.";
  assert.equal(C.resetDetail("Orca"), base);
  assert.equal(C.resetDetail("Orca", { replying: true }), base + " The reply in progress is stopped first.");
  assert.equal(C.resetDetail("Orca", { queued: 1 }), base + " 1 queued message will be sent to the new session.");
  assert.equal(C.resetDetail("Orca", { replying: true, queued: 3 }), base + " The reply in progress is stopped first. 3 queued messages will be sent to the new session.");
  assert.equal(C.resetDetail("Orca", { replying: false, queued: 0 }), base, "a reply that ended meanwhile drops its sentence");
  assert.equal(C.resetDetail("Orca", { answers: 1 }), base + " 1 queued answer to its questions will be dropped (the new session never asked it).");
  assert.equal(C.resetDetail("Orca", { queued: 2, answers: 2 }), base + " 2 queued messages will be sent to the new session. 2 queued answers to its questions will be dropped (the new session never asked them).");
});

test("queuedCounts: messages with text and ask answers apart; an image carrier \"\" is no message (#191 review c)", () => {
  const ans = new Set(["[t user]\n↩ 回答 ask_1：Blue"]);
  assert.deepEqual(C.queuedCounts([], ans), { messages: 0, answers: 0 });
  assert.deepEqual(C.queuedCounts([""], ans), { messages: 0, answers: 0 }, "images left over from a sent turn");
  assert.deepEqual(C.queuedCounts(["[t user]\nhi", "", "[t user]\n↩ 回答 ask_1：Blue"], ans), { messages: 1, answers: 1 });
  assert.deepEqual(C.queuedCounts(["a", "b"]), { messages: 2, answers: 0 }, "no answer set");
});

test("withoutAskAnswers: drops the queued ask answers, keeps the rest in order (#191 review d)", () => {
  const ans = new Set(["A1", "A2"]);
  assert.deepEqual(C.withoutAskAnswers(["m1", "A1", "", "m2", "A2"], ans), { kept: ["m1", "", "m2"], dropped: 2 });
  assert.deepEqual(C.withoutAskAnswers(["m1"], ans), { kept: ["m1"], dropped: 0 });
  assert.deepEqual(C.withoutAskAnswers(["m1"]), { kept: ["m1"], dropped: 0 });
  assert.equal(C.TEXT.askAnswersDropped(1), "1 queued answer to the agent's questions was not sent — the new session never asked it");
  assert.equal(C.TEXT.askAnswersDropped(2), "2 queued answers to the agent's questions were not sent — the new session never asked them");
});

test("replyText: the whole reply, or its last chunk when a stopped reply's stray chunk came first", () => {
  assert.equal(C.replyText([F.resetOk], C.parseResetReply), F.resetOk);
  assert.equal(C.replyText(["…and so the", F.resetOk], C.parseResetReply), F.resetOk);
  assert.equal(C.replyText(["a", "b"], C.parseResetReply), "ab", "neither parses: the whole text, shown raw");
  assert.equal(C.replyText([], C.parseModelList), "");
  assert.equal(C.replyText(null, C.parseModelList), "");
  assert.equal(C.replyText(["🔧 Available models:\n  1. A ✅\n", "\nUsage: /model set <number or name>"], C.parseModelList),
    "🔧 Available models:\n  1. A ✅\n\nUsage: /model set <number or name>", "a list split over chunks parses whole");
});

// --- the context meter -------------------------------------------------------------------------

test("tokenCount: short token counts", () => {
  assert.equal(C.tokenCount(950), "950");
  assert.equal(C.tokenCount(1234), "1.2k");
  assert.equal(C.tokenCount(123456), "123k");
  assert.equal(C.tokenCount(1000000), "1.0M");
  assert.equal(C.tokenCount(12345678), "12M");
});

test("contextMeter: percentage and level from usage_update; unusable numbers → null", () => {
  assert.deepEqual(C.contextMeter({ used: 50000, size: 200000 }), { pct: 25, level: "ok", label: "25%", title: "Context：50k / 200k tokens（25%）。點一下壓縮這段對話（/compact）" });
  assert.equal(C.contextMeter({ used: 119999, size: 200000 }).level, "ok");
  assert.equal(C.contextMeter({ used: 120000, size: 200000 }).level, "warn");
  assert.equal(C.contextMeter({ used: 160000, size: 200000 }).level, "high");
  assert.equal(C.contextMeter({ used: 250000, size: 200000 }).pct, 100, "capped at 100");
  assert.equal(C.contextMeter({ used: 0, size: 1000000 }).label, "0%");
  for (const bad of [null, {}, { used: 1 }, { used: -1, size: 10 }, { used: 1, size: 0 }, { used: "1", size: 10 }, { used: NaN, size: 10 }]) {
    assert.equal(C.contextMeter(bad), null, JSON.stringify(bad));
  }
});

// --- /tab (ADR docs/adr/working-tab-decoupled.md §3.3) -------------------------------------------

const CV = "chrome-extension://kata/canvas.html";
const wtab = (o) => ({ id: 1, index: 0, windowId: 7, groupId: -1, title: "Page", url: "https://example.com/", ...o });

test("parseCommand: /tab and /tab <words> are Katashiro's own; never refused for attachments, a quote or a reply", () => {
  assert.deepEqual(C.parseCommand("/tab"), { id: "tab", arg: "" });
  assert.deepEqual(C.parseCommand("/TAB  jira   board "), { id: "tab", arg: "jira board" });
  assert.deepEqual(C.parseCommand("/tabs"), { id: "unknown", name: "/tabs" });
  assert.equal(C.parseCommand(" /tab"), null);
  assert.equal(C.blocker("tab", { connected: false, replying: true, staged: 2, quoted: true, running: true }), null);
});

test("tabRefusal: http(s) and our canvas tab may be the working tab; the rest say why, in zh-TW", () => {
  assert.equal(C.tabRefusal({ tab: wtab({}), canvasBase: CV }), null);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "http://localhost:3000/x" }), canvasBase: CV }), null);
  assert.equal(C.tabRefusal({ tab: wtab({ url: `${CV}?id=cv_000000000001` }), canvasBase: CV }), null);   // Q-C1
  assert.equal(C.tabRefusal({ tab: wtab({ url: `${CV}?id=cv_000000000001&view=agent` }), canvasBase: CV }), C.TAB_TEXT.ownPage);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "chrome-extension://kata/canvas-gallery.html" }), canvasBase: CV }), C.TAB_TEXT.ownPage);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "chrome-extension://other/popup.html" }), canvasBase: CV }), C.TAB_TEXT.otherExtension);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "chrome://settings/" }), canvasBase: CV }), C.TAB_TEXT.chromePage);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "chrome://newtab/" }), canvasBase: CV }), C.TAB_TEXT.blank);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "about:blank" }), canvasBase: CV }), C.TAB_TEXT.blank);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "" }), canvasBase: CV }), C.TAB_TEXT.blank);
  assert.equal(C.tabRefusal({ tab: wtab({ url: "file:///tmp/a.html" }), canvasBase: CV }), C.TAB_TEXT.filePage);
  assert.equal(C.tabRefusal({ tab: null }), C.TAB_TEXT.gone);
  // another open conversation's group: refused with its title, whatever the page is
  assert.equal(C.tabRefusal({ tab: wtab({ groupId: 30 }), groupOwners: { 30: "研究 A" } }), C.TAB_TEXT.otherConversation("研究 A"));
  assert.match(C.TAB_TEXT.otherConversation("研究 A"), /另一段對話「研究 A」/);
  // a group no other conversation owns (this one's, or the user's own): fine
  assert.equal(C.tabRefusal({ tab: wtab({ groupId: 31 }), groupOwners: { 30: "研究 A" } }), null);
  for (const t of Object.values(C.TAB_TEXT)) if (typeof t === "string") assert.doesNotMatch(t, /[这们个设为]/, "Traditional, not Simplified");
});

test("tabPickerQuery: '/tab ' (with the space) opens the picker; the words after it filter", () => {
  assert.equal(C.tabPickerQuery("/tab "), "");
  assert.equal(C.tabPickerQuery("/tab jira"), "jira");
  assert.equal(C.tabPickerQuery("/tab  jira  sprint "), "jira  sprint");
  assert.equal(C.tabPickerQuery("/TAB doc"), "doc");
  assert.equal(C.tabPickerQuery("/tab\nx"), "x");
  assert.equal(C.tabPickerQuery("/tab"), null, "no space yet: the ⚡ menu (Switch tab) shows instead");
  assert.equal(C.tabPickerQuery("/tabs x"), null);
  assert.equal(C.tabPickerQuery(" /tab x"), null, "a leading space makes it a message");
  assert.equal(C.tabPickerQuery("hello /tab x"), null);
  assert.equal(C.tabPickerQuery(null), null);
});

test("tabPickerItems: pickable tabs, the active one first; words filter; refused tabs left out with a reason when none is left", () => {
  const tabs = [
    wtab({ id: 1, index: 0, title: "Inbox", url: "https://mail.example/inbox" }),
    wtab({ id: 2, index: 1, title: "JIRA board — Sprint 9", url: "https://jira.example/board?token=x" }),
    wtab({ id: 3, index: 2, title: "Jira settings", url: "chrome://settings/" }),
    wtab({ id: 4, index: 3, title: "Jira (A's)", url: "https://jira.example/a", groupId: 30 }),
    wtab({ id: 5, index: 4, title: "Deck", url: `${CV}?id=cv_000000000001` }),
    wtab({ id: 6, index: 5, title: "Wiki", url: "https://wiki.example/", active: true }),
  ];
  const owners = { 30: "研究 A" };
  const all = C.tabPickerItems({ tabs, canvasBase: CV, groupOwners: owners });
  assert.equal(all.empty, null);
  assert.deepEqual(all.items.map((i) => [i.id, i.tabId, i.key]), [["tab:6", 6, "1"], ["tab:1", 1, "2"], ["tab:2", 2, "3"], ["tab:5", 5, "4"]], "active first, then tab order; chrome:// and A's tab left out");
  const m = C.tabPickerItems({ tabs, query: "jira", canvasBase: CV, groupOwners: owners });
  assert.deepEqual(m.items.map((i) => i.tabId), [2]);
  assert.equal(m.items[0].label, "JIRA board — Sprint 9");
  assert.equal(m.items[0].desc, "jira.example/board");       // no query in the line
  assert.deepEqual(C.tabPickerItems({ tabs, query: "deck", canvasBase: CV }).items.map((i) => i.desc), ["Katashiro 畫布"]);
  // every word must match, title or URL
  assert.deepEqual(C.tabPickerItems({ tabs, query: "jira sprint", canvasBase: CV }).items.map((i) => i.tabId), [2]);
  // the working tab is marked
  assert.deepEqual(C.tabPickerItems({ tabs, canvasBase: CV, groupOwners: owners, workingTabId: 2 }).items.map((i) => i.desc),
    ["wiki.example/", "mail.example/inbox", "🔗 working tab · jira.example/board", "Katashiro 畫布"]);
  // nothing left: why
  assert.deepEqual(C.tabPickerItems({ tabs, query: "nothing", canvasBase: CV }), { items: [], empty: C.TAB_TEXT.noMatch("nothing") });
  assert.deepEqual(C.tabPickerItems({ tabs, query: "settings", canvasBase: CV }), { items: [], empty: C.TAB_TEXT.chromePage });
  assert.deepEqual(C.tabPickerItems({ tabs, query: "(A's)", canvasBase: CV, groupOwners: owners }), { items: [], empty: C.TAB_TEXT.otherConversation("研究 A") });
  assert.deepEqual(C.tabPickerItems({ tabs: [], canvasBase: CV }), { items: [], empty: C.TAB_TEXT.noTabs });
  // only refused tabs, no words: the active one's reason
  const blankActive = [wtab({ id: 8, index: 0, url: "chrome://settings/" }), wtab({ id: 9, index: 1, url: "chrome://newtab/", active: true })];
  assert.deepEqual(C.tabPickerItems({ tabs: blankActive, canvasBase: CV }), { items: [], empty: C.TAB_TEXT.blank });
  // no cap (the menu scrolls); keys 1–9 on the first nine only, in tab order
  const many = Array.from({ length: 12 }, (_, i) => wtab({ id: 100 + i, index: 11 - i, title: `Doc ${i}`, url: `https://d.example/${i}` }));
  const big = C.tabPickerItems({ tabs: many, query: "doc", canvasBase: CV }).items;
  assert.equal(big.length, 12);
  assert.deepEqual(big.map((i) => i.key), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "", ""]);
  assert.equal(big[0].tabId, 111);                          // index 0
  assert.equal(C.TAB_MENU_KEYS, 9);
});
