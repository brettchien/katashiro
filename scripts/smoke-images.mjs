#!/usr/bin/env node
// smoke-images.mjs — images on a canvas (ADR docs/adr/canvas.md §3.12) in the real canvas frame, under
// the real sandbox CSP. Needs a Chrome, so it is not part of `node --test`:
//
//   npm ci && npm run chrome     # once
//   node scripts/smoke-images.mjs [screenshot.png]      # or `npm run smoke -- images`
//
// (CHROME / PUPPETEER_CORE override the Chrome and puppeteer-core it uses: see scripts/lib/smoke-env.mjs.)
//
// The host page plays canvas.html: it sends render{images} with the data: URL of each image canvas the
// text names (here a 1920×1200 PNG chart drawn in the host page). Checks:
//   - slides: a slide that is only `![chart](canvas:cv_…)` shows the PNG as a reveal .r-stretch,
//     filling the slide's width or height (aspect kept), with no raw markdown text anywhere;
//   - a slide with a heading above the image: the image fits the room left, inside the slide;
//   - a base64 SVG data: URL renders as an <img> with its natural size;
//   - a ref the host did not resolve (another conversation's / missing / not an image): the image is
//     hidden and a .ks-image-missing note takes its place, no raw text;
//   - a markdown canvas: the image fills the column (never wider), in the dark and the light theme;
//   - the PDF layout (?print-pdf, as the PDF button mounts it): the image is on its page, full size;
//   - no CSP violation.
// Screenshots (default /tmp/ks-shots/images.png): the deck, -doc.png, -print.png; and images.pdf.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./lib/smoke-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOT = process.argv[2] || "/tmp/ks-shots/images.png";
fs.mkdirSync(path.dirname(SHOT), { recursive: true });

const CHART = "cv_0123456789ab";
const GONE = "cv_ffffffffffff";
const SVG = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#2563eb"/><circle cx="200" cy="100" r="60" fill="#fbbf24"/></svg>').toString("base64")}`;
const SLIDES = `![chart](canvas:${CHART})

---

## Cost vs quality

![chart](canvas:${CHART})

---

## Inline SVG

![svg](${SVG})

---

## Missing

![gone](canvas:${GONE})
`;
const DOC = `# Report

Some text above the chart.

![chart](canvas:${CHART})

And below it.
`;

const sandboxCsp = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).content_security_policy.sandbox;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const FRAMES = { s: "nonce0", d: "nonce1", p: "nonce2" };
const HOST = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<iframe id="s" sandbox="allow-scripts allow-modals" src="/canvas-frame.html#nonce0" style="width:1280px;height:800px;border:0;display:block"></iframe>
<iframe id="d" sandbox="allow-scripts allow-modals" src="/canvas-frame.html#nonce1" style="width:1000px;height:900px;border:0;display:block"></iframe>
<iframe id="p" sandbox="allow-scripts allow-modals" src="/canvas-frame.html?print-pdf#nonce2" style="width:1280px;height:800px;border:0;display:block"></iframe>
<script>
  const NONCE = ${JSON.stringify(FRAMES)};
  window.__msgs = [];
  addEventListener("message", (e) => { if (e.data && Object.values(NONCE).includes(e.data.nonce)) __msgs.push(e.data); });
  window.__send = (msg, id) => document.getElementById(id).contentWindow.postMessage({ ...msg, nonce: NONCE[id] }, "*");
  // A 1920×1200 PNG chart, as an image canvas would hold it.
  window.__chart = () => {
    const c = document.createElement("canvas");
    c.width = 1920; c.height = 1200;
    const g = c.getContext("2d");
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, 1920, 1200);
    g.strokeStyle = "#111827"; g.lineWidth = 6; g.strokeRect(120, 80, 1680, 1000);
    const pts = [[200, 1000], [600, 700], [900, 760], [1300, 400], [1700, 160]];
    g.strokeStyle = "#2563eb"; g.lineWidth = 10; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
    g.fillStyle = "#dc2626"; for (const [x, y] of pts) { g.beginPath(); g.arc(x, y, 24, 0, 7); g.fill(); }
    g.fillStyle = "#111827"; g.font = "bold 72px sans-serif"; g.fillText("cost vs quality", 700, 180);
    return c.toDataURL("image/png");
  };
</script>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__host.html") { res.writeHead(200, { "content-type": "text/html" }); res.end(HOST); return; }
  const file = path.join(ROOT, path.normalize(decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  const headers = { "content-type": TYPES[path.extname(file)] || "application/octet-stream" };
  if (url.pathname === "/canvas-frame.html") headers["content-security-policy"] = sandboxCsp;
  res.writeHead(200, headers);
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
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(() => {
    window.__ksViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__ksViolations.push({ directive: e.effectiveDirective || e.violatedDirective, blockedURI: e.blockedURI, sourceFile: e.sourceFile });
    });
  });
  page.on("pageerror", (e) => fail(`page error: ${e.message}`));
  await page.goto(`${origin}/__host.html`, { waitUntil: "load" });
  const msgs = () => page.evaluate(() => window.__msgs);
  const waitFor = async (pred, what, ms = 30000) => {
    const end = Date.now() + ms;
    for (;;) {
      const found = (await msgs()).find(pred);
      if (found) return found;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(50);
    }
  };
  const send = (m, id) => page.evaluate((x, i) => __send(x, i), m, id);
  for (const [id, n] of Object.entries(FRAMES)) await waitFor((m) => m.type === "ready" && m.nonce === n, `${id} ready`);
  const frameOf = (id) => page.frames().find((f) => f.url().endsWith(`#${FRAMES[id]}`));
  const chart = await page.evaluate(() => __chart());
  const images = { [CHART]: chart };

  // --- slides -----------------------------------------------------------------------------------
  const s = frameOf("s");
  await send({ type: "render", kind: "slides", version: 1, seq: 1, content: SLIDES, images }, "s");
  await waitFor((m) => m.type === "rendered" && m.nonce === FRAMES.s, "slides rendered");
  await sleep(600);                                       // reveal's layout and transition
  const deck = await s.evaluate(() => {
    const secs = Array.from(document.querySelectorAll(".reveal .slides > section"));
    const box = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
    const img = (i) => secs[i] && secs[i].querySelector("img");
    return {
      count: secs.length,
      raw: document.querySelector(".reveal").textContent.includes("]("),
      s1: { cls: img(0) && img(0).className, src: !!(img(0) && img(0).src.startsWith("data:image/png")), nat: img(0) && [img(0).naturalWidth, img(0).naturalHeight], img: img(0) && { w: parseFloat(img(0).style.width), h: parseFloat(img(0).style.height) }, lines: img(0) && img(0).getAttribute("data-line-start") },
      slide: { w: Reveal.getConfig().width, h: Reveal.getConfig().height },
      s2: { img: img(1) && { w: parseFloat(img(1).style.width), h: parseFloat(img(1).style.height) }, h2: secs[1] && box(secs[1].querySelector("h2")) },
      s3: { nat: img(2) && [img(2).naturalWidth, img(2).naturalHeight], cls: img(2) && img(2).className },
      s4: { hidden: img(3) && img(3).hidden, note: (secs[3] && secs[3].querySelector(".ks-image-missing") || {}).textContent || null },
    };
  });
  check(deck.count === 4, "slides: four slides", deck.count);
  check(!deck.raw, "slides: no raw markdown image text", deck.raw);
  check(deck.s1.src && /\bks-canvas-image\b/.test(deck.s1.cls) && /\br-stretch\b/.test(deck.s1.cls), "slide 1: the canvas ref is the PNG, stretched", deck.s1);
  check(deck.s1.nat && deck.s1.nat[0] === 1920 && deck.s1.nat[1] === 1200, "slide 1: 1920×1200 natural size", deck.s1.nat);
  const fill = deck.s1.img && Math.max(deck.s1.img.w / deck.slide.w, deck.s1.img.h / deck.slide.h);
  check(fill >= 0.9 && deck.s1.img.w <= deck.slide.w && deck.s1.img.h <= deck.slide.h, "slide 1: the image fills the slide (width or height), inside it", { ...deck.s1.img, slide: deck.slide });
  check(Math.abs(deck.s1.img.w / deck.s1.img.h - 1.6) < 0.01, "slide 1: aspect ratio kept", deck.s1.img);
  check(deck.s1.lines === "0", "slide 1: the image keeps its paragraph's source lines", deck.s1.lines);
  check(deck.s2.img && deck.s2.img.h + deck.s2.h2.h <= deck.slide.h && deck.s2.img.h > 0.6 * deck.slide.h, "slide 2: under a heading, the image fits the room left", deck.s2);
  check(deck.s3.nat && deck.s3.nat[0] === 400 && deck.s3.nat[1] === 200, "slide 3: SVG data: URL shown as an image", deck.s3);
  check(deck.s4.hidden === true && /cv_ffffffffffff/.test(deck.s4.note || ""), "slide 4: an unresolved ref is a note, not text", deck.s4);
  await (await page.$("#s")).screenshot({ path: SHOT });
  ok(`screenshot ${SHOT}`);

  // --- markdown document, dark then light ---------------------------------------------------------
  const d = frameOf("d");
  await send({ type: "render", kind: "markdown", version: 1, seq: 1, content: DOC, images }, "d");
  await waitFor((m) => m.type === "rendered" && m.nonce === FRAMES.d, "doc rendered");
  const docShape = () => d.evaluate(() => {
    const img = document.querySelector("#doc img");
    const col = document.getElementById("doc").getBoundingClientRect().width;
    const r = img.getBoundingClientRect();
    return { src: img.src.startsWith("data:image/png"), w: Math.round(r.width), h: Math.round(r.height), col: Math.round(col), theme: document.documentElement.dataset.ksTheme, raw: document.getElementById("doc").textContent.includes("](") };
  });
  const dark = await docShape();
  check(dark.src && !dark.raw && dark.w <= dark.col && dark.w > 0.8 * dark.col - 80 && Math.abs(dark.w / dark.h - 1.6) < 0.02, "doc (dark): the image fits the column, aspect kept", dark);
  await send({ type: "theme", value: "light" }, "d");
  await sleep(300);
  const light = await docShape();
  check(light.theme === "light" && light.src && light.w <= light.col, "doc (light): same image, same fit", light);
  await (await page.$("#d")).screenshot({ path: SHOT.replace(/\.png$/, "-doc.png") });

  // An agent write is normalized by the editor (§3.5): the refs and the SVG URL must come back as written.
  const NORM = `${DOC}\n![svg](${SVG})\n`;
  await send({ type: "render", kind: "markdown", version: 2, seq: 2, content: NORM, normalizeText: NORM, images }, "d");
  const norm = await waitFor((m) => m.type === "rendered" && m.nonce === FRAMES.d && m.seq === 2, "doc normalized");
  const kept = typeof norm.normalized === "string" ? norm.normalized : NORM;     // none: the text stays as written
  console.log(`     (${norm.normalized === undefined ? "kept as written: a normalization lost something, or failed" : "normalized by the editor"})`);
  check(kept.includes(`](canvas:${CHART})`) && kept.includes(`](${SVG})`), "normalization keeps the canvas: ref and the SVG URL", norm.normalized === undefined ? "(not normalized)" : kept);

  // --- the PDF layout ----------------------------------------------------------------------------
  const p = frameOf("p");
  await page.$eval("#p", (el) => el.scrollIntoView());   // reveal's print layout waits on rAF: off screen it never runs
  await send({ type: "render", kind: "slides", version: 1, seq: 1, content: SLIDES, images }, "p");
  await waitFor((m) => m.type === "rendered" && m.nonce === FRAMES.p, "print deck rendered");
  await p.waitForSelector(".reveal .pdf-page", { timeout: 10000 }).catch(() => {});
  await sleep(300);
  const printed = await p.evaluate(() => {
    const pages = document.querySelectorAll(".reveal .pdf-page");
    const img = pages[0] && pages[0].querySelector("img");
    return { pages: pages.length, src: !!(img && img.src.startsWith("data:image/png")), w: img && Math.round(img.getBoundingClientRect().width), h: img && Math.round(img.getBoundingClientRect().height), raw: document.querySelector(".reveal").textContent.includes("](") };
  });
  check(printed.pages === 4 && printed.src && !printed.raw && printed.w > 900, "PDF layout: the image is on page 1, full size", printed);
  await (await page.$("#p")).screenshot({ path: SHOT.replace(/\.png$/, "-print.png") });
  await page.pdf({ path: SHOT.replace(/\.png$/, ".pdf"), printBackground: true });
  ok(`pdf ${SHOT.replace(/\.png$/, ".pdf")}`);

  const violations = [];
  for (const f of page.frames()) violations.push(...(await f.evaluate(() => window.__ksViolations || [])));
  check(violations.length === 0, "no CSP violation", violations);
} catch (e) {
  fail(e.stack || String(e));
} finally {
  await browser.close();
  server.close();
}
if (failures.length) { console.log(`\n${failures.length} failure(s)`); process.exit(1); }
console.log("\nall images checks passed");
