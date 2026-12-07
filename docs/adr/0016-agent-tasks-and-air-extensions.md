# 16. Agent tasks and the AIR extensions

- Status: **Accepted**
- Date: 2026-12-06 (revised 2026-12-06: AIR declared)
- Deciders: Pascal Garber
- Related: [guardrails](../guardrails.md) (2 and 4), [ADR 0015](0015-parallel-conversations.md),
  `packages/acp/src/air.ts`, `packages/acp/src/received-calls.ts`, `packages/core/src/agent-tasks.ts`,
  `packages/widget/src/task-strip.ts`

## Context

A person could not see that the agent was still working. `claude-agent-acp` reports a
`run_in_background` command `completed` as soon as it detaches, and a subagent (an Agent/Task tool
call) showed one dim "Running" word in the transcript. Once the prompt turn answered, the working bar
was gone too.

The adapter (0.114) has JetBrains "AIR" extensions for this. A client opts in by declaring
`clientCapabilities._meta.jetbrains.air = { version: 1, capabilities: [...] }` in `initialize`:

- `asyncTasks`: `session/update` kinds `async_task_spawned`, `async_task_progress` and
  `async_task_state_update` for background commands, workflows and turns the agent starts on its own.
  They name the parent session and keep coming after the prompt response. Subagent tasks are not among
  them.
- `nativeSubagentSessions`: each subagent becomes a child session. Its tool calls, messages **and its
  `session/request_permission`** carry the child's session id; the parent gets `subagent_spawned` and
  `subagent_state_update`.
- `backgroundSubagents`: the prompt turn ends while background subagents still run; their updates
  and requests arrive after the prompt response.

Declaring **any** AIR key makes the adapter treat lotsman as an AIR client, and that changes far more
than it adds (measured in the 0.114 source, `tool-calls/renderer.js`, `file-edit.js`, `v1/acp-agent.js`):

- `session/request_permission` carries only the call id, title and `rawInput`: no `kind`, no
  `locations`, no content. `rawInput` itself loses a Write's `content` and an Edit's
  `old_string`/`new_string`. Lotsman's permission dialog shows kind, locations and `rawInput`, so it
  would ask about an edit without showing the path or the change. That weakens guardrail 2.
- A subagent's message and thought chunks are no longer forwarded to the parent session.
- Read and search results lose their text content, and `rawOutput` handling changes.

## Decision

**Revised 2026-12-06: the chat window declares `asyncTasks`, `nativeSubagentSessions` and
`backgroundSubagents`.** The person runs subagents with `run_in_background`, and those were invisible:
the Agent call completes at once and the prompt turn ends while they work. The first version of this
record declared nothing, for the three reasons above. Each is now handled:

- **The permission view is built from the call state already received.** `AcpClient` keeps each open
  tool call per session as its updates arrive (`received-calls.ts`) and completes a request before any
  gate sees it: the kind, locations, title, content and `rawInput` the request leaves out are taken from
  the call's earlier updates; a field the request carries wins. `permissionView` lists a `diff` whose
  text the raw input does not show (`changes`), so the dialog, the card, the terminal and `listen` show
  the path and the change of an AIR-shaped request. A plain request reaches the gate unchanged and
  projects exactly as before. Tests pin both.
- **Every permission request is put to the person in the chat** (guardrail 2). `AgentSession` keeps a
  map child session → parent for each `subagent_spawned` sent in a session it holds (its own or its
  turn's, or a child of one). A request from a known child is asked in the parent's chat, labelled with
  the subagent's name in the view and in the transcript line. A request naming a session the chat cannot
  place (a subagent whose spawn has not arrived, an opencode child) is **not** cancelled: it is asked in
  the chat too, labelled "from another session". A request from elsewhere is never answered by Auto mode
  or by a stored grant; a grant stays keyed by, and valid for, the session that gave it. A host's own
  confirmation still applies, because it asks a person. The card shows the capped `rawInput` whenever no
  tool line in the transcript shows the call (always for a subagent or another session), and says when
  an edit's change was not sent at all. A request is completed on arrival, before it waits in the queue;
  when no call with its id is known in its own session, the one open call with that id on the connection
  is used, if there is exactly one (a subagent's call streamed before its child was announced).
- **Background subagents outlive the turn, so the listeners do too.** Every update is read by one
  listener for the connection's lifetime. Inside a turn it goes the turn's way; outside one, an update
  of the held session (the agent's follow-up to a subagent's report: text, tool calls) is recorded and
  drawn the same way, with no prompt to filter an echo of. A load's replay is not, because the held
  session changes only once the load has answered. The adapter announces such an out-of-turn model turn
  as an async task ("Claude is working"), so the strip shows that the agent works; the composer itself
  stays idle. A permission request outside a turn is shown and answered like one inside it. `AgentSession.permissionWaiting` and `tasksRunning` feed the
  chat facts, so a hidden chat whose subagent still runs or asks is not retired (ADR 0015).

**Only the chat window declares them** (`AcpClientOptions.airExtensions`, set by `AgentSession`).
`lotsman start` and `listen` wait for one turn and map no child sessions; with `backgroundSubagents`
their turn would end while a subagent still works. They declare nothing, and their gates still get
completed requests.

**What the strip shows.** `agent-tasks.ts` folds three sources into one list per session: background
jobs (`async_task_*`), subagents announced as child sessions (`subagent_spawned` → running,
`subagent_state_update` → ended; their tool call titles are the row's last step) and foreground
Agent/Task calls of an agent without the extension (recognised by `kind: think` plus a prompt in
`rawInput`, never by `_meta`, merged across split updates with `mergeCallFacts`). A call and a child
session with the same delegation prompt are one row. A turn's end stops the call rows only; a child
session's row ends on its state update (looked up by the child, so it also lands after a switch to
another conversation) or on the agent's exit. Re-binding a session forgets its rows except running child
sessions: AIR never announces a child again after a load. A finished child is dropped from the map. The list is
live state and never persisted; the strip is hidden when nothing runs.

## Consequences

- An AIR client gets less in some updates (measured in the 0.114 source): a Read's or search's result
  text is not sent, and `rawOutput` is sent only when no other field carries the result. The transcript
  shows those calls without their output.
- A child session's transcript is not written into the parent's record; the task row is what the parent
  shows of it. A decision about a subagent's request is recorded in the parent's record, labelled.
- Stop during a turn cancels every open question of the chat, a background subagent's too; the adapter
  answers that subagent with a refusal and it goes on.
- Lotsman cannot stop a single task. The adapter offers `_session/async_task/stop`; a Stop button per
  row would be a request lotsman sends, not a grant.
- Adding an AIR capability means editing `LOTSMAN_AIR_CAPABILITIES` and this record; a test pins the
  list and that nothing is declared without `airExtensions`.
