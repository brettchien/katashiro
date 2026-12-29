# ADR: the agent acts on its working tab, not on whatever tab is in front

- **Status:** Accepted 2026-12-29 (Brett chose option C at 15:29 TPE in the Katashiro chat with Jellyfish; Q-C1/Q-C2 at 15:35)
- **Date:** 2026-12-29
- **Author:** Brett Chien (drafted by Jellyfish)
- **Supersedes:** [multi-conversation](./multi-conversation.md) §4.3 **Q6** ("switch to the working tab when the user sends")
- **Related:** multi-conversation §4.3 (working tab), §5 / Q8 (background conversations);
  [page-send-to-agent](./page-send-to-agent.md) (💬 Ask agent sets the working tab); the ⚡ typed commands (`command-core.js`).

---

## 1. Context

Brett keeps typing "switch to that tab" at the agent. Two causes:

1. **The tool target is coupled to the tab in front.** In the conversation on screen, every page
   tool acts on the active tab of the panel's window (`activeTab()` in `browser-mcp.js`). To keep the
   agent on the page it was working on, Q6 activates the working tab at each send
   (`switchToWorkingTab`, `composer-ui.js`). If the user browses to another tab and sends, they are
   pulled back. If they wanted the agent on the new tab, they now have to ask it to `switch_tab`.
2. **The agent cannot see which tab the user means.** A prompt carries only text and images
   (`Composer.promptBlocks`). The agent lists `tabs`, guesses, and `switch_tab`s. It may guess
   wrong, and it may switch on its own between turns.

A conversation that is **not** on screen already works the other way (P2, Q8). Its page tools act on
its working tab **by id** (`backgroundTabFor`) and bring nothing forward. That model is already in
use and works.

## 2. Options considered

| | A. Follow the user | B. Only `/tab` moves it | **C. Decouple (chosen)** |
|---|---|---|---|
| What changes the working tab | the tab in front at each send | `/tab`; the rest as today (Q6 kept) | explicit acts only (§3.3) |
| Pulled back at send | no | yes | **no** |
| Risk of acting on the wrong page | **high**: a stray send while on mail types into mail | low | low |
| Fits Q8 (own group only) | breaks: sending from conversation A while on B's tab | yes | yes |
| Size | small | small | larger (tool targeting, Q6, docs) |

A only moves the fight over the front tab to the user. B is safe, but the pull-back stays. **C**
separates "where the agent acts" from "what the user looks at", the same way background
conversations already work.

## 3. Decision

### 3.1 Target: page tools act on the working tab by id

For the conversation on screen, a page tool (anything not `sessionScope`) resolves its tab like this:

1. the conversation's **working tab** (`resolveWorkingTab`, re-validated as today), if it is in the
   panel's window and scriptable (or Katashiro's own canvas tab for `ownCanvas` tools);
   A working tab in the panel's window is the target **even when the tool cannot run there** (a DOM
   tool on a canvas, a `chrome://` page): the call is refused with its usual reason, never redirected
   to the tab in front, so a write cannot land on the page the user happens to be viewing.
2. only when there is no working tab (or it is in another window), the **active tab of the panel's window**, as today. After the call it becomes the working
   tab (`onTabUsed`), so a fresh conversation behaves exactly as before.

The tab is **not** activated. Act mode still gates writes. A write to a working tab the user is not
looking at is allowed: that is the point of C. Every action already shows its tool line in the chat
and returns a fresh snapshot.
Background conversations (Q8, `backgroundTabFor`) are unchanged.

### 3.2 Q6 is removed

Sending no longer activates the working tab. `switchToWorkingTab` is no longer called on send.
`switch_tab {tab: "working"}` (agent) and the 🔗 line (§3.4, a click) still bring it forward on purpose.

### 3.3 What changes the working tab

| Act | Who | Result |
|---|---|---|
| `/tab` | user | the active tab of the panel's window (an http(s) page or our canvas tab); since the follow-up below, picked from the picker, where it is pre-selected |
| `/tab <words>` | user | a pick menu of the panel window's tabs whose title or URL matches; Enter picks |
| 💬 Ask agent on a page / canvas push | user | that tab (as today, page-send-to-agent §2.4, multi-conversation §4.3) |
| `new_tab` / `switch_tab` | agent | that tab (as today) |
| a page tool falls back to the front tab (§3.1 step 2) | — | that tab |

`/tab` is a panel command like `/loop`: no agent turn, and it works while a reply is running. The
new target applies from the next tool call. A tab in **another open conversation's group** is refused
("that tab belongs to conversation X"), as Q8 would refuse it there. `chrome://`, blank and
other-extension tabs are refused with the reason.

**2026-12-29 follow-up** (Brett: "integrate /tab with the reset/compact/cancel menu … arrow keys to
select and Enter to select"): `/tab` became a **picker** in the ⚡ menu's UI. The ⚡ menu gains
**Switch tab** (key `t`, words `tab` / `tabs`), which opens it. Typing `/tab ` (the space) opens it
before Enter, and the words after it filter live (`tabMatches`). `/tab` + Enter opens it too, with the
active tab first and pre-selected, so Enter Enter keeps the old direct pick (it no longer picks without
showing the list). It lists every pickable tab of the panel's window (no 9 cap, it scrolls; 1–9 on the
first nine, digits being filter text once words are typed), marks the current working tab 🔗, and
leaves refused tabs out, saying why when none is left. ↑/↓ wrap, Enter / Tab / a click pick, Esc
closes; a pick is re-checked as before (`setWorkingTabByUser`). Same change: a successful `/reset`
and a failed resume that falls back to `session/new` forget the sent tab block, so the fresh session
gets `[katashiro] working tab` on its next send (Orca, #243 review).

### 3.4 The 🔗 line: the target, synced to the agent and shown to the user

- **Shown** (Brett 15:28: "show"): a system line in the conversation,
  `🔗 working tab：<title> — <host/path>`, written when the working tab changes by a user act (`/tab`,
  💬) or a fallback. When the agent itself moves it (`new_tab` / `switch_tab`), its own tool line
  already says so, and no extra line is written. A click on the 🔗 line activates that tab (it does
  not change it).
- **Sent**: at each user send, if the working tab (id, URL or title) changed since the last prompt
  this conversation sent, or the tab in front of the user differs from it, one text block goes
  **before** the user's text:
  ```
  [katashiro] working tab: "<title>" <url>
  [katashiro] user is viewing: "<title>" <url>      ← only when different
  ```
  If nothing changed, nothing is added (no tokens spent on repeats). The block is in the prompt
  only, not repeated in the user's bubble (the 🔗 line already shows it). Titles and URLs are
  truncated (title ≤ 80 chars; URL without query/fragment, ≤ 200 chars). A URL with credentials or
  tokens in its query is never sent whole.
- **Tool descriptions**: "the active tab" → "this conversation's working tab (named in the
  `[katashiro] working tab` line)". `switch_tab` / `tabs` say: page tools already act on the working
  tab; do not switch unless the user asks, or the page you need is elsewhere. If the user means the
  tab they are viewing, ask them to `/tab` (or `switch_tab` to it when they clearly asked).

### 3.5 Screenshot: the one tool that needs the tab in front

`captureVisibleTab` can only capture what is on screen. When the working tab is not the active tab
of the panel's window, `screenshot` activates it, captures, and **leaves it in front**. The user then
sees what the agent looked at, with no flicker of switching back. A 🔗 line says
`截圖：切到 working tab`. (Q-C2: Brett 15:35, leave it in front.)

## 4. Consequences

- **Good:** the user browses freely during and between turns. The agent's target is explicit, shown,
  and synced, so it no longer guesses or switches on its own. Q8 and background turns are untouched.
- **Background-tab throttling:** a hidden tab's timers are throttled (≥1 s; heavier after minutes
  hidden), and `wait_for` polls in-page every 100 ms. Plan: move `wait_for`'s polling to the
  extension side (re-inject a check each tick) so a hidden page cannot slow it. Pages that act only
  with focus (rare) may need the user to `/tab` + look, or `switch_tab`.
- **User can't watch** an action on a hidden tab. The tool lines and snapshots stand in. A click on
  the 🔗 line shows the tab.
- **Docs:** multi-conversation §4.3 Q6 is marked superseded, linking here. The agent skills that say
  "the active tab" (`katashiro-web-task`, `katashiro-point-at`) get the working-tab wording.

## 5. Implementation sketch (pure parts in `src/core`, unit-tested)

1. `CanvasTabs.pageToolTarget({ working, active, panelWindowId, ownCanvasTool })` → `{ tab, fallback }` (§3.1).
2. `browser-mcp.js` dispatch: on-screen path uses `deps.pageTarget()` (host) instead of `activeTab()`; `screenshot` activates first (§3.5).
3. `CommandCore.parseCommand`: `/tab` and `/tab <words>`; pick menu reuses the ⚡ menu UI; refusal texts.
4. `ConvCore.tabContextBlock({ working, viewing, lastSent })` → the text block or null (§3.4), plus the `lastSent` state per conversation (memory only).
5. Remove the send-time `switchToWorkingTab` call; add the 🔗 line renderer and its click.
6. `wait_for`: extension-side polling.
7. Tool descriptions + the two skills.

## 6. Decided questions

- **Q-C1:** `/tab` with no args while the user is on our canvas tab picks it (for `ownCanvas` tools and the canvas tools). **Yes**, Brett 15:35.
- **Q-C2:** Screenshot leaves the working tab in front, no switch back. **Yes**, Brett 15:35.
