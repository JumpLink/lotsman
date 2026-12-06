# 16. Agent tasks and the AIR extensions

- Status: **Accepted**
- Date: 2026-12-06
- Deciders: Pascal Garber
- Related: [guardrails](../guardrails.md) (2 and 4), `packages/acp/src/air.ts`,
  `packages/core/src/agent-tasks.ts`, `packages/widget/src/task-strip.ts`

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

**Lotsman declares no AIR capability for now** (`LOTSMAN_AIR_CAPABILITIES` is empty, no `_meta` is
sent). `asyncTasks` is the one worth having. It goes in once the permission dialog builds its view from
the call state already received (kind, locations, the diff), so an AIR-shaped request shows at least
what a plain one shows today. That is a follow-up with a test that pins it. The narrowing of the three
`async_task_*` kinds (`air.ts`) and their fold stay in the code, tested, so turning it on is a list edit
plus that dialog change. They stay out of `KnownSessionUpdate`, which mirrors the v1 schema exactly.

**`nativeSubagentSessions` and `backgroundSubagents` are not declared either**, independently of the
above. With child sessions a subagent's permission request names a session id lotsman never opened,
and `AgentSession` drops other ids. Without `backgroundSubagents` the adapter holds the prompt turn
until background subagents end, so the working bar stays up the whole time.

**A foreground Agent/Task call counts as a running task** while it is `in_progress`. It is recognised
by its ACP fields, `kind: think` plus a `rawInput` that carries a prompt, never by `_meta`. The adapter
splits these over updates: the streamed `tool_call` has `kind` and an empty `rawInput`, and the
refinement has the `rawInput` without the unchanged `kind`. `AgentSession` therefore merges each call's
fields (`mergeCallFacts`) before it asks.

**What the person sees.** `agent-tasks.ts` folds the sources into one list per session: id, kind,
title, last step, state, start time. A turn's end stops its subagents; the agent's exit stops
everything; re-binding a session (`session/load`) forgets its list, because the adapter drops its own
without a word. The list is live state and never persisted. The widget draws a strip under the
composer's working bar: "2 tasks running", expandable to one row per task, capped in height for a
360 px screen. It is hidden when nothing runs.

## Consequences

- Background commands (`run_in_background` on Bash) are still not shown until `asyncTasks` is
  declared. A background subagent keeps the turn open, so the working bar shows it, but it gets no row.
- Lotsman cannot stop a single task. The adapter offers `_session/async_task/stop`; a Stop button per
  row would be a request lotsman sends, not a grant.
- Adding an AIR capability means editing `LOTSMAN_AIR_CAPABILITIES` and updating this record. A test
  fails if a subagent capability appears in the list, and another pins that no `_meta` is sent today.
