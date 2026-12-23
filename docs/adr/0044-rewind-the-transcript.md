# 44. Rewind the transcript

- Status: **Accepted**
- Date: 2026-12-22
- Deciders: Pascal Garber
- Related: [ADR 0016](0016-agent-tasks-and-air-extensions.md) (the AIR extensions),
  [ADR 0017](0017-usage-indicator.md) (the `_meta` exceptions), [ADR 0029](0029-starting-a-session-over.md)
  (starting over), [ADR 0037](0037-steer-a-running-turn.md) (adding to a running turn), [ADR 0042](0042-one-file-per-session.md) (one file per session)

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
- `pi-acp` 0.0.36 reads only `terminal-auth` of the client capabilities, so the new ones change nothing for it.
  It sends no cursors.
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
   An open permission question has to be answered `cancelled` before the work can stop, but not when the agent
   then refuses. So with a question open Lotsman first asks for the method with a request that names no session
   and no cursor: an agent that has it refuses the request, and no turn is touched. A made-up cursor would not
   do, as the adapter stops the turn before it looks at the cursor.
4. **A refusal is shown with what runs.** When only AIR's method is there and the session works,
   `RewindRefusedError` carries the reason and the names of the running tasks. Neither side is changed.
5. **The agent decides what can be reached, the transcript only remembers which line it was.** The cursor of
   a prompt arrives after its line was written, and transcripts are only appended to. So the first line of
   the turn's answer carries it: `promptRef: { cursor, model }`. Lines from before that are matched by order
   and text. A match counts only if it is the only possible one. "Go on", sent twice and known to the agent
   once, offers no point, because a wrong guess would delete the wrong messages.
6. **The agent goes first, then the transcript.** If the agent refuses, the transcript is untouched. If the
   cut fails after the agent went back, the error says exactly that. After an internal error (-32603) the
   session is loaded again: the adapter closes it when it can neither go back nor resume, and only the text of
   the error says so.
7. **The cut is atomic, and nothing is lost by it.** `SessionStore.truncate` appends the dropped lines to
   `<id>.rewound.jsonl`, `fsync`s, and then swaps the shorter transcript in with `rename`. A crash leaves the
   old transcript or the new one. The file goes when the session is deleted. A cut whose first line is not
   the one the caller saw changes nothing.
8. **A fallback is taken back too.** When the agent was seen to change the model by itself during a turn (a
   `config_option_update` nobody asked for), Lotsman selects the earlier model again after the rewind. Any
   other difference is left alone, because it may be the person's own pick, made before a restart or in
   another window: picking a better model and then going back is how a bad turn is tried again. A message
   sent after the fallback stays on the model it was sent to. If the agent refuses, the result says so.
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
12. **Nothing is sent while the rewind runs.** `AgentSnapshot.rewinding` says so, and `prompt` rejects with
    `RewindInProgressError` and records nothing. Waiting instead lost the second of two messages, and sent one
    to another session when the chat was switched meanwhile. The session counts as working for as long, so it
    is not retired and not taken over.
13. **Everyone who watches learns of it.** `onRewound` goes to each viewer of a hosted session, also over a
    link. `SessionRecord.revision` counts the cuts and is in the answer to `s.read`: a paired device follows a
    transcript by position, and one that was cut and has grown again looks like one that only grew.
14. **A take-over keeps the cut** (ADR 0040). Claude Code keeps dropped turns in its session file, and only
    the adapter's `rewind.json` beside it says not to follow them. While that mark is there, a take-over sends
    only the conversation that goes on: the newest message written after the dropped one and not below it, its
    line of parents, and what hangs on that line. The mark names the last dropped branch only, so taking just
    that one out would leave an earlier one, dropped at the same place, as the newest messages. A mark that
    cannot be read, or does not fit the file, stops the move. The adapter removes the mark once the
    conversation has gone on and is loaded again; Claude Code then finds the way itself, and the dropped turns
    travel as branches it does not follow.
15. **What was added to a turn goes with that turn** (ADR 0037). After the cut nothing of it is offered as
    *Send again*, and a prompt that claims to repeat it is recorded in full, as the record no longer has it.
    What was added to an earlier turn stays. A message the agent is still being given when the rewind starts
    belongs to the turn that goes, whatever the agent answers: it is held back like the other waiting ones,
    once, and not recorded. After a refused rewind the answer counts as usual. Held back messages are never
    added to a running turn, and "Send now" does not interrupt one for them. A turn that sent such messages
    again has no line of its own, so it is no point to go back to.

## Consequences

- The first message cannot be reset to, as nothing comes before it. The menu starts the chat over there
  ([ADR 0029](0029-starting-a-session-over.md)), with that message in the entry; the old chat stays in the list.
- After a compaction, only the messages after it can be reached.
- The points are known only while the agent runs with the session loaded. A chat that was only opened has to
  start its agent first (`prepareRewind`). The same goes for a chat whose agent died between turns, and for a
  host that did not answer: not known is never shown as "cannot".
- Between the agent's answer and the cut a crash leaves the transcript longer than what the agent knows. Its
  own `session/load` is the authority on history, as before. The surplus lines are only shown.
- Files the agent changed in the dropped turns stay changed.
- A fallback is only known while the chat runs. After a restart the model in use stays, and has to be picked
  by hand after a rewind, unless the person had picked one: that one is set again
  ([ADR 0049](0049-the-model-and-effort-of-a-session.md)).
- `lotsman rewind <id> [--to <n>]`, hidden from `--help`, drives the same code without a window. It refuses
  a session `lotsman listen` runs, and any session while a window is open, since a window cannot be asked
  which ones it has: that agent still holds the dropped turns.

## Order of work

1. The mechanism: this record, `AcpClient.rewind`, `AgentSession.rewind`, `SessionStore.truncate`, the hidden
   command.
2. The transcript's menu: "Reset to here" on a right click, a long press and the menu key (`row-menu.ts`,
   `chat-reset.ts`, and `reset-menu.ts` in the core for what it says). A row stands for the person's message at
   or before it. The confirmation names how many messages go, the sessions that keep running, and that changed
   files stay. A place that cannot be reached is shown disabled with the reason. The chat passes
   `transcriptHistory(store, writer)`, drops its rows on `onRewound`, calls `SendQueue.rewinding` and
   `rewindEnded` around the rewind, submits what the host sends as `'session'`, and shows each message held
   back with a way to send or drop it. A paired device needs the right to start for it, and only `view` to ask
   what is reachable. An agent on another device may not reset a session.
