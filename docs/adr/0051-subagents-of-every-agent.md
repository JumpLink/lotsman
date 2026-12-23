# 51. Subagents of every agent

- Status: **Accepted** for step 1 (the row in the chat), **Proposed** for steps 2 and 3
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0016](0016-agent-tasks-and-air-extensions.md) (Claude's subagents, amended here),
  [ADR 0023](0023-session-tools-in-every-session.md) (Lotsman's own sub-sessions),
  [ADR 0045](0045-interrupted-sessions-go-on.md), [guardrails](../guardrails.md) (1, 2 and 4)

## Context

A subagent of Claude Code showed as a running row in the chat; one of OpenCode showed nothing. The person wants
every agent's subagents, and wants them to be more than a row: they should stand in the sidebar like Lotsman's
own sub-sessions, open, show what was said, and be stopped, answered and written to.

## What the agents send

Measured with scripted local models in throwaway homes: OpenCode 2.6.1 (once more with a real free model),
claude-agent-acp 0.119.2, pi 1.9.0 with pi-acp 0.0.36. ACP v1 itself has no subagents.

| | OpenCode | Claude (AIR form) | pi |
|---|---|---|---|
| Announced by | `opencode/session/child_update`, if the client declares it | `subagent_spawned`, if the client declares it | nothing; a tool call of an extension |
| Text, thoughts, tool calls with input and result | complete, wrapped, on the parent's connection | complete, under the child's id | only progress text in the call |
| Goes on after the turn | always (there is no foreground form) | if started in the background | never |
| Permission request | under the **parent's** id; the call id starts with the child's | under the child's id | none seen |
| History | `session/load` of the child, running or ended | replayed with a `session/load` of the parent, under a new id | none |
| Stop only the child | `session/close` with its id; `session/cancel` does nothing | `session/cancel` does nothing (see below) | no |
| Write to it | `session/resume` or `session/load`, then `session/prompt`, running or ended | refused; the parent can, with its SendMessage tool | no |
| After a load of the parent | silent about a child that still runs | a running child stays known | not applicable |

More about OpenCode:

- Its `subagent` call is `completed` at once, while the child has only started. A nested child names the chat's
  session as `rootSessionId`. A child that ended can run again: `running`, without a second `created`.
- A message to a running child enters its run; one to an ended child starts a new round. Without a load or resume
  first the answer is "session not found". `session/cancel` ends a prompt the client sent, not the child's own work.
- The child's work is one stream, but it can arrive **twice** while a prompt of the client is open in it: wrapped, and
  as `session/update` under the child's id. A permission request came once, under the child's id for such a prompt.
- The parent is told after every round and wakes. If nothing else of it runs, what it then says is not sent.

More about Claude:

- The adapter has a second form, from the subagents RFD (`clientCapabilities.subagents`). There a child has the
  capability `cancel`, and `session/cancel` with its id stops it within milliseconds, foreground or background; the
  parent goes on. A client that declares any AIR key gets the AIR form, and only that has background commands.
- The adapter's own `stopTask` stops a child in the AIR form as well. Tried with a few lines loaded into the
  adapter, the way ADR 0037 does it: `cancelled` came back, and the parent went on.
- A follow-up of the parent to an ended child is announced as `<child id>:generation:2`.

pi has no subagent tool of its own. Its example extension takes `{agent, task}`, or a list under `tasks` or `chain`, and
is one tool call however many it starts. gemini-cli, qwen-code, kilocode and cline were not measured.

## Decision

### Step 1: one row for each, in the chat

1. **One normalised path.** `@lotsman/acp`'s `child-sessions.ts` turns OpenCode's channel into the same
   `SubagentUpdate` Claude's extension gives. `agent-tasks.ts` folds it; the widget knows one kind of subagent and
   no agent's name. Another agent's channel is another branch in that file.
2. **Without a channel, the call is the row**, recognised by the shape of its input: `subagent_type`, a prompt with a
   description on a `think` call, or `{agent, task}`. The last line of its text is the step. Never its title.
3. **Every chat declares `opencode/child-session-updates`**, as it declares AIR: in the window and where `lotsman listen` hosts
   it. `lotsman start` and the one-turn tasks of `listen` wait for one turn and declare neither. No `_meta` of an agent is
   read (guardrail 4): ids, title and status are top-level fields.
4. **A child's question is known by its call id.** It is matched against the child ids the agent announced. The card
   then names the subagent, and neither Auto nor a stored grant answers. Before this, Auto could answer an OpenCode
   subagent's edit without a label. An "always" given to a child is kept for that child only.
   A child announced while another conversation is open is known too. A call id that names a session nobody announced is asked
   as "another session". A host's own rules see the title with and without the name in front.
5. **The end is a line in the transcript** ("Subagent failed after 3 min: …") when the subagent outlives its call. This
   holds for Claude's background subagents too.
6. **A child the agent goes silent about is dropped** on a load of its parent (`lostOnLoad`), or its row would run for ever.

### Step 2: the child in the sidebar (proposed)

1. **One model, one mark.** A child is a `SessionRecord` with `parent`, like a sub-session, and `agentChild: true`: it
   belongs to the agent. It never has a process of its own. Everything goes over its parent's connection, so two
   processes never write one session.
2. **What it can do is live state, never in the record**: `view` always, `stop` and `write` as the channel that
   announced it says, checked against the capabilities of the agent (`sessionCapabilities.close`, `resume`), and
   taken back when the agent refuses. Never from the agent's name.
3. **Its transcript is written from the live stream**, the start prompt first. While a prompt of the client is open in a
   child, only the updates under its own id are taken, so nothing stands there twice. A replay is not recorded for a child
   Lotsman already has. A later generation continues the same record.
4. **Restart.** The record stays. One that was running is marked as stopped, because its agent ended. ADR 0045 does not
   continue it: that is its parent's to decide. It goes when its parent is deleted.
5. **No limit counts it**, and it is not retired. The memory limit does see it: its work is in the parent's process.
6. **Never pre-authorized.** Its question stands in its own page and in its parent's, one question on two surfaces; the
   first answer of the person counts (ADR 0034). Auto and grants never answer it.
7. **The sidebar stays quiet.** Children are folded under their parent. The parent's row says how many run or ask. Unfolded,
   running ones come first, then the five newest ended ones, dimmed, then "Show all".
8. **Stop.** OpenCode: `session/close`; the history stays and can be loaded. Claude: `session/cancel`, offered when the spawn
   carries the capability or Lotsman's lines in the adapter say they took hold. Otherwise the button is off, with the
   reason.
9. **Reading by agents.** `lotsman_sessions_list` lists a child under its parent with its mark; whoever may read the
   parent may read it. `session_send` and `session_stop` refuse it until step 3.

### Step 3: writing to it (proposed)

OpenCode: resume the child on the parent's connection, then prompt. After a restart the parent's agent is started first.
Where writing is not possible (Claude, pi) the entry is off, says why, and offers a message to the parent instead, with the
subagent named. That works for Claude: it reached a running child and woke an ended one, if the model does as asked.

## Consequences

- pi shows one row per call, also for several subagents at once, and no steps of the single ones. It gets no page: there
  is no child, only a call.
- Subagents in `lotsman start` and in a task of `listen` stay invisible.
- The lines in Claude's adapter are a second reason to have them. They do nothing when the adapter looks different.

### Upstream (opencode, file by hand)

- A child's permission request names only the parent's session outside `_meta`.
- After `session/load` of a session with a running child, no update of that child is sent.
- A turn the parent starts by itself has no start and no end, and is not sent at all after a prompt to an ended child.
- `session/close` is the only way to stop one child, and that is not documented.
- With a prompt open in a child, its updates can arrive twice.

### Upstream (claude-agent-acp, file by hand)

- The AIR form grants no `cancel` for a child; the RFD form does.
