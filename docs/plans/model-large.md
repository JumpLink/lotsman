# Plan: the `model:large` topics

The order the person set on 2026-12-17, worked through one topic at a time: an issue if none exists,
its own branch, tests first, a PR, a two-axis review (standards and spec), fixes, merge on green CI.
Background and the device steps: [devices.md](devices.md).

Timeouts that also fail on `main` (the `receive loop` suite, the ADR 0011 confirm tests, the 120 s
run cap, #315) do not block a merge; a new failure does.

| # | Topic | Issue | Plan row | Status |
|---|---|---|---|---|
| 0 | A prompt answered with an error kept the agent "exited" and the composer blocked | — | — | done (#333) |
| 1 | Session list flickers: remote rows vanish on a transient `s.list` failure | #334 | 4.12 | done (#336) |
| 2 | `device` parameter on `lotsman_session_start` | #317 | 4.6 | done (#337) |
| 3 | Device row for sub-sessions and drafts | #319 | 4.13 | done (#338) |
| 4 | Agents talk to agents (ADR 0035) | #320 | 4.9 | part 1 (PR) |
| 5 | Files and images across devices (ADR 0036) | #321 | 4.11 | part 1 (PR) |
| 6 | ADR: steer a running turn | #322 | — | done (ADR 0037 proposed, #370) |
| 7 | Design: messenger look, own colour, avatars | #323 | — | done (#372–#376) |
| 8 | Devices over the internet (Phase 5) | #324 | 5.1 | blocked (signalling path: person decides) |

Upstream notes found on the way (filed by hand by the person): #335 (pi-acp `/compact`).

## Log

- 2026-12-18 — #369: no limit on waiting messages; a message sent while one waits joins it. #371: the
  ACP trace records one entry per message. #323: teal accent, session avatars, robot-head pattern,
  paperclip, and a folder picker for a device's "Run where?" (host op `folders`, `start` right).
  #377: `check:i18n` reports duplicate msgids (#376 broke `msgfmt` on main for one merge).
- 2026-12-17 — Plan written. #333 merged: an `RpcError` answer to a sent prompt ends the turn and keeps
  the agent; a message sent while `gone` restarts the agent.
- 2026-12-17 — #334: the flicker was `RemoteSessions.refresh` forgetting a device on *any* failed
  `s.list` (timeout, channel closed inside the 5 s presence grace). Only a `forbidden` forgets now;
  the code crosses `listen`'s link (`code` on the error frame). The list still rebuilds when a
  remote session's time or activity changes; that is a real change, not the flicker.
- 2026-12-17 — #317: `lotsman_session_start` takes `device` (id or name). Only `agent` (one the device
  offered in `info`) and `cwd` (absolute there) cross; model, effort and mode are refused, because the
  desk cannot check them against another device's agent. The start is the "Run where?" `start` call
  over the tunnel (`startOnDevice`), so the device checks `start` or asks its person (4.7); the asking
  session is the parent across devices. No page opens.
- 2026-12-17 — #319: a row's menu offers *New Sub-Session*: the new-chat card with the *Device* row,
  the row as parent. Switching the device carries the parent and the typed text (text only) to the
  other device's form and back; a remote start sends the parent as `onCaller`.
- 2026-12-17 — #320 part 1 (this device): limits, sender line, open switch, `lotsman_session_ask`.
  Remote calls, transcript marking, card label and cancel follow; status in ADR 0035.
