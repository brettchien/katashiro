// command-core.js — the pure half of the side panel's ⚡ command menu (Cancel / Reset session /
// Compact context / Switch model / Switch tab) and of typed commands (`/cancel`, `/reset`,
// `/compact [what to keep]`, `/models`, `/model set <N|name>`, and Katashiro's own `/loop`, ADR
// docs/adr/loop.md, and `/tab [words]`, ADR docs/adr/working-tab-decoupled.md §3.3).
//
// Why raw commands: the OpenAB gateway answers a slash command itself only when the prompt text is
// exactly the command (openab-core gateway.rs: `prompt.trim() == "/reset"`, handle_config_command).
// Every chat message Katashiro sends starts with a `[<ISO time> user]` header line, so a typed
// `/reset` reached the agent as ordinary text. A command is therefore sent as its own
// session/prompt with no header, outside the prompt queue, and its reply (plain text the gateway
// streams as one agent_message_chunk) is parsed here — never shown as an agent reply.
//
// The gateway's text formats are pinned by test/command-core.test.js against
// test/fixtures/openab-slash-replies.json: a change on the openab side fails a test instead of
// silently falling back to the raw text.
//
// /compact is the agent's own command, not the gateway's: the gateway passes it on (it is no command
// of its own), and the agent runs it because it arrives as a text block of its own, with no header.
// Its outcome comes back as the agent's "compact" tool call (completed / failed), not as text.
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
  else root.CommandCore = mod;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // The menu's entries (Brett, 2026-10-22; Compact context 2026-12-25; Switch tab 2026-12-29, which
  // opens the /tab picker, working-tab-decoupled §3.3): no Help, no /help. `words` are what a typed
  // `/<prefix>` filters on; `key` runs it directly when the menu was opened by ⚡ or Ctrl/⌘+/.
  const COMMANDS = Object.freeze([
    Object.freeze({ id: "cancel", label: "Cancel", desc: "Stop the agent's reply", key: "c", words: Object.freeze(["cancel"]) }),
    Object.freeze({ id: "reset", label: "Reset session", desc: "The agent forgets this conversation", key: "r", words: Object.freeze(["reset"]) }),
    Object.freeze({ id: "compact", label: "Compact context", desc: "The agent summarises this conversation to free its context", key: "k", words: Object.freeze(["compact"]) }),
    Object.freeze({ id: "model", label: "Switch model", desc: "Pick the model this agent uses", key: "m", words: Object.freeze(["model", "models", "switch"]) }),
    Object.freeze({ id: "tab", label: "Switch tab", desc: "Pick the tab the agent works on", key: "t", words: Object.freeze(["tab", "tabs"]) }),
  ]);
  const byId = (id) => COMMANDS.find((c) => c.id === id) || null;

  // What goes on the wire: exactly the command, nothing else (no header, no host line).
  const RESET_TEXT = "/reset";
  const MODELS_TEXT = "/models";
  const modelSetText = (arg) => `/model set ${String(arg).trim()}`;
  // "/compact", or "/compact <what to keep>" (Claude Code takes instructions for the summary).
  const compactText = (arg) => { const a = String(arg == null ? "" : arg).trim(); return a ? `/compact ${a}` : "/compact"; };

  // Panel strings (English UI for the command feature, per Brett's brief).
  const TEXT = Object.freeze({
    // A leading space makes the text an ordinary message (parseCommand reads the raw text).
    noSuchCommand: "No such command — type / to see the commands, or start with a space to send it as text",
    nothingToStop: "Nothing to stop — the agent is not replying",
    notConnected: "Not connected to this conversation's agent",
    pendingAttachments: "Commands don't take attachments — send or remove them first",
    pendingQuote: "Commands don't take a ↩ quote — clear it first (Esc)",
    commandRunning: "Another command is still running",
    stopBeforeModel: "The agent is replying — stop it (⏹) before switching model",
    stopBeforeCompact: "The agent is replying — stop it (⏹) or wait before compacting",
    compacting: (name) => `🗜️ ${name} is compacting this conversation…`,
    compacted: "🗜️ Context compacted — the agent keeps a summary of this conversation; the messages stay on screen",
    compactFailed: "🗜️ Compaction failed — there may be too little to compact yet",
    compactNotRun: (name) => `🗜️ ${name} did not compact — it may not support /compact`,
    resetDone: "🔄 Session reset — the agent starts fresh; this chat stays on screen",
    resetNothing: "🔄 Session reset — there was no active session to clear",
    // The gateway's own buffer (cancel_buffered_thread) held messages that /reset dropped unsent.
    resetDropped: (n) => ` (the gateway dropped ${n} message${n === 1 ? "" : "s"} it was still holding)`,
    // Answers to the agent's ask cards still queued at a reset: the new session never asked them (#191 review d).
    askAnswersDropped: (n) => `${n} queued answer${n === 1 ? "" : "s"} to the agent's questions ${n === 1 ? "was" : "were"} not sent — the new session never asked ${n === 1 ? "it" : "them"}`,
    switched: (name) => `✅ Switched to ${name}`,
    noReply: "The gateway sent no reply",
  });

  /**
   * The menu's entries in order. While the agent is replying, Cancel comes first (and is the one
   * pre-selected, index 0); otherwise Reset session leads and Cancel is last. Switch tab comes after
   * Switch model either way.
   * `query` (the text after a typed "/") keeps only the entries one of whose words starts with it.
   */
  function menuItems({ replying = false, query = "" } = {}) {
    const order = replying ? ["cancel", "reset", "compact", "model", "tab"] : ["reset", "compact", "model", "tab", "cancel"];
    const q = String(query || "").toLowerCase();
    return order.map(byId).filter((c) => !q || c.words.some((w) => w.startsWith(q)));
  }

  /**
   * The menu query of the composer's text when the menu is opened by typing: the text is "/" plus
   * letters only (no leading space, no second word) → the letters; anything else → null (the menu
   * closes, and Enter treats the text as a typed command or a message).
   */
  function menuQuery(text) {
    const m = /^\/([A-Za-z]*)$/.exec(String(text == null ? "" : text));
    return m ? m[1] : null;
  }

  /**
   * A key pressed in the composer while the menu is open → what to do.
   * `via`: "typed" (opened by typing "/": letters filter, so they pass through to the composer) or
   * "button" (⚡ or Ctrl/⌘+/: c / r / k / m / t run their command at once) or "pick" (the /tab
   * picker: 1–9 pick one of its first nine tabs).
   * → { type: "move", delta } | { type: "run" } (the selected one) | { type: "run", id } |
   *   { type: "close" } | { type: "pass" } (let the composer have the key)
   */
  function menuKey({ key, ctrlKey = false, metaKey = false, altKey = false, via = "typed", items = COMMANDS } = {}) {
    if (key === "ArrowDown") return { type: "move", delta: 1 };
    if (key === "ArrowUp") return { type: "move", delta: -1 };
    if (key === "Enter" || key === "Tab") return { type: "run" };
    if (key === "Escape") return { type: "close" };
    if (via !== "typed" && !ctrlKey && !metaKey && !altKey && typeof key === "string" && key.length === 1) {
      const hit = items.find((c) => c.key === key.toLowerCase());
      if (hit) return { type: "run", id: hit.id };
    }
    return { type: "pass" };
  }

  /** The selected index after moving by `delta` among `count` entries (wraps). */
  function moveSelection(index, delta, count) {
    if (!(count > 0)) return 0;
    return (((index + delta) % count) + count) % count;
  }

  /**
   * Composer-wide shortcuts (the composer focused, menu open or not): Ctrl/⌘+/ opens the menu,
   * Ctrl/⌘+. stops the reply. Esc is deliberately NOT a stop key (it already clears the ↩ quote and
   * closes Settings). → "menu" | "stop" | null
   */
  function composerShortcut({ key, code, ctrlKey = false, metaKey = false, altKey = false } = {}) {
    if (!(ctrlKey || metaKey) || altKey) return null;
    if (key === "/" || code === "Slash") return "menu";
    if (key === "." || code === "Period") return "stop";
    return null;
  }

  /**
   * Is the composer's raw text (NOT trimmed — a leading space makes it a message) a command?
   * Detection: the first token is "/" + a letter. → null (send it as a message) |
   * { id: "cancel" | "reset" | "model" } | { id: "model-set", arg } | { id: "compact", arg } |
   * { id: "loop", arg } | { id: "tab", arg } | { id: "unknown", name }.
   * Anything starting like a command but not one of ours — /help, /agents, /clear, /tmp foo,
   * /etc/hosts — is "unknown": the panel keeps the text and says there is no such command.
   */
  function parseCommand(raw) {
    const s = String(raw == null ? "" : raw);
    if (!/^\/[A-Za-z]/.test(s)) return null;
    const parts = s.trim().split(/\s+/);
    const head = parts[0].toLowerCase();
    const rest = parts.slice(1);
    if (head === "/cancel" && !rest.length) return { id: "cancel" };
    if (head === "/reset" && !rest.length) return { id: "reset" };
    if (head === "/models" && !rest.length) return { id: "model" };
    // /compact [what to keep]: the agent's own; the rest of the text (one line) is for the summary.
    if (head === "/compact") return { id: "compact", arg: rest.join(" ") };
    // /loop (ADR docs/adr/loop.md): Katashiro's own, never sent to the gateway; the rest of the raw
    // text (line breaks kept) is parsed by LoopCore.parseArgs.
    if (head === "/loop") return { id: "loop", arg: s.trim().slice(parts[0].length).trim() };
    // /tab [words] (working-tab-decoupled §3.3): Katashiro's own, never sent; the words pick a tab.
    if (head === "/tab") return { id: "tab", arg: rest.join(" ") };
    if (head === "/model") {
      if (!rest.length || (rest.length === 1 && rest[0].toLowerCase() === "list")) return { id: "model" };
      if (rest[0].toLowerCase() === "set") {
        const arg = rest.slice(1).join(" ");
        return arg ? { id: "model-set", arg } : { id: "model" };
      }
    }
    return { id: "unknown", name: parts[0] };
  }

  /**
   * Why a command cannot run now (a hint for the composer), or null. Cancel never sends a prompt,
   * so attachments and a ↩ quote do not block it; it only has nothing to do when no reply runs.
   */
  function blocker(id, { connected = true, replying = false, staged = 0, quoted = false, running = false } = {}) {
    if (id === "unknown") return TEXT.noSuchCommand;
    if (id === "cancel") return replying ? null : TEXT.nothingToStop;
    if (id === "tab") return null;                       // Katashiro-side, mid-reply too; staged attachments wait for the next send
    if (staged > 0) return TEXT.pendingAttachments;
    if (quoted) return TEXT.pendingQuote;
    if (id === "loop") return null;                      // Katashiro-side: no agent needed to set or stop one
    if (!connected) return TEXT.notConnected;
    if (running) return TEXT.commandRunning;
    if ((id === "model" || id === "model-set") && replying) return TEXT.stopBeforeModel;
    if (id === "compact" && replying) return TEXT.stopBeforeCompact;
    return null;                                         // reset while replying: stopped first, then reset
  }

  // --- the gateway's replies (openab-core gateway.rs) ---------------------------------------------

  const lines = (text) => String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");

  /**
   * `/models` (handle_config_command, action "list"):
   *   🔧 Available models:
   *     1. <name>
   *     2. <name> ✅
   *   (blank)
   *   Usage: /model set <number or name>
   * → { options: [{ n, name, current }], current: index | -1 }, or null when the text is anything
   * else (e.g. "⚠️ No model options available. Start a conversation first.") — the panel then shows
   * the gateway's text as it is.
   */
  function parseModelList(text) {
    const ls = lines(text);
    if (ls[0].trim() !== "🔧 Available models:") return null;
    const options = [];
    let i = 1;
    for (; i < ls.length; i++) {
      const m = /^ {2}(\d+)\. (.+?)( ✅)?$/.exec(ls[i]);
      if (!m) break;
      if (Number(m[1]) !== options.length + 1) return null;
      options.push({ n: Number(m[1]), name: m[2], current: !!m[3] });
    }
    if (!options.length) return null;
    const tail = ls.slice(i).map((l) => l.trim()).filter(Boolean);
    if (tail.length !== 1 || tail[0] !== "Usage: /model set <number or name>") return null;
    return { options, current: options.findIndex((o) => o.current) };
  }

  /** `/model set <N|name>` → { ok: true, name } for "✅ Switched to **<name>**", else null (show it raw). */
  function parseSwitchReply(text) {
    const m = /^✅ Switched to \*\*(.+)\*\*$/.exec(String(text == null ? "" : text).trim());
    return m ? { ok: true, name: m[1] } : null;
  }

  /**
   * `/reset` — the gateway's four answers (gateway.rs, `match (reset_session, dropped)`):
   *   "🔄 Session reset. Start a new conversation!"                          → { ok, none: false, dropped: 0 }
   *   "🔄 Session reset. Dropped N buffered message(s). Start a new conversation!" → { ok, none: false, dropped: N }
   *   "⚠️ No active session to reset."                                       → { ok, none: true, dropped: 0 }
   *   "🔄 Dropped N buffered message(s). No active session to reset."         → { ok, none: true, dropped: N }
   * `none`: there was no session — a fresh one is what the user asked for, so it still counts as ok.
   * Anything else → null (show it raw).
   */
  function parseResetReply(text) {
    const t = String(text == null ? "" : text).trim();
    let m = /^🔄 Session reset\. (?:Dropped (\d+) buffered message\(s\)\. )?Start a new conversation!$/.exec(t);
    if (m) return { ok: true, none: false, dropped: m[1] ? Number(m[1]) : 0 };
    if (t === "⚠️ No active session to reset.") return { ok: true, none: true, dropped: 0 };
    m = /^🔄 Dropped (\d+) buffered message\(s\)\. No active session to reset\.$/.exec(t);
    if (m) return { ok: true, none: true, dropped: Number(m[1]) };
    return null;
  }

  /**
   * The Reset session card's detail line, from the session's state NOW (the panel re-renders it while
   * the card waits — a reply that ends meanwhile drops its sentence, #179 review): `replying` the
   * conversation's turn is running, `queued` messages waiting in its prompt queue (they are sent after
   * the reset, to the new session — unlike the gateway's own /reset, which drops its buffer);
   * `answers` queued answers to the agent's ask cards (dropped at the reset, #191 review d).
   */
  function resetDetail(name, { replying = false, queued = 0, answers = 0 } = {}) {
    let s = `${name} starts a new session and forgets what was said here; the messages stay on screen.`;
    if (replying) s += " The reply in progress is stopped first.";
    if (queued > 0) s += ` ${queued} queued message${queued === 1 ? "" : "s"} will be sent to the new session.`;
    if (answers > 0) s += ` ${answers} queued answer${answers === 1 ? "" : "s"} to its questions will be dropped (the new session never asked ${answers === 1 ? "it" : "them"}).`;
    return s;
  }

  /**
   * What a session's prompt queue holds, for the Reset card (#191 review c): `messages` = queued
   * prompts with text that are not ask answers; `answers` = queued ask-card answers (`askAnswers`, a
   * Set of their exact texts). An empty string is not a message: it only carries images left over
   * from a turn that already went out (or an image-only retry of one), so it is not counted.
   */
  function queuedCounts(queue, askAnswers) {
    let messages = 0, answers = 0;
    for (const t of queue || []) {
      if (askAnswers && askAnswers.has(t)) answers++;
      else if (t) messages++;
    }
    return { messages, answers };
  }

  /** Split a prompt queue at a reset: `kept` (in order) and the number of ask answers `dropped`. */
  function withoutAskAnswers(queue, askAnswers) {
    const kept = [];
    let dropped = 0;
    for (const t of queue || []) {
      if (askAnswers && askAnswers.has(t)) dropped++;
      else kept.push(t);
    }
    return { kept, dropped };
  }

  /**
   * The reply text out of a command's chunks. The gateway answers in ONE chunk; a stray late chunk
   * of a reply that was just stopped can arrive first, so when the whole text does not parse
   * (`parse`) but the last chunk does, the last chunk is the gateway's answer.
   */
  function replyText(chunks, parse) {
    const list = Array.isArray(chunks) ? chunks.map((c) => String(c == null ? "" : c)) : [];
    const whole = list.join("");
    if (!parse || parse(whole) || !list.length) return whole;
    const last = list[list.length - 1];
    return parse(last) ? last : whole;
  }

  /** The muted system line for a /reset reply. */
  function resetMessage(text) {
    const r = parseResetReply(text);
    if (!r) return String(text || "").trim() || TEXT.noReply;
    return (r.none ? TEXT.resetNothing : TEXT.resetDone) + (r.dropped ? TEXT.resetDropped(r.dropped) : "");
  }

  /** The muted system line for a /model set reply. */
  function switchMessage(text) {
    const r = parseSwitchReply(text);
    if (!r) return String(text || "").trim() || TEXT.noReply;
    return TEXT.switched(r.name);
  }

  /**
   * The system line for a /compact, from the agent's tool calls seen while it ran (`tools`: the
   * session/update bodies, as the gateway forwards them — openab titles a call by its tool name and
   * puts the name in `_meta.openab.name`, so Claude's compaction is `title` "compact"; the agent itself titles it "Compact
   * conversation") and its text (`text`; openab sends a warning for a turn with no output tokens,
   * which a compaction is, or "_(no response)_" — never shown when the compaction call decides).
   * The compaction's last status decides; no compaction call at all means the agent took
   * "/compact" as a message: its reply, if any, is shown with the line.
   */
  function compactMessage(name, { tools = [], text = "" } = {}) {
    const meta = (u, k) => (u._meta && u._meta[k]) || {};
    const isCompact = (u) => !!u && (u.title === "compact" || u.title === "Compact conversation" ||
      meta(u, "openab").name === "compact" || meta(u, "claudeCode").toolName === "compact");
    const ids = new Set(tools.filter(isCompact).map((u) => u.toolCallId));
    let status = null;
    for (const u of tools) if (ids.has(u.toolCallId) && u.status) status = u.status;
    if (status === "completed") return TEXT.compacted;
    if (status === "failed") return TEXT.compactFailed;
    if (ids.size) return TEXT.compactFailed;              // started, never finished: not compacted
    const said = String(text == null ? "" : text).trim().replace(/\s+/g, " ");
    if (!said || said === "_(no response)_") return TEXT.compactNotRun(name);
    return `${TEXT.compactNotRun(name)}: ${said.length > 200 ? `${said.slice(0, 199)}…` : said}`;
  }

  // --- /tab: the user picks the working tab (ADR docs/adr/working-tab-decoupled.md §3.3) ----------

  // The picker lists every pickable tab of the window (it scrolls); keys 1–9 pick the first nine.
  const TAB_MENU_KEYS = 9;
  const TAB_TEXT = Object.freeze({
    gone: "找不到這個分頁（可能已經關閉），working tab 沒有改變。",
    noActive: "這個視窗沒有作用中的分頁，working tab 沒有改變。",
    blank: "這是空白分頁，沒有內容可以讓 agent 操作：先打開一個網頁，再打 /tab。",
    chromePage: "這是 Chrome 的內建頁面（chrome:// 之類），agent 不能讀也不能操作：切到一般網頁再打 /tab。",
    filePage: "這是本機檔案（file://），agent 不能讀也不能操作：切到一般網頁再打 /tab。",
    otherExtension: "這是其他擴充功能的頁面，agent 不能讀也不能操作：切到一般網頁再打 /tab。",
    ownPage: "這個 Katashiro 頁面不能當 working tab（只有畫布分頁可以）：切到網頁或畫布再打 /tab。",
    otherConversation: (title) => `這個分頁屬於另一段對話「${title}」：agent 只在那段對話裡用它。要在這裡用，先把分頁拖出那個群組。`,
    noMatch: (q) => `這個視窗沒有標題或網址符合「${q}」的分頁，working tab 沒有改變。`,
    noConversation: "目前沒有開著的對話，/tab 沒有對象。",
    noTabs: "這個視窗沒有可以當 working tab 的分頁：先打開一個網頁，再打 /tab。",
  });

  const tabUrl = (t) => (t && (t.url || t.pendingUrl)) || "";

  /**
   * Why `tab` cannot be the conversation's working tab, or null. An http(s) page or Katashiro's own
   * canvas tab (`canvasBase?id=…`, never a compare tab) may be; a tab in another open conversation's
   * group may not (Q8 would refuse it there). `groupOwners`: { [groupId]: title } of the OTHER open
   * conversations' groups.
   */
  function tabRefusal({ tab, canvasBase = "", groupOwners = {} } = {}) {
    if (!tab) return TAB_TEXT.gone;
    const owner = tab.groupId != null && tab.groupId !== -1 ? (groupOwners || {})[tab.groupId] : undefined;
    if (owner != null) return TAB_TEXT.otherConversation(owner || "（未命名）");
    const url = tabUrl(tab);
    if (/^https?:/i.test(url)) return null;
    if (canvasBase && url.startsWith(`${canvasBase}?`)) {
      let p = null;
      try { p = new URL(url).searchParams; } catch (_) { /* refused below */ }
      if (p && p.get("id") && !p.get("view")) return null;
    }
    if (!url || /^about:blank\b/i.test(url) || /^chrome:\/\/(newtab|new-tab-page)\b/i.test(url)) return TAB_TEXT.blank;
    if (/^file:/i.test(url)) return TAB_TEXT.filePage;
    if (/^chrome-extension:/i.test(url)) {
      let ours = false;
      try { ours = !!canvasBase && new URL(url).host === new URL(canvasBase).host; } catch (_) { /* not ours */ }
      return ours ? TAB_TEXT.ownPage : TAB_TEXT.otherExtension;
    }
    return TAB_TEXT.chromePage;
  }

  /** The panel window's tabs whose title or URL holds every word of `query` (case-insensitive), in tab order. */
  function tabMatches(tabs, query) {
    const words = String(query == null ? "" : query).toLowerCase().split(/\s+/).filter(Boolean);
    const list = (tabs || []).filter(Boolean).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
    if (!words.length) return list;
    return list.filter((t) => { const hay = `${t.title || ""} ${tabUrl(t)}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
  }

  /**
   * One /tab picker entry (the ⚡ menu's shape): title, where it is, key 1–9 for the first nine.
   * `working`: it is the conversation's working tab now (the line says so).
   */
  function tabMenuItem(tab, i, { working = false } = {}) {
    const title = String(tab.title || "").replace(/\s+/g, " ").trim() || "(untitled)";
    let desc = "";
    try {
      const u = new URL(tabUrl(tab));
      desc = u.protocol === "chrome-extension:" ? "Katashiro 畫布" : `${u.host}${u.pathname}`;
    } catch (_) { /* no URL */ }
    const cap = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
    desc = cap(desc, 60);
    if (working) desc = desc ? `🔗 working tab · ${desc}` : "🔗 working tab";
    return { id: `tab:${tab.id}`, tabId: tab.id, label: cap(title, 60), desc, key: i < TAB_MENU_KEYS ? String(i + 1) : "" };
  }

  /**
   * The picker's filter while the composer holds "/tab " (the space opens the picker at once, before
   * Enter): the words after it, trimmed ("" right after the space) → string; anything else → null.
   */
  function tabPickerQuery(text) {
    const m = /^\/tab\s([\s\S]*)$/i.exec(String(text == null ? "" : text));
    return m ? m[1].trim() : null;
  }

  /**
   * The /tab picker for the panel window's `tabs` → { items, empty }:
   *   items  the tabs whose title or URL holds every word of `query` (tabMatches) and that may be the
   *          working tab (tabRefusal: other conversations' groups, chrome://, blank, the gallery …
   *          are left out) — the active tab first (pre-selected: a bare Enter keeps it), then the
   *          rest in tab order; no cap (the menu scrolls), keys 1–9 on the first nine.
   *   empty  when no item is left: why (no match, or the refusal of the active / first match), else null.
   * `workingTabId`: the conversation's working tab now, marked 🔗 in its line.
   */
  function tabPickerItems({ tabs = [], query = "", canvasBase = "", groupOwners = {}, workingTabId = null } = {}) {
    const q = String(query == null ? "" : query).trim();
    const hits = tabMatches(tabs, q);
    const ok = hits.filter((t) => !tabRefusal({ tab: t, canvasBase, groupOwners }));
    const active = ok.find((t) => t.active);
    const ordered = active ? [active, ...ok.filter((t) => t !== active)] : ok;
    const items = ordered.map((t, i) => tabMenuItem(t, i, { working: workingTabId != null && t.id === workingTabId }));
    let empty = null;
    if (!items.length) {
      if (!hits.length) empty = q ? TAB_TEXT.noMatch(q) : TAB_TEXT.noTabs;
      else empty = tabRefusal({ tab: hits.find((t) => t.active) || hits[0], canvasBase, groupOwners });
    }
    return { items, empty };
  }

  // --- the context meter (header, beside ☁️): how full the agent's context window is -----------

  // Levels (Brett, 2026-12-25: "when context window is large, we should have an indicator so user
  // can click on to trigger compact"): grey below WARN, amber from WARN, red from HIGH.
  const CONTEXT_WARN = 0.6;
  const CONTEXT_HIGH = 0.8;

  /** 1234 → "1.2k", 123456 → "123k", 1234567 → "1.2M". */
  function tokenCount(n) {
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
    return String(n);
  }

  /**
   * An ACP `usage_update` ({ used, size }: tokens in the context window, of its size) → what the
   * meter shows: { pct (0–100, whole), level: "ok" | "warn" | "high", label: "62%", title }, or null
   * when the numbers are not usable (missing, negative, size 0) — the meter then stays hidden.
   */
  function contextMeter(usage) {
    const used = usage && usage.used, size = usage && usage.size;
    if (!Number.isFinite(used) || !Number.isFinite(size) || used < 0 || size <= 0) return null;
    const ratio = used / size;
    const pct = Math.min(100, Math.round(ratio * 100));
    const level = ratio >= CONTEXT_HIGH ? "high" : ratio >= CONTEXT_WARN ? "warn" : "ok";
    const title = `Context：${tokenCount(used)} / ${tokenCount(size)} tokens（${pct}%）。點一下壓縮這段對話（/compact）`;
    return { pct, level, label: `${pct}%`, title };
  }

  return {
    COMMANDS, TEXT, RESET_TEXT, MODELS_TEXT, modelSetText, compactText, compactMessage,
    CONTEXT_WARN, CONTEXT_HIGH, tokenCount, contextMeter,
    menuItems, menuQuery, menuKey, moveSelection, composerShortcut, parseCommand, blocker,
    parseModelList, parseSwitchReply, parseResetReply, resetDetail, queuedCounts, withoutAskAnswers,
    replyText, resetMessage, switchMessage,
    TAB_TEXT, TAB_MENU_KEYS, tabRefusal, tabMatches, tabMenuItem, tabPickerQuery, tabPickerItems,
  };
});
