# Plan: the session host out of the window

Phase 3 of [devices.md](devices.md). **Read this first** after a compaction or a handover; update the
step's row and the log after every step. Decisions: [ADR 0021](../adr/0021-the-main-session.md),
[0023](../adr/0023-session-tools-in-every-session.md), [0030](../adr/0030-devices.md),
[0032](../adr/0032-asking-the-person.md), [0034](../adr/0034-questions-are-answered-on-their-card.md).

## Goal

Today every agent process belongs to a `LotsmanChat` widget: the widget builds the `AgentSession`
(`packages/widget/src/chat.ts`), the window's `ChatPool` holds the widgets and implements the
`SessionHost` port of `SessionDesk`. Closing the window ends every session.

After Phase 3:

1. **A host without GTK owns the sessions.** One `HostedSession` per live session holds the
   `AgentSession`, the permission and ask cards still open, and the snapshot a late viewer needs.
   `SessionDesk` is fed by the host, not by the window.
2. **One host per profile**, in `lotsman listen` or in the GUI app process, never both: the
   `node.lock` pattern of the device node (`questions/node-lock.ts`) with its own file.
3. **The window is a viewer.** Every `LotsmanChat` drives a `ChatBackend`; in process that is the
   hosted session itself, across a process a proxy over a local connection. The widget does not know
   which.
4. **Sessions survive a closed window.** The app process keeps the host while a turn runs; `listen`
   keeps it as long as it runs.
5. **Rows 4.5–4.9 are thin layers.** Every caller (the person in a window, a paired device, an agent
   through its session tools) reaches the host through one call table with a *principal*; the rights
   check is the only thing that differs.

## Model

### The pieces

| Piece | Where | What |
|---|---|---|
| `ChatBackend` | `@lotsman/core` `host/chat-backend.ts` | The part of `AgentSession` a surface uses: commands (prompt, stop, config, permission mode, MCP toggle, bind, new-chat choices) and getters, plus `subscribe(events)`. `AgentSession` implements it unchanged. |
| `HostedSession` | `@lotsman/core` `host/hosted-session.ts` | One `AgentSession` and **many** viewers: fans every event out, keeps the last snapshot, config view, usage and the open cards so a viewer that joins late draws the same chat. A permission card is answered by the first viewer that answers; the others see it settled. |
| `SessionService` | `@lotsman/core` `host/session-service.ts` | The map of hosted sessions by id (and the new-chat slots before an id exists), retirement of idle ones, and the `SessionHost` port of `SessionDesk` (moved from the window). |
| Host calls | `@lotsman/core` `host/host-calls.ts` | One table: `h.list`, `h.read`, `h.open` (subscribe), `h.close`, `h.prompt`, `h.cancel`, `h.start`, `h.stop`, `h.config`, `h.mode`, `h.mcp`, `h.answer` (a card). Each takes a **principal** and is checked when it arrives. |
| `HostLock` | `@lotsman/core` `questions/node-lock.ts`, generalised | `host/host.lock` beside `devices/node.lock`; same heartbeat and staleness. |
| Local link | `@lotsman/core` `host/local-link.ts` | Line-framed JSON over loopback TCP with a per-start 256-bit token (`host.json`, `0600`, `$XDG_RUNTIME_DIR/<profile>/`). Same call/event frames as the device channel. |
| `RemoteBackend` | `@lotsman/core` `host/remote-backend.ts` | A `ChatBackend` over a link: commands are calls, events come from `h.open`. Used by the window when another process holds the host, and in 4.8 over the device channel. |

`SessionDesk` stays in `app/src/core` (it reads app settings) and gets its `SessionHost` from the
service instead of the window. Its rules do not change.

### Principals and rights

A call names who asks; the host checks it on every call (guardrail 1: a link is a scope, never a
permission).

| Principal | Comes from | May |
|---|---|---|
| `person` | a window on this machine (the local link proves the token) | everything a window does today |
| `device` `{id}` | the device channel (4.8) | `h.list`/`h.read`/`h.open` with `view`; `h.prompt`/`h.cancel`/`h.config` with `start` (one right for "drive a session"; ADR 0030 amendment in 4.8); `h.start` with `start` else ask the person (4.7); `h.answer` on a card with `reply`/`grant` by the card's kind |
| `session` `{id}` | a session tool (`lotsman mcp`, desk token) | what `SessionDesk` allows: its subtree, the start limits; `h.answer` **never** on a permission card (ADR 0014); an ask card only through ADR 0032's own path |

The device and session rows are written in 4.8/4.9; 3.x ships `person` only and the table that
makes the others a row each.

### The wire

Frames are the device channel's shape (ADR 0034 §4): a call `{id, op, args}`, an answer
`{id, ok, value|error}`, an event `{sub, event, data}`. `s.prompt {id, text}` and `s.start {spec,
prompt}` of 4.5/4.8 are `h.prompt`/`h.start` with a `device` principal; the device node maps one to
the other and adds nothing else.

Events of `h.open {id}`: `snapshot`, `entries`, `notice`, `config`, `usage`, `card` (permission or
ask, with its key), `settled` (a card answered, by whom), `closed`. The first event after `h.open` is
a `state` frame with all of them at once.

### Where the host runs

- `listen` takes `host.lock` at start when free. It **never** takes it from a live window host (its
  sessions would die with the handover); a window host that has no live session yields like the
  node does.
- The GUI app process takes it when free. When `listen` holds it, the window connects over the local
  link and builds every chat on a `RemoteBackend`.
- A host that ends (process exit) ends its sessions the way a closing window does today (cancel,
  grace, terminate). A viewer whose link drops shows the chat as disconnected and reconnects; on a new
  host it reopens with `session/load` like a retired chat.

### A closed window

The app process holds itself (`Gio.Application.hold`) while the host has a running turn, an open
card or a queued send; the window may close. It releases when the last one ends, and the process
quits as it does today. Reopening the window (`activate`) reattaches every chat to its hosted
session. A permission card raised with no window open is published as a question (2.4) and notified
(4.0 target), so it reaches the person anyway; there is still no timeout and no default yes.

### What stays

- Guardrails 1–4 unchanged. A remote or agent call never answers a permission card it may not;
  `*_always` options stay off remote cards (ADR 0034 §4).
- The file inboxes (`control-inbox`, `answer-inbox`, `run-inbox`) stay; the host serves the
  `control-inbox` where the window did.
- Transcripts stay in `sessions.json`; the host writes, viewers read events. Nothing new on disk
  except the lock and `host.json` (no session text).

## Steps

| # | Step | Branch / PR | Gate | Status |
|---|---|---|---|---|
| 3.0 | This plan | #279 | PR merged | done |
| 3.1 | refactor: `ChatBackend` interface; `LotsmanChat` takes an optional backend factory (default `AgentSession`) | #281 | tests green, no behaviour change | done |
| 3.2 | `HostedSession`: one `AgentSession`, many viewers, late-join state, first card answer wins | #282 | tests green (fixture agent, two viewers) | done |
| 3.3 | Host calls with principals (`person` only wired), `SessionService` with the desk port; `app/tests/support/session-host.ts` replaced by it | #283 | session-tool tests green on the service | done |
| 3.4 | Generalise `NodeLock` to a lock file per role; `host.lock` | — | tests green | skipped: `NodeLock` already takes its file; `host.lock` is a second `NodeLock` in 3.7 |
| 3.5 | Local link (loopback + token) and `RemoteBackend`; loopback test drives a chat through the proxy | #286 | two-process-shaped loopback test | done |
| 3.6 | Window: chats on the service (in process); `SessionHost` implementation leaves `window.ts` | #284 | headless probe + tests | done (chats on the service; the desk port moves in 3.7) |
| 3.7 | `listen` runs the host; the window connects when it does | #289 | loopback test, headless probe | done (the desk's `SessionHost` port is still the window's; see log) |
| 3.8 | Closed window: app holds while turns run; reopen reattaches | #285 | headless probe | done |

Rows 4.5–4.9 of [devices.md](devices.md) follow on the host calls.

## Risks

- `chat.ts` reaches into `AgentSession` in ~37 places; 3.1 must keep every one behind the interface
  without changing behaviour. Probes and the full unit suite are the gate.
- Two viewers and one card: the first answer wins, as for mirrored questions; a stale card must not
  send a second answer to the agent.
- Hands-free voice and dictation run in the window; they stay viewer-side and only send prompts.

## Log

- 2026-12-14 — Plan written (3.0). Loopback + token instead of a Unix socket: `@gjsify/net` has no
  `path` listen/connect yet; the link sits behind one interface so a socket can replace it.
- 2026-12-14 — 3.1 merged (#281): `ChatBackend` is a `Pick` of `AgentSession`; `LotsmanChat` takes `backend`. 3.2 written: `HostedSession` (`host/hosted-session.ts`) fans events out, replays state to a late viewer, a viewer's `shutdown` detaches; a card is answered by the first viewer (`onPermissionSettled` to the others), waits when every viewer left, `cancelled` only when the host ends.
- 2026-12-14 — 3.2 merged (#282). 3.3 written: `SessionService` (`host/session-service.ts`) keeps hosted sessions by slot, finds them by session id, `backend` is a `ChatBackendFactory`, `retireIdle` ends unwatched idle ones (never called; `restUnwatched` since 2026-12-24), `busy` says whether the host must stay up. `callHost`/`mayCall` (`host/host-calls.ts`): principals person/device/session; ops list/prompt/cancel/stop/answer; a device answers `allow_once` only, an agent never answers a card. The desk's test host now runs its children on the service (refactor). `start` stays the desk's (asks the person through a viewer); its device form is 4.5/4.7.
- 2026-12-14 — 3.3 merged (#283). 3.6 written: `main.ts` owns one `SessionService`; every window chat is built on it (`backend`), a retired or closed chat detaches and the window `release`s its hosted session; what is left ends after the app loop. Probe `app/tests/probes/host-viewer.ts` (real `LotsmanChat`, stand-in agent, headless): a chat's shutdown mid-turn detaches, the turn finishes and is stored, a second chat attaches and drives it. Found by the probe: a replay inside `attach` ran in the chat's constructor before its composer existed; replay is now a microtask. A viewer's `bind` to the session the controller holds is a no-op; a detached viewer's `dismissPermission` does nothing. Not done: the desk's `SessionHost` port is still the window's (needs a headless start, 3.7).
- 2026-12-14 — 3.6 merged (#284). 3.8 written, smaller than planned: a close while `SessionService.busy` (a turn, a background task or an open card) hides the window instead; every chat stays a viewer, so nothing reattaches; opening Lotsman again presents the same window (`activate`). A 2 s check closes it for real, through the whole close path, once nothing works. Quit still ends everything. Why hidden rather than destroyed with `app.hold()`: `@gjsify/adwaita-app` keeps `_window` after a destroy (`this._window ||= createWindow()`), so a reopen would present a dead window. Hook `LOTSMAN_APP_CLOSE`. Headless run with the stand-in (temp XDG dirs): close 1.5 s into the turn, log `window closed; 1 session(s) keep running`, the whole answer stored after the close, process exit 0. Not done: a permission card raised while hidden was not run (it is published and notified like any window question).
- 2026-12-15 — 3.8 merged (#285). 3.5 written: `host/local-link.ts` (loopback TCP via `node:net`, works under GJS; `{hello: token}` first frame, `timingSafeEqual`; `host.json` `0600`), `host/host-server.ts` (`serveHostLink`: the call table plus `open`/`attach`/`call`/`reply`/`detach`; a `state` frame before every event), `host/remote-backend.ts` (`RemoteBackend`; getters from the last state, blank `AgentSession` until `open` answers; `turnContext` sent with each prompt). Not over the link: the window's run confirmations (`confirm` fails closed `expired`). Test `local-link.test.ts`: wrong token refused, a remote viewer prompts and answers a card, a dropped link keeps the session and its card, a second link attaches and answers it. GJS+Node green.
- 2026-12-15 — 3.5 merged (#286). 3.7 written: `app/src/core/session-host.ts` (`host/host.lock`, a second `NodeLock`; `host-<hash of state dir>.json` under `$XDG_RUNTIME_DIR/lotsman/`, else the state dir; `startSessionHost`, `connectSessionHost`, `holdHostLock`, `hostSessionOptions` = store, turn writer, config cache, agent resolution of the host process). `listen` hosts when the lock is free and never takes it from a window; the GUI connects when `listen` holds it (every chat a `RemoteBackend`), else it hosts in process and holds the lock. Found end to end: `hasChat` read a remote snapshot before the host's state arrived (a remote `startConversation` now sets `startsConversation` at once); a closing window looped because a detached remote view still said `turnRunning` (a detached view now reports idle); a window's close path dismissed the host's card (`dismissPermission('window-closed')` is now a viewer leaving, not an answer); a reopened record bound a second agent to a live session (`bind` to a live id joins it). Headless runs with the stand-in and temp XDG dirs: (a) in-process host, `LOTSMAN_STANDIN_PERMISSION=1`, window closed mid-turn: the card was published (`lotsman questions` listed `#W1`), `lotsman answer W1 yes` allowed it once and the hidden window's run went on, app exit 0; (b) `listen` running: the window logged `sessions run in lotsman listen`, closed 1.5 s in and exited at :35, the turn finished in `listen` at :37 and was stored, `host.json` was removed when `listen` stopped. Tests: `local-link.test.ts` (join a live id), `core/session-host.test.ts` (one host per profile). Not done in Phase 3: the desk's `SessionHost` port still lives in `window.ts` (session tools of a chat hosted in `listen` reach the window's desk only while that window runs); a card raised in a `listen`-hosted session with no window is not published as a question yet; a reopened window does not list `listen`'s live sessions by itself (opening the record joins it). Each is a 4.x precondition and named there.
- 2026-12-15 — 3.7 merged (#289). Phase 3 done; the three open points in the 3.7 entry are preconditions of 4.5–4.9.
- 2026-12-15 — The three 3.7 leftovers are closed in devices 4.x work: card published with no window (#298), a new window marks `listen`'s live sessions (#299), the desk port left `window.ts` (#300, `app/src/core/desk-host.ts`).
