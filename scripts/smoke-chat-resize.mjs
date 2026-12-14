#!/usr/bin/env node
// smoke-chat-resize.mjs — the chat view keeps its place when the side panel changes size, in the real
// sidepanel.html + sidepanel.js (stub chrome.* and fake agent: lib/panel-stub.mjs). Needs a Chrome, so it
// is not part of `node --test`:
//
//   npm ci && npm run chrome     # once
//   node scripts/smoke-chat-resize.mjs      # or `npm run smoke -- chat-resize`
//
// (CHROME / PUPPETEER_CORE override the Chrome and puppeteer-core it uses: see scripts/lib/smoke-env.mjs.)
//
// A conversation of 120 messages (long markdown replies, so they re-wrap a lot). Checks:
//   - following the latest: dragging the panel's width narrower, wider, back, and the height down to
//     1 px and up again, all stay at the bottom and keep following (before the fix, narrowing let
//     Chrome's scroll anchoring move the bottom away and the scroll it made switched following off);
//   - reading an older message: the same drags keep that message at the top of the view;
//   - switching conversations: one left while reading an older message, then the panel resized while
//     it is hidden, comes back on that message (not on its old scrollTop, which is elsewhere by then);
//   - Settings: reading an older message, Settings opened, the panel resized, chat again → same message;
//     and a switch away while Settings is open (a notification, a canvas) → switching back, same message.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./lib/smoke-env.mjs";
import { STUB } from "./lib/panel-stub.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const INJECT = '<script src="vendor/markdown-it.iife.js">';
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__stub.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end(STUB); return; }
  const file = path.join(ROOT, path.normalize(decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  if (url.pathname === "/sidepanel.html") { res.end(fs.readFileSync(file, "utf8").replace(INJECT, `<script src="__stub.js"></script>${INJECT}`)); return; }
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await launch();
const failures = [];
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok   ${msg}`);
const check = (cond, msg, got) => (cond ? ok(msg) : fail(`${msg}: ${JSON.stringify(got)}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const now = Date.now();
  const reply = (i) => `## Reply ${i}\n\n${"Some text that wraps across the width of the panel. ".repeat(4 + (i * 5) % 30)}\n\n\`\`\`js\nconst x${i} = ${i};\n\`\`\`\n\n- one\n- two`;
  const messages = Array.from({ length: 120 }, (_, i) => ({
    kind: i % 2 ? "received" : "sent", text: i % 2 ? reply(i) : `question ${i}`, timestamp: now - (200 - i) * 60000,
    senderName: i % 2 ? "Orca" : "You", senderId: i % 2 ? "ws://fake/acp" : "me",
  }));
  const seed = await browser.newPage();
  await seed.goto(`${origin}/manifest.json`);
  await seed.evaluate((e) => { localStorage.clear(); for (const [k, v] of Object.entries(e)) localStorage.setItem("ls:" + k, JSON.stringify(v)); },
    { "__live": [1], "history:1": { conversationId: "c_000000000001", sessions: { "ws://fake/acp": "sess_old1" }, messages, savedAt: now } });
  await seed.close();

  const page = await browser.newPage();
  await page.setViewport({ width: 420, height: 800 });
  page.on("pageerror", (e) => fail(`page error: ${e.message}`));
  await page.goto(`${origin}/sidepanel.html?win=1`, { waitUntil: "load" });
  const until = async (fn, what, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await page.evaluate(fn)) return;
      if (Date.now() > end) throw new Error(`timed out: ${what}`);
      await sleep(50);
    }
  };
  await until(() => { const l = Array.from(document.querySelectorAll(".conv-messages")).find((e) => !e.hidden); return l && l.children.length >= 120; }, "the conversation replayed");
  await sleep(300);

  // Where the view is: following or not, the index of the row at its top, and the distance to the bottom.
  const where = () => page.evaluate(() => {
    const L = document.getElementById("messages-list");
    const list = Array.from(document.querySelectorAll(".conv-messages")).find((e) => !e.hidden);
    const top = L.getBoundingClientRect().top;
    return {
      stick: stickToBottom,
      first: Array.from(list.children).findIndex((m) => m.getBoundingClientRect().bottom > top + 1),
      fromBottom: Math.round(L.scrollHeight - L.scrollTop - L.clientHeight),
    };
  });
  // A drag of the panel's edge: many small width steps, a frame apart.
  const drag = async (from, to, height = 800) => {
    for (let k = 1; k <= 25; k++) { await page.setViewport({ width: Math.round(from + (to - from) * k / 25), height }); await sleep(16); }
    await sleep(250);
  };
  const size = async (width, height) => { await page.setViewport({ width, height }); await sleep(150); };

  // --- following the latest --------------------------------------------------------------------
  let w = await where();
  check(w.stick && w.fromBottom === 0, "loaded at the bottom, following", w);
  for (const [from, to] of [[420, 300], [300, 600], [600, 420]]) {
    await drag(from, to);
    w = await where();
    check(w.stick && w.fromBottom <= 1, `following: width ${from}→${to} stays at the bottom`, w);
  }
  await size(420, 1); await size(420, 800);
  w = await where();
  check(w.stick && w.fromBottom <= 1, "following: height 1→800 stays at the bottom", w);

  // --- reading an older message ------------------------------------------------------------------
  await page.evaluate(() => Array.from(document.querySelectorAll(".conv-messages")).find((e) => !e.hidden).children[100].scrollIntoView());
  await sleep(250);
  w = await where();
  check(!w.stick && w.first === 100, "reading: row 100 at the top, not following", w);
  for (const [from, to] of [[420, 300], [300, 600], [600, 420]]) {
    await drag(from, to);
    w = await where();
    check(!w.stick && w.first === 100, `reading: width ${from}→${to} keeps row 100 at the top`, w);
  }

  // --- Settings over a chat that is reading an older message --------------------------------------
  await page.evaluate(() => switchView("settings"));
  await drag(420, 300);
  await page.evaluate(() => switchView("chat"));
  await sleep(600);                                      // past .view's fadeIn: a drag during it can land a row or two off
  w = await where();
  check(!w.stick && w.first === 100, "Settings, resize, back to chat: still on row 100", w);
  await drag(300, 420);

  // --- a conversation hidden while the panel is resized --------------------------------------------
  await page.click(".conv-tab-new");
  await until(() => document.querySelectorAll(".conv-tab").length === 2, "a second conversation");
  await drag(420, 280);
  await page.evaluate(() => document.querySelectorAll(".conv-tab")[0].click());
  await sleep(250);
  w = await where();
  check(!w.stick && w.first === 100, "switching back after a resize: still on row 100", w);

  // --- switched away while Settings is open (nothing measures there, scrollTop reads 0) ------------
  await page.evaluate(() => switchView("settings"));
  await page.evaluate(() => switchConversation(Array.from(convs.keys()).find((k) => k !== conversationId)));
  await sleep(150);
  await page.evaluate(() => switchView("chat"));
  await page.evaluate(() => document.querySelectorAll(".conv-tab")[0].click());
  await sleep(250);
  w = await where();
  check(!w.stick && w.first === 100, "switched away under Settings, back: still on row 100", w);
} catch (e) {
  fail(e.stack || String(e));
} finally {
  await browser.close();
  server.close();
}
if (failures.length) { console.log(`\n${failures.length} failure(s)`); process.exit(1); }
console.log("\nall chat-resize checks passed");
