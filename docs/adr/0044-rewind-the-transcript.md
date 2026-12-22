# 44. Rewind the transcript

- Status: **Accepted**
- Date: 2026-12-22
- Deciders: Pascal Garber
- Related: [ADR 0016](0016-agent-tasks-and-air-extensions.md) (the AIR extensions),
  [ADR 0017](0017-usage-indicator.md) (the `_meta` exceptions), [ADR 0029](0029-starting-a-session-over.md)
  (starting over), [ADR 0042](0042-one-file-per-session.md) (one file per session)

## Context

After a bad turn the person wants to go back to before it and carry on in the same chat. The case that
started this: a model fallback put a chat on a weaker model, and everything after it was worse. Starting
over (ADR 0029) loses the good part of the conversation too.

`claude-agent-acp` can rewind a session. Measured on 2026-12-22 with a small ACP client, on 0.119.2 and,
where noted, on 0.117.1:

- **A position is a session cursor**, sent as `session/update` with `sessionUpdate: "cursor_update"`: a
  `cursorId`, an `anchor` and `capabilities`, all top-level fields. Only a client that declares
  `clientCapabilities.session.cursors` gets them.
- **`initialize` does not say that the agent can rewind.** `sessionCapabilities` has no `rewind`. Each
  cursor says it for itself, with `capabilities.rewind`. A replayed cursor from before a compaction comes
  without it.
- **The cursor of a prompt just sent names no message.** It comes after the prompt was taken in and before
  the answer, anchored after the entity before it. In the replay of a `session/load`, each cursor names its
  message, whose id and text come in `user_message_chunk`. **The first message never has a cursor.**
- **Two methods**, both outside the v1 schema:

| | `session/rewind` (the session rewind RFD) | `_session/rewind` (JetBrains AIR) |
|---|---|---|
| In the package from | 0.118.0 | 0.112.0 at the latest (not 0.110.0), still in 0.119.2 |
| While a turn runs | stops it (`cancelled`), then rewinds | `{ rewound: false, reason: "busy" }` |
| While a background task runs | stops it, then rewinds | `{ rewound: false, reason: "backgroundWork" }` |
| Says so with `session_rewound` | yes | no |
| Unknown cursor | error -32602 | error -32602 |

- 0.117.1 answers `session/rewind` with -32601 (method not found) and changes nothing.
- **The model does not come back.** The adapter restarts its query and puts back the choices the session
  had last (`restoreSessionChoices`), so the weaker model stays.
- Claude Code deletes nothing. The dropped turns stay in its own transcript as a branch no one follows.
- opencode 2.6.1 accepts the new client capabilities in `initialize` and offers no rewind. No prompt was sent
  to it for this.

## Decision

1. **`session/rewind` first, AIR's method when the agent does not have it.** Stopping the work is what a
   person who resets a chat wants. A refusal is not. The AIR method is for adapters before 0.118.
2. **The cursor is the capability** (trap 2). Without `capabilities.rewind` on that cursor, on this
   connection, nothing is sent and `AcpClient.rewind` throws `UnsupportedCapabilityError`. Nothing
   announces which of the two methods exists, so -32601 to the first one decides. If neither is there, that
   is the same hard error.
3. **No `_meta` is read.** Cursors have a channel of their own, so guardrail 4 needs no third exception.
   Lotsman *writes* one more AIR capability, `sessionRewind`: without it the adapters before 0.118 mark no
   cursor as rewindable.
4. **A refusal is shown with what runs.** When only AIR's method is there and the session works,
   `RewindRefusedError` carries the reason and the names of the running tasks. Neither side is changed.
5. **The agent decides what can be reached, the transcript only remembers which line it was.** The cursor of
   a prompt arrives after its line was written, and transcripts are only appended to. So the first line of
   the turn's answer carries it: `promptRef: { cursor, model }`. Lines from before that are matched by order
   and text. A match counts only if it is the only possible one. "Go on", sent twice and known to the agent
   once, offers no point, because a wrong guess would delete the wrong messages.
6. **The agent goes first, then the transcript.** If the agent refuses, the transcript is untouched. If the
   cut fails after the agent went back, the error says exactly that.
7. **The cut is atomic, and nothing is lost by it.** `SessionStore.truncate` appends the dropped lines to
   `<id>.rewound.jsonl`, `fsync`s, and then swaps the shorter transcript in with `rename`. A crash leaves the
   old transcript or the new one. The file goes when the session is deleted. A cut whose first line is not
   the one the caller saw changes nothing.
8. **The model of the message comes back too.** Lotsman selects it again after the rewind, unless the model
   in use is one the person picked: picking a better model and then going back is how a bad turn is tried
   again. If the agent refuses, the result says so.
9. **Only this session.** A session it started through the session tools is a process of its own with a
   record of its own, and keeps running, even if the message that started it is dropped. A background task or
   a subagent *inside* this session is stopped.
10. **The person's queued messages are held back, not sent.** They were written for a conversation that no
    longer exists. `SendQueue` marks them `unsent`, also those written while the rewind runs, and each one
    is sent or dropped by the person. **What another session sent still goes**, after the rewind: an agent's
    message, or the notice that a child session has finished. A waiting message that mixes the two is taken
    apart. The words do not say who wrote a notice, so the caller of `SendQueue.submit` does. After a
    refused rewind the queue goes on as before.
11. **An open confirmation goes with the turns that asked for it** (ADR 0011). It expires as at a Stop, so a
    later yes runs nothing. A refused rewind leaves it open.

## Consequences

- The first message cannot be reset to. Starting over does that.
- After a compaction, only the messages after it can be reached.
- The points are known only while the agent runs with the session loaded. A chat that was only opened has to
  start its agent first (`prepareRewind`).
- Between the agent's answer and the cut a crash leaves the transcript longer than what the agent knows. Its
  own `session/load` is the authority on history, as before. The surplus lines are only shown.
- Files the agent changed in the dropped turns stay changed.
- A chat from before this change has no model on record, so its model has to be picked by hand after a
  rewind.
- `lotsman rewind <id> [--to <n>]`, hidden from `--help`, drives the same code without a window. It must not
  be used on a session a window has open: that window's agent still holds the dropped turns.

## Order of work

1. The mechanism: this record, `AcpClient.rewind`, `AgentSession.rewind`, `SessionStore.truncate`, the hidden
   command.
2. The transcript's menu: "Reset to here", with a confirmation that names how many messages go. The chat
   passes `transcriptHistory(store, writer)` and drops its rows on `onRewound`. It calls
   `SendQueue.rewinding` and `rewindEnded` around the rewind, submits what the host sends as `'session'`,
   and shows the messages held back with a way to send or drop each.
