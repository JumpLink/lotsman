# 23. Session tools in every session

- Status: **Accepted**
- Date: 2026-12-10
- Deciders: Pascal Garber
- Amends: [ADR 0021](0021-the-main-session.md) points 4 ("No grandchildren") and 5 ("Only the main
  session holds the tools")
- Related: [ADR 0014](0014-agent-control-of-lotsman.md) (the self-approval rule),
  [guardrails](../guardrails.md), [plan](../plans/sessions-voice-surfaces.md) § 1

## Context

ADR 0021 gave the five session tools (`lotsman_session_start/send/read/stop`, `lotsman_sessions_list`)
to the main session only, and a child got none. That makes the main session special by privilege. It
should stand out by its surface (voice, its own page) and by extra assistant tools instead. Any
session can split its work into sub-sessions, the way an agent starts subagents, and in Lotsman those
sub-sessions can run on any registered agent and stay visible to the person.

## Decision

1. **Every session's `lotsman mcp` gets a token of its own.** The window mints it when it builds the
   chat (`SessionDesk.issue`), passes it as `LOTSMAN_SESSION_TOKEN` and revokes it when the chat goes.
   The main session keeps its `LOTSMAN_MAIN_TOKEN`. The proof in a request tells the desk which session
   asks, and that session becomes the parent of what it starts. Tokens live in memory only.
2. **A tree with limits, not a ban.** A session may start children while it is less than `maxDepth`
   (default 2) below a root, and at most `maxChildren` (default 2) of its own run at once. Both are in
   `settings.json` `mainSession.<profile>`. The memory check of ADR 0021 point 6 applies to every
   start. Over a limit the tool answers a refusal that names the limit.
3. **Reach is the subtree.** `send`, `stop`, `read` and `list` reach the caller's children and their
   children. Only the main session also reads the person's other sessions and holds what the person
   hands over. Like ADR 0021, what a session holds lives in the desk's memory and nowhere else.
4. **Nothing gets weaker.** A child inherits nothing from its parent. A start asks the person by the
   rule of ADR 0021 point 4 only when `askBeforeStart` is on; off (the default), every session's
   starts run unasked (2026-12-13 amendment, below). A child's permission requests go to the person in its own
   chat, never to the parent agent. No session tool approves anything (ADR 0014).
5. **Notices go to the parent**, not to the main session: the window delivers each parent's notices
   when that parent is idle.
6. **The tree is shown.** The record gets an optional `parent` field, written once the child has an
   id. The sidebar puts children under their parent, indented, with a mark
   "Started by an agent", and the parent row counts its sub-sessions. Since the 2026-12-17 amendment it also rebuilds the tree after a restart.
7. **Off switch:** `settings.json` `sessionTools`: `"all"` (default), `"main"` (ADR 0021 as it was),
   `"off"`.

## Consequences

- An agent in any chat, on any launcher, can hand work to a visible sub-session on another launcher.
  For Pi this replaces its invisible subagent processes.
- More processes can run. The child limit applies per parent, so the total is bounded by
  `maxChildren` and `maxDepth`, and by the memory check.
- A restarted window forgets who holds whom: an agent then reaches only what it starts anew. The
  sidebar still shows the tree from the records.

## Amendment 2026-12-13: the person's setting holds at every depth

The person asked for agents that work on their own to start sub-sessions without a card each time.
`askBeforeStart` (default off) now decides for every session, not only the main one. What does not
change: a child inherits no grant, its permission requests reach the person in its own chat, the
depth and child limits hold, and no session tool approves anything (ADR 0014). A start is the
person's standing preference, not an agent approving itself.

## Amendment 2026-12-17: the tree survives a restart (#349)

Point 6 said `parent` never decides reach. That made a restart cut every parent off from its
children: the desk's tree lived in memory only, so a parent that called `session_stop` or
`session_send` on its own child was refused as "not one you or your children started". The desk
now rebuilds the tree from the records' `parent` field when it starts. Only the parent–child link
comes back. No token survives a restart, a request still has to prove a live token, and every call
is checked again (guardrail 1). A record with `parentDevice` is not restored: that parent runs on
another device and holds the child there.

## Amendment 2026-12-17: tokens outlive a window restart (#353)

A session that `lotsman listen` hosts outlives the window, and its `lotsman mcp` keeps proving the
token the old window minted. The new window's desk never knew that token. Two ways out were
rejected: writing tokens to a file adds a secret tier lotsman does not have, and restarting
`listen` with the window kills every agent it hosts.

Instead the desk asks the session host to **vouch** for a proof it does not know. The host checks
the proof against the token in each live agent's MCP environment, which it holds in memory anyway,
and answers with that session's id now and the token's scope (`main`, `session`, `ask`). Only
the request (id and proof) crosses the link, never the token, and only a window of this machine
may ask. The answer follows a start-over by itself, because the agent is the same process. A
`lotsman_restart` for `listen` is not added: with vouching a window restart no longer needs one,
and restarting `listen` ends every agent it hosts, which only the person should decide.

## Amendment (2026-12-19): a child by default, a top-level session only on purpose

The person's rule: a session an agent starts is that agent's child, and the parent has full control
over it. A new top-level session is allowed, but only when it is chosen deliberately.

1. **Child by default.** `lotsman_session_start` without `root` always starts a child: its record
   gets `parent`, and the starter holds it. The one path found that broke this was the window
   retiring a chat whose start was still on the way. The agent got "did not start" while the session
   ran on in `listen` without its parent (#393).
2. **Full control means the subtree's tools.** The parent may send to, read, ask, interrupt, stop,
   end and start over its children. It never answers a child's permission request or question. Those
   go to the person in the child's chat, as point 4 says and ADR 0014 requires. Otherwise an agent
   could grant itself a right through its own child.
3. **`root: true`** on `lotsman_session_start` starts a top-level session on purpose:
   - its record has no `parent`, and nobody holds it;
   - its starter can send to it and read it like any session (ADR 0035, open by default). Like any
     session outside its subtree, it may cancel only a turn its own message started, and it can never
     end it or start it over;
   - it keeps its starter's depth: a root started at depth n counts as depth n + 1, so roots
     cannot chain without end;
   - while it runs, it counts against its starter's `maxChildren`, so roots cannot be started
     without end. A start-over of either side moves that accounting along;
   - the accounting lives in memory, like the rest of the desk's tree. After a restart a root is
     like one of the person's sessions, at depth 0, and counted against nobody;
   - it is refused together with `device`, since a start on another device stays a child there.

## Amendment (2026-12-26): a short list, and ways to the rest (#550)

With 387 sessions and an agent that offers hundreds of models, `lotsman_sessions_list` answered with 113,000
characters, most of which the model that asked did not need.

1. **The default is what matters now**, in one order: sessions that run or wait (at most 8 places), the last failed ones
   (2), the caller's own (2), then the latest, 15 in all. The groups have limits so that none of them hides the
   latest sessions. The answer counts what it leaves out, by status, so a ninth running session is never kept silent.
2. **Arguments reach the rest:** `word` (in the title), `status`, `limit` (up to 100) and `skip`. A search
   by word or status also finds the ended subagents that the plain list leaves out.
3. **Models:** an agent with at most 12 shows all. One with more shows its default, the six used last by any session here
   and a count. `agent="…"` lists every model of that one agent and no sessions; `word` narrows it.
4. **A start checks against every model**, not the short list. An unknown one is refused with up to eight ids that share
   parts of its name, or else with those in use. Lotsman still never picks a near one by itself.
5. **The same rule** holds for `archived=true` and for the list of a paired device. That device tells no failed or ended
   sessions, so asking for them there is refused instead of answered with "none".
6. The tool's description, the server's instructions, Pi's copy of them and the main session's role say how to ask.
   `lotsman sessions` on the command line is for people and stays complete.

A test with 400 sessions and 400 models holds the default answer below 8 KB, as text and as data.
