---
name: katashiro-loop
description: Check something again and again in a Katashiro conversation — set a loop with katashiro.loop_set so Katashiro sends you a prompt every few minutes, do one short check on each "[loop #n]" turn, and stop it with katashiro.loop_stop as soon as the job is done. Use when you are chatting through Katashiro and the user asks you to watch, poll, re-check or wait for something (a build, a deploy, a PR, a page that changes), or to do something on an interval; and whenever a user message has a line starting with "[loop #n]". Use this instead of Claude Code's own /loop, CronCreate or ScheduleWakeup in a Katashiro chat. Keywords — loop, every 10 minutes, check again later, keep an eye on, watch, poll, wait until it is green, remind me in 30 minutes, interval, 每隔, 每 10 分鐘, 定時, 盯著, 等它好了告訴我, 幫我看著, 輪詢, katashiro loop.
---

# katashiro-loop

`katashiro.loop_set` makes Katashiro send you a prompt again and again in **this** conversation:
every send is a user message `[loop #n] <prompt>` and starts a new turn of yours. That turns "tell
me when the build is green" into a job you finish on your own, without the user typing again.

## Which scheduler

In a Katashiro chat, use the Katashiro loop — not your own:

- **Not Claude Code's `/loop`, `CronCreate` or `ScheduleWakeup`.** They live inside one agent
  session; the gateway evicts idle sessions, and nothing fires after that. Katashiro's loop is kept
  by the browser and reaches whatever session serves the conversation next.
- **Not a Katashiro loop** when the job needs sends more often than once a minute, must run with
  the browser or the side panel closed, or must never miss a send: those belong to a server-side
  scheduler (for OpenAB, a broker usercron to a chat platform). Say so and offer that instead.

| The user wants | Use |
|---|---|
| "check the CI every 10 minutes and tell me when it passes", with the panel open | `loop_set` |
| "watch this page and tell me when the price drops" | `loop_set` (+ [`katashiro-web-task`](../katashiro-web-task/SKILL.md) on each turn) |
| "remind me in 30 minutes" (once) | `loop_set` with `every: "30m"`, `max: 1` |
| a reply in 30 seconds, then again | just do it now in this turn; a loop's floor is 1 minute |
| "every morning at 9", or "even if my laptop is off" | not a Katashiro loop (no cron yet; nothing runs with the browser closed) |

## Setting it

```json
{ "every": "10m",
  "prompt": "Check CI for PR #42 in openabdev/openab (gh pr checks 42). If every check passed: tell the user in one line and call katashiro.loop_stop. If one failed: show the failing check and its log tail, then call katashiro.loop_stop. If still running: reply with one line (n/m done) and nothing else.",
  "max": 12 }
```

- **The user confirms on a 🔒 card, every time**, and the call waits for it (up to ~2 minutes).
  Do not say "I've set a loop" before the result comes back; and do not end your turn while it is
  pending — then nothing is set.
- **Write `prompt` as a complete instruction to your future self.** The turn that reads it may be a
  fresh session with no memory of this one (≤ 4000 chars): name the thing to check and how, what
  "done" looks like, what to say each time, and to call `loop_stop` when done.
- **Bound it.** Set `max` (`every` × `max` ≈ how long the job can reasonably take) or `until`
  (`"HH:MM"`, the user's local time). A loop with neither runs until someone stops it.
- **The first send is one interval after the user's yes**, not now. Do the first check yourself in
  this turn, then set the loop for the rest.
- **One loop per conversation.** `loop_set` replaces the current one (the card says so); call
  `loop_status` first if the user may have set one with `/loop`.
- `every`: a number + `s` / `m` / `h` / `d`, 1 minute to 1 day. Pick the slowest interval that is
  still useful — every send is a turn on the user's quota.

| Result | Meaning |
|---|---|
| `loop set: {…}` | running; tell the user in one line: interval, first send, when it ends |
| `declined: the user did not set the loop` | they said no, did not answer in ~2 minutes, or cleared the chat — nothing set; don't ask again on your own, offer to set it if they still want it |
| `declined: the turn ended before …` | your turn ended (the user pressed ⏹, or you ended it) — nothing set |
| `loop_set: <error>` (bad `every`, `until` before the first send, …) | fix the arguments and call again |

## On each `[loop #n]` turn

```
[2026-12-03T16:40:00.000+08:00 user]
[loop #3/12] Check CI for PR #42 …
```

- **Do exactly the one check the prompt asks for, then end the turn.** No re-planning, no rereading
  the whole history.
- **Nothing changed → one line** ("CI 7/9 done, still running"). Don't repeat the previous answer,
  and don't pad.
- **Done → say the result and call `katashiro.loop_stop` in the same turn.** There is no "done"
  sentinel: a loop you don't stop keeps sending until `max` / `until`, each send a wasted turn.
  Also stop when the check can no longer succeed (the PR was closed, the page is gone, three errors
  in a row) — say why.
- **`#n/max` on the last send** (`#12/12`): this is the last one; say where things stand and what
  the user should do if it is still not done. A loop bounded only by `until` has no such marker;
  `loop_status` (`untilLocal`) tells you whether this send is the last.
- The user may also have set the loop themselves with `/loop`; treat it the same way — they asked
  for it, so do the check. Stop it only when what it checks is done, or they ask.

## What the loop does on its own

- A send is **skipped**, not queued, while a turn runs in this conversation, an ask_user / 🔒 card is
  waiting for an answer, or the side panel is closed. Gaps in `#n` timing are normal — never try to catch up.
- Three sends in a row with no agent connected stop it; archiving the conversation removes it.
- Fires missed while the computer slept are not made up.
- The user sees 🔁 on the tab and a bar with **Stop**; `/loop stop` works too. If a turn shows the
  loop is gone (`loop_status` → `{ loop: null }`), don't set it again unasked.

## Requirements

- The current chat is a **Katashiro** chat (its browser tunnel is attached), so `katashiro.*`
  tools are available — directly, or through the OAB MCP facade (`execute_capability` with name
  `katashiro.loop_set`). Not in Discord/Slack threads or cron turns. Check with
  `search_capabilities` if unsure.
- Not gated by act mode, and works in a background conversation: a loop changes nothing on any
  page and takes no tab. What you do on each turn (e.g. clicking on a page) is still gated as usual.
