// lib/panel-stub.mjs — the chrome.* stub and fake ACP agent the side-panel smokes run sidepanel.html on
// (smoke-multi-conversation.mjs, smoke-chat-resize.mjs). Served as /__stub.js, before the panel's scripts.
// Storage is localStorage ("ls:" + key, JSON). window.__acp is the fake agent: its log of frames, and
// knobs (hold prompts, late updates).
export const STUB = String.raw`
(() => {
  const WIN = Number(new URLSearchParams(location.search).get("win") || 1);
  const P = "ls:";
  const read = (k) => { const v = localStorage.getItem(P + k); return v == null ? undefined : JSON.parse(v); };
  const keys = () => Object.keys(localStorage).filter((k) => k.startsWith(P)).map((k) => k.slice(P.length));
  const listeners = [];
  const fire = (changes, area) => { for (const l of listeners) try { l(changes, area); } catch (e) { console.error(e); } };
  window.addEventListener("storage", (e) => {
    if (!e.key || !e.key.startsWith(P)) return;
    const k = e.key.slice(P.length);
    fire({ [k]: { oldValue: e.oldValue == null ? undefined : JSON.parse(e.oldValue), newValue: e.newValue == null ? undefined : JSON.parse(e.newValue) } }, "local");
  });
  const done = (v, cb) => { if (cb) { setTimeout(() => cb(v), 0); return undefined; } return Promise.resolve(v); };
  const area = (name, mem) => ({
    get(k, cb) {
      const out = {};
      const all = mem ? Object.keys(mem) : keys();
      const want = k == null ? all : typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k);
      for (const key of want) { const v = mem ? mem[key] : read(key); if (v !== undefined) out[key] = JSON.parse(JSON.stringify(v)); }
      return done(out, cb);
    },
    getKeys() { return Promise.resolve(mem ? Object.keys(mem) : keys()); },
    set(o, cb) {
      const changes = {};
      for (const [key, v] of Object.entries(o)) {
        changes[key] = { oldValue: mem ? mem[key] : read(key), newValue: v };
        if (mem) mem[key] = JSON.parse(JSON.stringify(v)); else localStorage.setItem(P + key, JSON.stringify(v));
      }
      if (!mem) setTimeout(() => fire(changes, name), 0);
      return done(undefined, cb);
    },
    remove(k, cb) {
      const changes = {};
      for (const key of [].concat(k)) {
        changes[key] = { oldValue: mem ? mem[key] : read(key), newValue: undefined };
        if (mem) delete mem[key]; else localStorage.removeItem(P + key);
      }
      if (!mem) setTimeout(() => fire(changes, name), 0);
      return done(undefined, cb);
    },
    getBytesInUse(_k, cb) { return done(0, cb); },
  });
  const ev = () => { const ls = []; return { addListener: (f) => ls.push(f), removeListener() {}, ls }; };
  const onMessage = ev();
  window.__messages = [];
  window.__deliver = (msg, senderPath) => new Promise((resolve) => {
    const sender = { id: "stub", url: location.origin + senderPath, tab: { id: 99, windowId: WIN } };
    let answered = false;
    const respond = (r) => { if (!answered) { answered = true; resolve(r); } };
    let async = false;
    for (const l of onMessage.ls) if (l(msg, sender, respond) === true) async = true;
    if (!async) setTimeout(() => respond(undefined), 50);
  });
  const TM = "__tabmodel";
  const tm = () => JSON.parse(localStorage.getItem(TM) || '{"tabs":[],"groups":{},"next":100,"nextGroup":500,"clock":1}');
  const tmSave = (m) => localStorage.setItem(TM, JSON.stringify(m));
  const tabsEv = { onUpdated: ev(), onRemoved: ev() };
  const fireT = (e, ...a) => { for (const l of tabsEv[e].ls) try { l(...a); } catch (x) { console.error(x); } };
  const notifyClicked = ev();
  window.__removed = [];
  window.__collapses = [];   // every tabGroups.update({collapsed: true}): only archive may do it
  window.__notes = [];
  window.__notifyClick = (id) => { for (const l of notifyClicked.ls) l(id); };
  // A tab the USER opens (not through Katashiro): active in this window.
  window.__userTab = (url) => window.chrome.tabs.create({ url, active: true });
  window.__tm = tm;
  window.__tmSave = tmSave;
  window.__focused = [];
  window.__sidePanelOpened = [];
  window.chrome = {
    runtime: {
      id: "stub", lastError: undefined, onMessage,
      getURL: (p) => location.origin + "/" + p,
      getManifest: () => ({ version: "0.0.0-smoke" }),
      // A canvas tab answers canvas_highlight (§4.3 working-tab check); nothing else is answered.
      sendMessage: async (msg) => { window.__messages.push(msg); return msg && msg.type === "katashiro-canvas-highlight" ? { ok: true, tag: "h1", text: "A" } : undefined; },
      reload() {},
    },
    storage: { local: area("local"), sync: area("sync", { agents: [{ name: "Orca", url: "ws://fake/acp" }], activeAgentUrl: "ws://fake/acp", actMode: true }), session: area("session", (() => {
      // ?reopen=<id>: a 重新打開 the gallery left for a panel that was not open yet (pickUpReopenRequest).
      const r = new URLSearchParams(location.search).get("reopen");
      return r ? { ["katashiro.convOpen." + WIN]: { id: r, reqId: "smoke-reopen", at: Date.now() } } : {};
    })()), onChanged: { addListener: (f) => listeners.push(f), removeListener() {} } },
    windows: {
      getCurrent: (cb) => cb({ id: WIN }),
      getAll: async () => (read("__live") || [WIN]).map((id) => ({ id })),
      update: async (id) => { window.__focused.push(id); return { id }; },
    },
    tabs: {
      // A small model of the browser's tabs and groups (P1b), in localStorage so every page ("window")
      // sees the same browser. Events fire only in the page that made the change.
      query: async (q = {}) => tm().tabs.filter((t) => (q.windowId == null || t.windowId === q.windowId) && (q.groupId == null || t.groupId === q.groupId) && (q.active == null || t.active === q.active)).map((t) => ({ ...t })),
      create: async (o) => {
        const m = tm();
        // status "complete" at once: nothing loads here (browser-mcp.js waitForComplete asks tabs.get).
        const t = { id: ++m.next, windowId: o.windowId ?? WIN, url: o.url || "chrome://newtab/", status: "complete", active: o.active !== false, groupId: -1, splitViewId: -1, pinned: false, index: m.tabs.length, lastAccessed: ++m.clock };
        if (t.active) m.tabs.forEach((x) => { if (x.windowId === t.windowId) x.active = false; });
        m.tabs.push(t);
        tmSave(m);
        return { ...t };
      },
      get: async (id) => { const t = tm().tabs.find((x) => x.id === id); if (!t) throw new Error("No tab with id: " + id); return { ...t }; },
      update: async (id, u) => {
        const m = tm();
        const t = m.tabs.find((x) => x.id === id);
        if (!t) throw new Error("No tab with id: " + id);
        if (u.active) {
          m.tabs.forEach((x) => { if (x.windowId === t.windowId) x.active = false; });
          t.active = true;
          t.lastAccessed = ++m.clock;
          if (m.groups[t.groupId]) m.groups[t.groupId].collapsed = false;   // Chrome expands it
        }
        if (u.url) t.url = u.url;
        tmSave(m);
        if (u.url) fireT("onUpdated", id, { url: u.url }, { ...t });
        return { ...t };
      },
      remove: async (ids) => {
        const m = tm();
        const list = [].concat(ids);
        m.tabs = m.tabs.filter((x) => !list.includes(x.id));
        tmSave(m);
        window.__removed.push(...list);
        for (const id of list) fireT("onRemoved", id, { windowId: WIN, isWindowClosing: false });
      },
      group: async (o) => {
        const m = tm();
        let g = o.groupId;
        if (g == null) { g = ++m.nextGroup; m.groups[g] = { id: g, windowId: (o.createProperties && o.createProperties.windowId) ?? WIN, collapsed: false, title: "" }; }
        for (const id of o.tabIds) { const t = m.tabs.find((x) => x.id === id); if (t) t.groupId = g; }
        tmSave(m);
        for (const id of o.tabIds) fireT("onUpdated", id, { groupId: g }, {});
        return g;
      },
      ungroup: async (ids) => { const m = tm(); for (const id of [].concat(ids)) { const t = m.tabs.find((x) => x.id === id); if (t) t.groupId = -1; } tmSave(m); },
      getCurrent: async () => ({ id: 1, windowId: WIN, index: 0 }),
      onUpdated: tabsEv.onUpdated, onRemoved: tabsEv.onRemoved, onActivated: ev(), onAttached: ev(), onDetached: ev(),
    },
    tabGroups: {
      get: async (id) => { const m = tm(); if (!m.groups[id] || !m.tabs.some((t) => t.groupId === id)) throw new Error("No group with id: " + id); return { ...m.groups[id] }; },
      update: async (id, u) => {
        const m = tm();
        if (!m.groups[id]) throw new Error("No group with id: " + id);
        if (u.collapsed) window.__collapses.push(id);
        Object.assign(m.groups[id], u);
        tmSave(m);
        return { ...m.groups[id] };
      },
    },
    sidePanel: { open: async (o) => { window.__sidePanelOpened.push(o); } },
    // Page tools (P2 Q8): which tab a script was injected into; the page answers with its URL.
    scripting: {
      executeScript: async (inj) => {
        (window.__scripted = window.__scripted || []).push(inj.target.tabId);
        const t = tm().tabs.find((x) => x.id === inj.target.tabId);
        return [{ frameId: 0, result: { ok: true, text: "PAGE " + (t ? t.url : "?") } }];
      },
    },
    notifications: {
      onClicked: notifyClicked,
      create: async (id, o) => { window.__notes.push({ id, ...o }); return id; },
      clear: async () => true,
    },
    permissions: { contains: async () => false, request: async () => false, remove: async () => false },
    management: { getSelf: async () => ({ installType: "development" }) },
  };

  // --- the fake ACP agent ---------------------------------------------------------------------
  const acp = window.__acp = { log: [], hold: false, held: [], sessions: 0, lateUpdateFor: null, servers: {}, responses: {}, askOnPrompt: false, conn: null, nextId: 9100 };
  // The agent side of a browser tunnel: connect to a session's declared server, call a tool on it.
  acp.release = () => { for (const h of acp.held.splice(0)) acp.ws.reply(h.id, { stopReason: "end_turn" }); };
  // P2: a turn finishing in a conversation not on screen — one session's held prompts only.
  acp.releaseSession = (sid, text) => {
    const keep = [];
    for (const h of acp.held.splice(0)) {
      if (h.params.sessionId !== sid) { keep.push(h); continue; }
      if (text) acp.ws.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
      acp.ws.reply(h.id, { stopReason: "end_turn" });
    }
    acp.held.push(...keep);
  };
  acp.callTool = (connectionId, name, args) => {
    const id = acp.nextId++;
    acp.ws.emit({ jsonrpc: "2.0", id, method: "mcp/message", params: { connectionId, method: "tools/call", params: { name, arguments: args } } });
    return id;
  };
  class FakeWS {
    constructor(url) {
      this.url = url; this.readyState = 0;
      acp.ws = this;
      setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 5);
    }
    emit(o) { setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: JSON.stringify(o) }); }, 1); }
    reply(id, result) { this.emit({ jsonrpc: "2.0", id, result }); }
    send(data) {
      const m = JSON.parse(data);
      if (m.method === undefined) {                      // our answer to a server request (tunnel)
        acp.responses[m.id] = m;
        if (m.id === 9001 && m.result) { acp.conn = m.result.connectionId; acp.callTool(acp.conn, "katashiro.ask_user", { question: "Pick one?", options: ["A", "B"] }); }
        if (m.id === 9002 && m.result) acp.conn = m.result.connectionId;          // connectOnPrompt: just the tunnel
        return undefined;
      }
      acp.log.push(m);
      if ((m.method === "session/resume" || m.method === "session/new") && m.params.mcpServers[0]) acp.pendingServer = m.params.mcpServers[0].id;
      if (m.method === "session/resume" && m.params.mcpServers[0]) acp.servers[m.params.sessionId] = m.params.mcpServers[0].id;
      if (m.method === "initialize") return this.reply(m.id, { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } });
      if (m.method === "session/new") {
        const sid = "sess_" + (++acp.sessions);
        if (m.params.mcpServers[0]) acp.servers[sid] = m.params.mcpServers[0].id;
        return this.reply(m.id, { sessionId: sid });
      }
      if (m.method === "session/resume") return this.reply(m.id, {});
      if (m.method === "katashiro/ping") return this.emit({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } });
      if (m.method === "session/cancel") {
        acp.log.cancels = (acp.log.cancels || 0) + 1;
        const keep = [];
        for (const h of acp.held.splice(0)) { if (h.params.sessionId === m.params.sessionId) this.reply(h.id, { stopReason: "cancelled" }); else keep.push(h); }
        acp.held.push(...keep);
        return undefined;
      }
      if (m.method === "session/prompt") {
        const sid = m.params.sessionId;
        // openab on a full pool: dispatch.rs sends "⚠️ " + format_user_error(e) as chat text, then end_turn.
        if (acp.poolBusy) {
          this.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠️ **Service Busy**\nAll agent sessions are in use, please try again shortly." } } } });
          return this.reply(m.id, { stopReason: "end_turn" });
        }
        if (acp.lateUpdateFor) this.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: acp.lateUpdateFor, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "LATE CHUNK FROM ANOTHER SESSION" } } } });
        this.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "reply in " + sid } } } });
        if (acp.askOnPrompt) { acp.askOnPrompt = false; this.emit({ jsonrpc: "2.0", id: 9001, method: "mcp/connect", params: { acpId: acp.servers[sid] } }); }
        if (acp.connectOnPrompt) { acp.connectOnPrompt = false; acp.conn = null; this.emit({ jsonrpc: "2.0", id: 9002, method: "mcp/connect", params: { acpId: acp.servers[sid] } }); }
        if (acp.hold) { acp.held.push(m); return undefined; }
        return this.reply(m.id, { stopReason: "end_turn" });
      }
      return undefined;
    }
    close() { this.readyState = 3; }
  }
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
  window.WebSocket = FakeWS;
  window.confirm = () => true;
})();`;
