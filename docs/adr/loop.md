# ADR: `/loop` — a prompt sent to an open conversation on a schedule

- **Status:** Accepted 2026-12-01 (Brett; the design canvas "Katashiro Loop / 排程 設計草案", Q1–Q5 at 20:23 TPE)
- **Date:** 2026-12-01
- **Author:** Brett Chien (drafted by Jellyfish)
- **Related:** [multi-conversation](./multi-conversation.md) (open conversations, P2 background turns,
  P3 the connection outside the panel); [ACP connection ownership](./acp-connection-ownership.md);
  the ⚡ typed commands (`command-core.js`).

---

## 1. Context

Brett wants Katashiro to send a prompt again and again — "every 10 minutes, check the build and
tell me" — the way a Discord thread gets a broker usercron. None of the existing paths reach a
Katashiro conversation:

- **The broker's usercron** posts to a configured chat platform (Discord, Slack, …). A Katashiro
  conversation is an ACP session (`acp_<uuid>`), not a platform a cronjob can name.
- **Claude Code's own `/loop`** never leaves the panel: `parseCommand` refuses any `/word` that is
  not ours ("No such command"). Even sent, its schedule would live only inside one agent session,
  and the broker's pool evicts idle sessions.
- **The gateway pushing on its own**: the WebSocket is two-way, but openab has no way to start a
  turn nobody asked for, and the panel drops a `session/update` that arrives with no turn running
  (`conn.js`).

Discord can be written to by anyone with a token; Katashiro is a client in a browser with no
address of its own. So the schedule belongs in the client: when it is due, the panel sends a normal
`session/prompt`, exactly as if the user had pressed send. openab does not change.

## 2. Decision

### 2.1 Scope: one loop per conversation, open conversations only

A loop belongs to one conversation (one ACP session) and exists only while that conversation is
open in a panel's tab strip. Archiving (or deleting) the conversation removes its loop and alarm; a
loop cannot be set in a conversation that is not open. There is no global cap: at most 3
conversations are open (multi-conversation §3.3), and that is the cap.

### 2.2 The command

`/loop` is Katashiro's own typed command (`CommandCore.parseCommand` → `{ id: "loop", arg }`),
handled in the panel and never sent to the gateway. Like the other commands it is refused with
staged attachments or a ↩ quote; it needs no connection to set or stop.

| Typed | Does |
|---|---|
| `/loop 5m <prompt>` | send `<prompt>` now, then every 5 minutes (`s` / `m` / `h` / `d`; 1 minute to 1 day) |
| `/loop 5m --max 10 --until 18:00 <prompt>` | stop after 10 sends, or when the next send would be after 18:00 (local; tomorrow if already past) |
| `/loop` or `/loop list` | this conversation's loop: interval, next time, count, prompt |
| `/loop stop` | stop it (also the bar's **Stop**) |

The options come right after the interval, in any order; the prompt is the rest, line breaks kept.
Each send goes out as `[loop #3/10] <prompt>` (`#3` without `--max`), so the agent knows the turn
came from a schedule.

### 2.3 Who does what

| Layer | Holds | Where |
|---|---|---|
| Schedule | the loop: prompt, interval, `max`, `until`, `sent`, `fails`, `nextAt` | `chrome.storage.local`, `loop:<convId>` |
| Times and rules | parsing, next time, what an outcome does, texts | `src/core/loop-core.js` (pure, unit-tested) |
| Wake-up | one one-shot alarm per loop, `katashiro-loop:<convId>` | `chrome.alarms` |
| Send | the prompt into its conversation | service worker → panel → `session/prompt` |

The alarm is always a one-shot `when`, re-armed after each fire, never `periodInMinutes`: the next
time is computed by `LoopCore.afterFire`, so `--until`, failures and (later) cron and agent-paced
modes share one path. The panel arms the first alarm when the loop starts; after that the
**service worker owns it**: on `onAlarm` it reads the loop (under the Web Lock
`katashiro-loop:<convId>`, shared with the panel's start / stop), drops it if the conversation is
archived or gone, asks the panels with a runtime message, counts the outcome, and stores the loop
with its next alarm — or removes it and tells the panel why it ended. On install, update and browser
start it reconciles: every stored loop has its alarm, no alarm is left without a loop.

### 2.4 When a fire comes

| State | What happens |
|---|---|
| the conversation is idle in an open panel, its agent connected | sent (`sent` +1, failure streak reset) |
| a turn is running, a message is queued, or a ⚡ command holds it | **skipped** — never queued behind it, not counted |
| its agent is not connected, or was removed | a failure; **3 in a row stop the loop** with a line in the conversation |
| no open panel holds it (the panel is closed, or the browser window is) | **skipped silently** — no notification, nothing made up later |
| it was archived or deleted | the loop is removed |

Only the panel holding the conversation answers the fire (`{ outcome }`); every other panel stays
silent, so its answer cannot win `sendMessage`'s race. No answer at all is `absent`.

"Open panel" means the side panel of the conversation's window is open — not focused: another
tab, another window or a minimised window still sends (the panel is per window and the socket stays
up). A conversation that is open but not on screen sends as a P2 background turn.

### 2.5 Ending

A loop ends when it reaches `--max`, when its next send would be after `--until`, after 3 failed
sends in a row, on `/loop stop` or the bar's Stop, or when its conversation is archived. Fires
missed while the computer slept are not made up: Chrome fires a missed alarm once on wake, and the
next one is scheduled an interval after that.

### 2.6 UI

- 🔁 on the conversation's tab, beside its ❓ / ⏳ / ● mark.
- A bar above the input for the conversation on screen: `🔁 every 5 min · next 20:15 · 3/10 sent ·
  until 18:00`, the prompt as its tooltip, and **Stop**.
- A send is an ordinary user message in the chat and in its history (so `chat_history` and a
  resumed agent see what the panel shows), recognisable by its `[loop #n]` prefix.
- Setting a loop where one exists asks on a Katashiro card (**Replace** / **Keep**).

### 2.7 The agent's tools (added 2026-12-01)

The agent can set the same loop in **its own** conversation, so "check the build every 10 minutes
until it is green" needs no typing from the user (Brett, 2026-12-01 21:50 TPE):

| Tool | Does |
|---|---|
| `katashiro.loop_set({ every, prompt, max?, until? })` | sets (or replaces) the calling conversation's loop, **at once — no confirm card** (2026-12-15, below) |
| `katashiro.loop_status()` | the calling conversation's loop, or `{ loop: null }` |
| `katashiro.loop_stop()` | stops it, whoever set it; no card |

- Same limits and parsing as `/loop` (`LoopCore.startFromParts`): `every` is `"10m"`-style, 1 minute
  to 1 day; `until` is `"HH:MM"` local.
- The first send is **one interval after the call**, not now: the agent's own turn is still
  running, so a send now would only be skipped as busy. An `until` that comes before that first
  send is an error: the loop never sends past it.
- **No confirm card** (Brett, 2026-12-15: "we don't need consent for loop setup"). As first built
  (2026-12-01) a 🔒 card asked every time, like `canvas_delete` / `canvas_move`, because each send is
  an unattended turn on the user's quota. Dropped because the user asks for the loop in words in the
  same conversation, and a loop is cheap to undo: the chat gets a line (`🔁 <agent> set a loop —
  every 10 min · …`, naming the old loop's schedule and prompt when it replaces one), the tab gets 🔁, the bar shows
  it with **Stop**, and `max` / `until` / three disconnected sends end it on their own. Unlike a
  deleted canvas, nothing is lost. The result's `replaced` tells the agent when it replaced one.
- Not page actions: act mode does not gate them, and they work in a background conversation (they
  show nothing outside the conversation and take no tab).

### 2.8 `chrome.alarms` facts this relies on

Checked against developer.chrome.com/docs/extensions/reference/api/alarms (2026-11-29):

- `onAlarm` wakes the service worker.
- A missed alarm fires when the device wakes; a repeating one at most once.
- Alarms persist across browser restarts (`persistAcrossSessions`, Chrome 150+, default true);
  older versions clear them on an extension update — hence the reconcile.
- Chrome limits alarms to about once a second and may delay them; Katashiro's own floor is 1 minute.
- No cron syntax, and an alarm does not wake a sleeping device.

## 3. Decisions (Q1–Q5)

1. **Shortest interval?** 1 minute, not configurable in P1. Anything denser (waiting on a build)
   belongs in a broker goal-cron, not in the browser.
2. **Loops per conversation?** One. A typed `/loop` replaces the old one after a yes on a card;
   the agent's `loop_set` replaces it at once (§2.7).
3. **The broker pool (3, shared with Discord and usercron)?** Per conversation and open
   conversations only (§2.1); no global cap. Three looping conversations can fill the pool; a send
   that meets "pool exhausted" is the ordinary turn error with 重試.
4. **The panel closed?** Skipped silently, no notification (§2.4). A service-worker-owned
   connection that sends anyway is *not* done: it would send to a session that is not open. Running
   with the panel closed comes only with multi-conversation P3 (the connection in an offscreen
   document), when "open" stretches to cover it.
5. **Do sends go into the history?** Yes, as user messages with their `[loop #n]` prefix.
6. **Does the agent's `loop_set` ask every time?** First yes, a 🔒 card on each call; since 2026-12-15 **no**:
   it is set at once and announced in the chat (§2.7). Stopping never asks.

## 4. Phases

| Phase | Scope |
|---|---|
| **P1** (this ADR's first PR) | `/loop <interval> [--max] [--until] <prompt>`, `/loop`, `/loop stop`; `loop-core.js`; the alarm in the service worker; sends only to an open, idle conversation in an open panel; 🔁 and the bar; archive removes |
| P1b | the agent's tools `loop_set` / `loop_status` / `loop_stop` (§2.7) |
| P2 | cron schedules (`/loop cron "0 9 * * 1-5" …`, time zone); agent-paced mode — `/loop <prompt>` with no interval, the agent calling `katashiro.loop_next({ delaySeconds })` after each turn, ending when it does not; a `LOOP_DONE` sentinel in a reply ending the loop |
| P3 | sends with the panel closed, with multi-conversation P3 |

## 5. Not covered

- **The browser closed.** Nothing runs; a schedule that must never miss stays a broker usercron
  (to Discord).
- **A pool-busy streak.** A send the gateway refuses with "pool exhausted" is not seen by the
  service worker (it counted the send); the conversation shows the error with 重試 as for any turn.
