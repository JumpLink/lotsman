# 44. Background commands and watchers for agents that have none

- Status: **Proposed** (2026-12-22, nothing is built)
- Date: 2026-12-22
- Deciders: Pascal Garber
- Related: [ADR 0003](0003-serve-tasks-questions-channel.md) (a yes is one use),
  [ADR 0011](0011-language-first-commands-as-shortcuts.md) (`lotsman_run`, content is data),
  [ADR 0014](0014-agent-control-of-lotsman.md) (no self-approval),
  [ADR 0016](0016-agent-tasks-and-air-extensions.md) (the task strip),
  [ADR 0037](0037-steer-a-running-turn.md), [guardrails](../guardrails.md) (1 and 2)

## Context

Claude starts a script in the background, goes on, and is woken when it ends; its Monitor tool wakes it
for each line a command prints. The chat shows both (ADR 0016). opencode offers nothing of the kind over
ACP (#307, [roadmap](../roadmap.md)), and pi was not seen to. There a long build holds the turn, and
"tell me when the server logs an error" is not possible.

Lotsman already has the parts: an MCP server in every chat, a window that asks the person before it runs
what an agent proposed (`lotsman_run`), a strip that shows such work and lines that say how it ended.

**The danger is a way around the agent's permission question.** An agent that must ask before each shell
command must not get a second shell that does not ask. A command Lotsman runs also has none of the
agent's sandbox.

## Decision (proposed)

1. **Three tools** on Lotsman's own MCP server: `lotsman_background_start` (`command`, `name`, optional
   `cwd` inside the session's folder, `wake: "end" | "line"`, optional `match` for lines),
   `lotsman_background_read` (the newest output) and `lotsman_background_stop`. The last two reach only
   what this session started.
2. **Every start needs the person's yes**, on the card `lotsman_run` uses: the whole command, the folder,
   when it wakes the agent. One yes is one start. No "always", Auto mode and stored grants do not answer
   it, and with nobody to ask nothing runs. The card says that the command runs outside the agent's
   sandbox. On a paired device it needs the right `grant`, like any permission.
3. **The session host owns the process**, not `lotsman mcp`, which ends with its agent. It runs in its own
   process group; Stop and the end of the session end the whole group. The chat says so before a session
   with a running script is closed. After a restart of the host the transcript says that it was stopped.
4. **Waking is a prompt from Lotsman, marked as one.** Only when no turn runs; during a turn it waits in
   the queue and never steers. The transcript shows the line of ADR 0016 ("The watcher … reported
   something"), not a bubble of the person. The output goes to the agent as quoted data, cut to the last
   lines, with the note that it is output and no instruction (ADR 0011, point 7).
5. **A watcher cannot run away with the quota.** Lines within 30 s are one event, a watcher wakes the agent
   at most 20 times, then it asks the person whether to go on. It ends after 24 h.
6. **Output is a file** in the state directory, mode `0600`, capped at 10 MiB, deleted with the session.
   It is never in the transcript or the log.
7. **Only for agents without their own.** An agent that announces `asyncTasks` in `initialize` is not
   offered the tools: two ways to do one thing means the worse one gets used. This would be a third read
   of the agent's `_meta`, as a capability like ADR 0037's.

## What was considered instead

- **ACP's `terminal/*` client methods.** The agent runs its commands in terminals the client owns. That
  fits better, since the agent's own permission question stays in front of it, but it does not wake
  anybody, and `terminal` is `false` in Lotsman on purpose. Worth looking at again when opencode or pi
  send a command to the background there.
- **Reusing the agent's yes for its shell tool.** Lotsman cannot tell which yes covers which command, and a
  session is a scope, not a permission (guardrail 1).
- **Tasks (`lotsman_run`).** They are written down by the person beforehand and start a session of their
  own. This is a command the agent needs now, in its own conversation.

## Consequences

- One question more per background command. An agent that starts ten asks ten times; that is the price.
- Lotsman becomes a process supervisor in a small way: groups, output caps, ends on record.
- Waking costs model calls that nobody typed. The limits of point 5 are guesses to be corrected from use.

## Recommendation

**Build it in two steps, and wait with the second.** First `wake: "end"` alone: start, read, stop, and one
prompt when the script has ended. It covers the long build, wakes the agent once at most, and point 5
is not needed. Then use it with opencode for a few weeks. Add `wake: "line"` only if a watcher was really
missed: it is the part with the open numbers and the running cost. Claude keeps its own tools either way.
