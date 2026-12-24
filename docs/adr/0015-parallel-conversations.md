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
  person, nothing queued and no failure it has not shown yet is shut down and dropped; its unsent text is kept and put back on the
  next open. The visible chat is never retired. The rule is `retires()` in
  `app/src/frontends/gui/chat-pool.ts`, pure and unit-tested. Reason: the phone has about 3 GB free
  and each Claude agent costs several hundred MB, so idle processes must not pile up. Opening a
  conversation whose retired chat is still shutting down waits for that shutdown, so one session
  never has two agents.
  **In `lotsman listen` the agent rests instead** (amended 2026-12-24). There a retired chat only detaches, for
  the session must outlive the window, and nothing ended its agent: each conversation once opened, by the person
  or by an agent, held its process and its MCP servers until the next restart (measured: 10 of 19 agents, about
  8 GB). Now an agent nobody has watched and that did nothing for 10 minutes ends, and the session stays; the next
  message starts it again. "Nothing" is ADR 0050's idle, and one that set itself a reminder (Claude Code's
  `CronCreate`, `ScheduleWakeup`) stays, because the reminder is only in its process.
- **The visible chat is "the chat".** Preferences, login, push to talk, hands-free, run-request
  confirmations and the dev hooks all go to it. Closing the window is the exception: it shuts down
  every chat and waits while any turn runs.
- **Self-control goes to the turn.** `lotsman_restart` and its confirmation, the resumed session and
  the carried unsent text go to the chat running a turn when exactly one does (that is the
  conversation the agent restarting Lotsman talks through), else to the visible chat. With no
  conversation to ask in, the confirmation is refused rather than put into a hidden chat.
- **A hidden chat is silent** (`LotsmanChat.setForeground(false)`): no reading aloud, no microphone,
  no failure dialog. A failure it held back is shown when it comes to the front.
- **The window's idle pages are its own.** `closed` and `no-agent` are pages of the window's stack,
  not slots of a chat, so no page has two parents.
- **The sidebar marks each row** (amended 2026-12-24, before: a spinner or an icon in the title line): a badge on
  the avatar and a word below the title, where a messenger writes "typing…". A dot and *Working…* while the turn
  runs, a question mark and *Waiting for you* while a permission, question or confirmation waits, which wins. A
  collapsed parent has the badge of what happens beneath it. Nothing turns: a session works for hours, and motion
  redraws the window all the time. Each mark has a tooltip and is read as the row's accessible description, so it is
  never colour alone.
  The chats report changes through `LotsmanChatOptions.onActivity`, coalesced into one idle update
  per burst. Because the sidebar is out of sight on a collapsed window, a banner above the chat
  ("Another conversation is waiting for you", **Open**) shows while any hidden chat waits. No
  system notifications.

## Consequences

- **Every turn survives a restart or a crash** since [ADR 0045](0045-interrupted-sessions-go-on.md); before
  it, only one did. Unsent text of every session is kept in `unsent.json` in
  the state directory (`0600`, text only) and comes back into the entry when the session is opened,
  never sent by itself; a new chat that has no session yet is not covered.
- A login or a provider change restarts only the visible chat's agent; the others pick it up when
  they next start.
- Memory grows with the number of conversations running at the same time, not with the number
  opened.
