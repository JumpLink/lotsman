# 15. Parallel conversations

- Status: **Proposed** (implemented; not yet checked in a running window)
- Date: 2026-12-06
- Deciders: Pascal Garber
- Related: [ADR 0001](0001-lotsman-as-an-embeddable-widget.md) (`LotsmanChat` as the widget),
  [ADR 0010](0010-conversation-mode.md) (the voice), [ADR 0014](0014-agent-control-of-lotsman.md)
  (the interrupted-turn marker)

## Context

The window held one `LotsmanChat`, so one `AgentSession` and one agent process. Opening another
conversation or starting a new chat rebound that session, and `#leaveTurn` cancelled the running
turn. Pascal wants several conversations to run at once: switching away or starting a new chat must
leave the other one running, and the sidebar must show which ones run.

## Decision

**One `LotsmanChat` per live conversation, in a `Gtk.Stack` in the content pane.** Each chat keeps
its own `AgentSession` and agent process and is bound once, to its own conversation, so a switch
never reaches `#leaveTurn`. Opening a conversation shows its chat, building it on first open. New
chat reuses a chat that has not sent yet, otherwise builds a fresh one.

- **Hidden idle chats are retired.** A hidden chat with no turn running, nothing waiting for the
  person and nothing queued is shut down and dropped; its unsent text is kept and put back on the
  next open. The visible chat is never retired. The rule is `retires()` in
  `app/src/frontends/gui/chat-pool.ts`, pure and unit-tested. Reason: the phone has about 3 GB free
  and each Claude agent costs several hundred MB, so idle processes must not pile up.
- **The visible chat is "the chat".** Preferences, login, push to talk, hands-free, run-request and
  restart confirmations and the dev hooks all go to it. Closing the window is the exception: it
  shuts down every chat and waits while any turn runs.
- **A hidden chat is silent** (`LotsmanChat.setForeground(false)`): no reading aloud, no microphone,
  no failure dialog. A failure it held back is shown when it comes to the front.
- **The window's idle pages are its own.** `closed` and `no-agent` are pages of the window's stack,
  not slots of a chat, so no page has two parents.
- **The sidebar marks each row**: a spinner while the turn runs, an accent question icon while a
  permission, question or confirmation waits ("Waiting for you" wins over "Running"). Each mark has
  a tooltip and is read as the row's accessible description, so it is never motion or colour alone.
  The chats report changes through `LotsmanChatOptions.onActivity`. No system notifications.

## Consequences

- **The interrupted-turn marker names one turn.** `TurnMarker` (ADR 0014) records the visible chat's
  running turn, else any running turn. After a crash with two turns running only that one is
  continued, and `lotsman_restart` resumes only the visible conversation; the other turns are
  cancelled by the close. Recording several would need a new marker format.
- A login or a provider change restarts only the visible chat's agent; the others pick it up when
  they next start.
- Memory grows with the number of conversations running at the same time, not with the number
  opened.
