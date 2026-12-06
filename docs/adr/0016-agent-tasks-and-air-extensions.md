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

Declaring any AIR key also makes the adapter treat lotsman as an AIR client. That mostly adds `_meta`
keys. It also drops a few duplicated fields: a compaction call's `rawOutput`, a repeated identical task
plan, and `_meta` keys on a `tool_call_update` that did not change. Lotsman reads none of these.

## Decision

**Lotsman declares exactly one AIR capability, `asyncTasks`.** This is a deliberate, narrow protocol
extension: one fixed `_meta` value lotsman writes (`LOTSMAN_AIR_META`), and three update kinds it
narrows in `air.ts`. The kinds stay out of `KnownSessionUpdate`, which mirrors the v1 schema exactly
(`scripts/check-schema.mjs`). They arrive on the wire channel like any unknown update. No `_meta` the
agent sends is read, so guardrail 4 holds: writing an advertisement and reading top-level update
fields is not parsing `_meta`.

**`nativeSubagentSessions` and `backgroundSubagents` are not declared.**

- With child sessions, a subagent's permission request names a session id lotsman never opened.
  `AgentSession` files updates by session id and drops other ids, so the subagent's work would vanish
  from the chat. Its questions would reach the gate with an id the chat cannot place. Guardrail 2 must
  hold for every question: shown to the person, `cancelled` if nobody chose. Routing child sessions
  into the parent chat is a larger change and needs its own decision.
- Without child sessions, `backgroundSubagents` would end the turn while subagents still send, and
  lotsman listens for transcript updates only during a turn. Without it, the adapter holds the turn
  until its background subagents end, and the working bar stays up the whole time.

Subagents therefore stay as before: their calls and permission requests come in the parent session.
**A foreground Agent/Task call counts as a running task** while it is `in_progress`. It is recognised
by its ACP fields, `kind: think` plus a `rawInput` that carries a prompt, never by `_meta`.

**What the person sees.** `agent-tasks.ts` folds both sources into one list per session. Each task has
an id, a kind (background job or subagent), a title, its last step, a state and a start time.
`AgentSession` listens for async-task updates for the life of the connection, not per turn. A turn's
end stops its subagents; the agent's exit stops everything. The list is live state and never
persisted. The widget draws a strip under the composer's working bar: "2 tasks running", expandable
to one row per task. It is hidden when nothing runs and stays visible after the turn has ended while
something still runs.

## Consequences

- Another agent that ignores the `_meta` key is unaffected, as ACP requires.
- Lotsman cannot stop a single task yet. The adapter offers `_session/async_task/stop`. A Stop button
  per row is a follow-up; it would be a request lotsman sends, not a grant.
- A background subagent (`run_in_background` on the Agent call) has no row: its call completes at
  once, and the adapter reports its task only in the child-session form.
- Updates outside a prompt turn other than async tasks, such as the tool calls of a turn the agent
  starts on its own, are still not written to the transcript. The strip does show such a turn, as the
  `turn` task the adapter announces.
- Adding an AIR capability means editing `LOTSMAN_AIR_CAPABILITIES` and updating this record. A test
  fails if a subagent capability appears in the list.
