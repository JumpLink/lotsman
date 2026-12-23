# 51. Subagents of every agent

- Status: **Accepted**: step 1 (the row in the chat), step 2 (its own page) and step 3 (writing to it)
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
  as `session/update` under the child's id. What the child did before the prompt comes wrapped only; a round the client starts in
  an ended child comes under its own id only. A permission request came once, under the child's id for such a prompt.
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

### Step 2: the child in the sidebar

1. **One model, one mark.** A child is a `SessionRecord` with `parent`, like a sub-session, and `agentChild: true`: it
   belongs to the agent. It never has a process of its own. Everything goes over its parent's connection.
2. **One writer.** The controller that holds the parent (`AgentSession`) writes the child's record and transcript, in the
   same batches as its own. Its page (`ChildChat`) is a hosted session without an agent behind it, so a window, a second one
   and a phone reach it on the path they have for every session. When `lotsman listen` hosts, a window writes nothing.
3. **The agent chose the child's id, so the id proves nothing.** A child whose id is its parent's or that of a session open
   here is ignored. A record that exists is continued only if it is a subagent of the same parent and the same agent.
   Otherwise an agent could write into a conversation that is not its own.
4. **What it can do is live state, never in the record**: `view` always, `stop` as the channel that announced it says,
   checked against the agent's capabilities. Never from the agent's name.
5. **Its transcript is the live stream**, with what it was asked to do first, marked as written by the agent. OpenCode does not send
   that text, so it comes from the call that started the child. A replay is not recorded. A later generation continues
   the same record.
6. **Restart.** The record stays. One without an end gets the line that says it stopped when it is opened next, dated like its last
   line. ADR 0045 does not continue it: that is its parent's to decide. *Reset to here* on the parent (ADR 0044) leaves
   it alone. Removing the parent's record removes its children with their transcripts.
7. **No limit counts it**, and it is not retired. The memory limit does see it: its work is in the parent's process.
8. **Never pre-authorized.** Its question stands on its own page and in its parent's chat, one question on two surfaces; the
   first answer of the person counts (ADR 0034). Auto and grants never answer it. A question notifies as the
   parent's does; the end of a child does not.
9. **The sidebar stays quiet.** Children are folded under their parent, whose row says how many run or ask. Unfolded, running ones
   come first, then the five newest ended ones, then "Show older subagents". A row is built when it is first shown.
10. **Reading the list reads no child's transcript** (`SessionStore.all`); opening the child does.
11. **Stop.** OpenCode: `session/close`; the history stays and can be loaded. Claude: `session/cancel`, offered when the spawn
    carries the capability or Lotsman's lines in the adapter say they took hold (`_meta.lotsman.stopSubagent`, by the
    rules of ADR 0037). Otherwise the button is off, with the reason.
12. **The entry is off, with one reason**, where nothing can be written (step 3). The header names the parent and leads back to it.
13. **Reading by agents.** `lotsman_sessions_list` lists a child under its parent with its mark; whoever may read the
    parent may read it. `session_send`, `session_ask` and `session_stop` refuse it. So do `lotsman resume`, `rewind`
    and `cancel`.

Measured with 200 children of 200 lines under one of 20 chats: reading the list at start takes 19 to 27 ms instead of 12 to 14 ms.
No row is built for them, and the time to the first window did not differ (0.5 to 0.9 s in both cases).

Checked in the real window at 360 and 900 px against OpenCode, Claude and pi with scripted local models: open, answer, end and
stop. With the stand-in also over the link to `lotsman listen` (`app/tests/probes/subagent-page.ts`).

### Step 3: writing to it

1. **A message goes over its chat's connection and nowhere else.** The page hands it to the controller that holds the parent
   (`AgentSession.promptSubagent`), which resumes the child once per connection and prompts it. No second process opens it.
2. **Only where the agent takes one**: the channel that announced the child says how (`write: 'resume'`), and the agent must
   offer `session/resume`. The record keeps that as `reattach: 'resume'`, so an ended child can be written to after a restart;
   the running agent is asked again before anything goes out. A host's rule about models holds for the child's own model, and one
   the agent does not name is refused. A supervised chat's children take none: nothing holds them in the
   mode that asks.
3. **A child that works takes the message into its work**: "Send now" joins it, without a stop. One that ended starts again, with
   its row, its count, its Stop and a new line about the end. The agent sends no status for that, so the prompt's answer is the end.
4. **One message at a time.** The agent refuses a second one, so the next waits in the queue as in a chat.
5. **Two channels, one stream.** While a message is open in a child, its updates come on either channel or on both, depending on
   what else runs. Neither can be left out, so twins are matched by content (`twin-updates.ts`): everything but `_meta`, with the call
   id in one form. The same words twice on one channel stay twice.
6. **Its chat is opened first when nothing runs it.** A window opens it unseen, with everything it gives a chat, so the agent has the
   same tools as ever. Otherwise the host opens the stored chat as it does for a phone. The chat's own prompt at that moment waits
   for the same agent instead of loading the session twice.
7. **What goes wrong stands on the child's page**, under the message. If the chat itself cannot be opened, nothing is recorded, and
   only who wrote it sees the message and the reason.
8. **Who may.** The person, and a paired device with the right to start sessions. An agent may not, here or on another device: it writes to the session the
   subagent belongs to.
9. **Its questions stay the person's.** A question asked under the child's own id is treated as the others: labelled, on both
   pages, never answered by Auto or a grant.
10. **Where writing is not possible** (Claude) the entry is off and says why. "Write to its chat instead" opens the parent with
    `Tell the subagent “…”:` in the entry; nothing is sent. That works for Claude: its parent reached a running child and woke an ended one,
    if the model does as asked.
11. **No pictures yet.** Not measured, so not offered.

Measured with OpenCode 2.6.1 beyond the table: a second prompt while one is open is an error ("Session already has an active ACP
prompt"); `session/close` answers the open prompt with `cancelled`, and a resume makes the child writable again; after a restart
of the agent a resume is enough, whether or not the parent is attached.

Checked in the real window at 360 and 900 px with OpenCode and a scripted local model: a message after the end, twice, one into running
work, one after a restart, alone and joined to `lotsman listen`. With Claude the way to the parent.

## Consequences

- pi shows one row per call, also for several subagents at once, and no steps of the single ones. It gets no page: there
  is no child, only a call.
- Lotsman has no way to delete a session yet, and so no undo. The store already removes a parent's children with it.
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
