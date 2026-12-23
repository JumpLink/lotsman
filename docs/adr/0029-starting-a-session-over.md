# 29. Starting a session over

- Status: **Accepted**
- Date: 2026-12-11
- Deciders: Pascal Garber
- Amends: [ADR 0021](0021-the-main-session.md) (the tool table gets a sixth tool, the pin can move)
- Related: [ADR 0014](0014-agent-control-of-lotsman.md) (the self-approval rule),
  [ADR 0018](0018-agent-slash-commands.md) (no command layer of Lotsman's own),
  [ADR 0019](0019-session-rename-is-local.md) (the person's title),
  [ADR 0023](0023-session-tools-in-every-session.md) (tokens, the tree)

## Context

A conversation that turns to a new topic carries the old one along: the context fills, and the agent
answers with the old topic in mind. An agent's own `/clear` exists on some launchers and not on
others, and it does nothing for what Lotsman keeps around a session: its place in the tree, the
sessions it holds, the main session's pin, the voice surface. The main session needs it most. It is
one long conversation by design, and the person talks to it about unrelated things.

## Decision

**Start Over replaces the conversation, not the session's place.** A fresh agent session takes the
place of the old one: same agent, folder, model, effort, permission mode and switched-off MCP servers,
same parent and children in the tree, same holder, and for the main session the same role, token,
tools and voice surface.

1. **The old conversation stays.** Its record is not touched and it stays in the list as an ordinary
   past session that can be opened, renamed or deleted like any other. Deleting it would make a
   mis-tap unrecoverable, and the confirmation would have to carry that weight. The confirmation
   says what happens instead.
2. **A running turn is stopped.** The old chat is retired the way any chat is: cancel, wait,
   terminate. A permission request that is open is answered no (fail closed). Text the person has
   not sent, the draft and anything queued behind the running turn, goes back into the entry of the
   fresh chat and is never sent on its own.
3. **The agent process is restarted, not reused.** The old process ends with the old chat and the
   fresh chat starts its own on the first message. `session/new` on the running process would be
   quicker, but not every launcher frees the old conversation's memory, some keep state per process,
   and a process that hangs would hang the fresh session too. One path for every launcher, and the
   memory is free in between, which counts on a phone.
4. **The fresh session has no id until its first message.** Until then the window keeps a slot for
   it: what was meant for the old id (a message from the holder, a notice, a stop) goes to the fresh
   chat. When the agent has answered `session/new`, the desk moves what it knows from the old id to
   the new one (`SessionDesk.moved`): who holds it, what it holds, waiting notices, pending starts.
   Records whose `parent` was the old id are re-parented, and the fresh record gets the old one's
   parent. The holder gets one notice with the new id. A slot nobody needs (no children, no holder,
   no note, not the main session) is dropped like an abandoned new chat when the person walks away.
5. **The list is ordered by recency, so "the same position" is the place in the tree.** The fresh
   session appears where a session with its parent and its latest activity belongs.
6. **The title.** A title the person gave (ADR 0019) is carried over. Otherwise the fresh session is
   titled from its own first message, like any new chat.
7. **The main session.** The pin in `main-session.json` is cleared at the reset and written again
   with the new id on the first message, by the same code that pins a first main session. In
   between, "Main session" opens the fresh chat, notices of held sessions wait for it, and the old
   conversation is an ordinary session. Read-aloud follows the visible chat; listening is switched
   on again in the fresh chat when it was on in the old one.
8. **Where the action is.** "Start Over…" in the window's menu, under Rename, and in the row menu of
   the session list, both behind a confirmation whose default is Cancel. There is no swipe action and
   no keyboard shortcut: it is rare and it ends something. There is no composer command either:
   Lotsman has no command layer of its own (ADR 0018), `/…` belongs to the agent, and a `/clear` of
   Lotsman's next to an agent's own `/clear` would be two things under one name.
9. **By the agent: `lotsman_session_reset`.** A sixth session tool, guarded by the same tokens. A
   session resets only itself, so the tool takes no id; a fresh child is a stop and a start. It
   answers "Requested" at once and the window carries the reset out when the turn has ended and
   nothing is queued, waiting for the person or being read aloud. An optional `note` of at most 2000
   characters is given to the fresh session once, in front of its first message, as context and not
   as the person's words. The main session's role tells it when to call the tool and to name in the
   note the sessions it holds. Like every session tool it approves nothing (ADR 0014): it ends only
   the conversation of the session that calls it.

## Consequences

- A person can change the topic in the main session without losing the sessions it runs.
- Two records exist where there was one. The old one is found by its title and by its date.
- Between the reset and the first message the main session has no pin. A window closed in that gap
  starts with no main session and pins the next one; the old conversation is not picked up again.
- What a session holds lives in the desk's memory (ADR 0023), so a restarted window still forgets
  it. Starting over does not change that.
- A retired session (no live chat) starts over with the settings its record names and the agent's
  defaults for the rest. The model and effort the person picked are among them since
  [ADR 0049](0049-the-model-and-effort-of-a-session.md).
- The note is written by a model. It is context for the fresh session, capped, and shown nowhere as
  the person's message.

## Verification

Unit tests for the desk and the tool (`tests/unit/mcp/session-tools.test.ts`,
`session-reset.test.ts`), the probe on real stand-in processes (`tests/probes/session-tools.ts`), and
a headless run of the window with the stand-in: a session and the main session started over, two
records each, the pin moved.
