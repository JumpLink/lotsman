# 32. An agent asks the person, from any chat and any device

- Status: **Accepted**
- Date: 2026-12-14
- Deciders: Pascal Garber
- Related: [ADR 0003](0003-serve-tasks-questions-channel.md) (questions, first answer wins),
  [ADR 0014](0014-agent-control-of-lotsman.md) (no self-approval),
  [ADR 0016](0016-agent-tasks-and-air-extensions.md), [ADR 0023](0023-session-tools-in-every-session.md)
  (session tools, tokens), [ADR 0030](0030-devices.md) (devices),
  [ADR 0068](0068-the-folder-of-a-chat.md) (the same tool proposes another folder for the chat), [plan](../plans/devices.md) step 2.7

## Context

An agent in a window chat that needs a decision has two ways today: end its turn with a question, or
ask through a permission request. The first loses the running turn; the second is a yes/no on a tool
call. A task has `person_needed`, but a window chat does not. Agents with their own ask-the-user UI
show it only where that agent runs.

## Decision

1. **One tool, `lotsman_ask_person`**, served by Lotsman's own MCP server (`lotsman mcp`), so every
   agent gets it the same way: `question`, optional `choices` (at most 6; the person may always type
   instead), optional `context`. The call blocks until the person answers and returns the answer and
   whether it was a choice.
2. **Every chat gets it.** With `sessionTools: "all"` it comes with the session tools. Where the
   person turned them off (`"main"`, `"off"`) the chat's server still gets a token, marked ask-only
   (`LOTSMAN_TOOLS_SCOPE=ask`): it lists only this tool, and the desk refuses every session request
   that token proves.
3. **Fail closed.** No answer is a result that starts with "Not answered" and tells the agent not to
   assume one: the turn stopped, the chat moved on, the agent went away, the window closed, the
   question expired (12 h, the question store's limit), or nobody took it. There is no default, no
   first choice, no shorter timeout that picks. No session tool answers it and no agent does
   (ADR 0014).
4. **In the chat** the question is a card where it was asked: question, context, a button per choice,
   a text field. No button is the default and none holds the focus. Once answered the card stays and
   says the answer, and "Answered on <device>" when it came from elsewhere. The chat counts as waiting
   for the person; the sidebar marks such a row "waits for you", the same mark as for an open
   permission request.
5. **On every device.** The window publishes the question to the question store as a `reply` question
   of user `window` (`W…` ids, like ADR 0030's permission requests), with the choices. `listen`
   mirrors it; a remote answer needs the `reply` right, and `answerQuestion` records it. Because the
   waiting call lives in the window, not in `listen`, the answer text is written to the stored
   question (`reply`) and the window takes it out again the moment it reads it. The origin `listen`
   notes the answering device (`answeredOn`). A choice may be answered by its number. First answer
   wins both ways; the lock screen rule of plan 2.5 applies unchanged (no text while locked).

## Consequences

- No new question kind: `reply` already has the right rights and the "type an answer" surfaces.
- The answer text sits in the `0600` question store for up to one poll of the window (1 s). A window
  that dies first leaves it there until the question is pruned; `cancelStale` closes the question on
  the next window start.
- A long wait depended on the agent's own MCP call timeout; see the amendment below.

## Amendment 2026-12-14: a bounded wait per call, resumed by id

A real test showed pi giving up after a few minutes ("not answered within the timeout period") while
Lotsman keeps the question 12 h. Agents cap an MCP tool call themselves. Found: pi's `mcp.json`
`timeout` is 60 s per request by default and progress notifications reset it (`docs/mcp.md`); the MCP
SDK's default request timeout is also 60 s; opencode's newer MCP core defaults to 12 h
(`DEFAULT_EXECUTION_TIMEOUT` in `packages/core/src/mcp/client.ts`), but the installed v2.4.5 and any
per-server `timeout` may be far shorter. So:

6. **One call waits 30 s** (6 slices of 5 s), below every default above. If the person has not
   answered, the result is "Still open", `status: "pending"` and the question's `id`. The agent calls
   `lotsman_ask_person` again with only `{"id": …}`; that waits on the **same** request: the card stays
   open, nothing is filed or mirrored again. An answer given between two calls waits in the control
   response and is returned by the next call. A malformed id, or an id with other arguments, is refused.
7. **Progress.** After each 5 s slice the server sends `notifications/progress` when the call carried
   a `progressToken`, so agents that reset their timeout on progress (pi) keep the call alive.
   Others ignore it; the 30 s bound covers them.
8. **Fail closed is unchanged.** "Still open" is not an answer and says so; no call returns a guessed or
   default answer. The window's wait is still the 12 h question lifetime.

Not covered: a call chain on an id whose window has gone never ends by itself; the agent decides
when to stop asking.
