# 37. Steer a running turn

- Status: **Accepted** (2026-12-22, proposed 2026-12-18)
- Date: 2026-12-18
- Deciders: Pascal Garber
- Related: [ADR 0010](0010-conversation-mode.md) ("The queue", point 12 "Send now"),
  [ADR 0017](0017-usage-indicator.md) (the one `_meta` read so far), [guardrails](../guardrails.md)
  (4: `_meta` is passed through), issue #322, #308 (Send now cancels), #307 (no background tools
  over ACP)

## Context

"Send now" cancels the running turn and sends what waits (ADR 0010 point 12). The agent loses the
work of that turn: a tool call half done, an answer half written. Both agents lotsman runs most
can do better. Measured 2026-12-18 on opencode (its bundled `acp` command) and pi-acp 0.0.36:

- `initialize` answers with a top-level `_meta: { steering: { supported: true } }`.
- A request `_session/steering` with `{ sessionId, prompt, _meta?: { steering: { idleBehavior } } }`
  adds the prompt to the running turn and answers `{ outcome: "injected" }`.
- With no turn running and `idleBehavior: "promptRequired"`, both answer
  `{ outcome: "promptRequired", reason: "noRunningTurn" }` and start nothing.
- Without that flag pi-acp starts a turn of its own and answers `{ outcome: "startedNewTurn",
  detached: true }`. No `session/prompt` belongs to that turn, so lotsman would have no answer that
  ends it. That is the "shown running" state of #333 by design, and it must never happen.

Measured 2026-12-22 on claude-agent-acp 0.119.2, which offers the same:

- A message sent 4 s into a 25 s script is `injected` 2 s later, and read only when the script has ended.
  The script is not touched and the turn is one turn. `session/cancel` kills the script.
- A message sent while the model writes is read when that answer, with the tools it starts, is done.
- After a cancel Claude has forgotten a message it had not read; opencode still knows it.

The method and the capability are not in the ACP schema (`refs/acp/schema.v1.json`). Reading the
capability means reading `_meta`, which guardrail 4 forbids except for display.

## Decision

1. **"Send now" steers when the agent offers it.** With `_meta.steering.supported === true` from
   `initialize`, "Send now" (the button, Ctrl+Shift+Enter, `lotsman_session_send` with
   `interrupt: true`) sends what waits with `_session/steering` instead of cancelling. Without it,
   "Send now" stays cancel-then-send. Stop stays cancel.
2. **Always `idleBehavior: "promptRequired"`.** lotsman never lets an agent start a turn it did not
   ask for with `session/prompt`. `promptRequired` (the turn ended meanwhile) falls back to an
   ordinary `session/prompt`; `failed` or an error keeps the message waiting and says so. **Until the
   agent has answered, the message is blocked, without a timeout**: one freed earlier, by a slow upload
   for example, reaches the agent twice.
3. **Enter still queues.** A message typed while a turn runs waits and goes out after it, as one
   message (ADR 0010, amended 2026-12-18). Steering is the person's explicit choice, never automatic.
4. **Second exception to guardrail 4.** `_meta.steering.supported` on the `initialize` answer is
   read, as a capability, in one place in `@lotsman/acp`. It is a boolean; anything else counts as
   unsupported. The outgoing `_meta.steering.idleBehavior` is written, not parsed.
5. **The transcript shows it.** A steered message is drawn like a sent one, with the caption "Added
   to the running turn", so the record says the turn was not restarted (`steered` on the entry).
6. **A message that waits for a tool says so.** While a tool holds it, a line over the composer names the
   tool and offers **"Stop and send"**, the second choice: the turn ends and the message goes out again,
   because an agent may have forgotten it. The record then has one line that it was not read and one that
   it was sent again, not a second copy. `packages/core/src/steering.ts` says what counts as unread; a
   tool that starts while the agent is still being asked counts, as "may" when no `messageId` says more.
   Messages are named by an id their surface gives them, so a surface only ever repeats its own, and
   several unread ones go out as one.
   - **Given while a question is open, a message is read last**: claude-agent-acp then hands it over with
     priority `later` (read in 0.119.2), after everything that runs and not after the answer. Nothing on the
     wire says when that is, so it counts as unread until the turn ends, and the record says "may".
   - **A turn that ends without reading it** (Stop, an agent that exits, an error) says so in the record,
     and the chat that sent it offers "Send again".
7. **What is not steered goes the old way.** A slash command runs only at the start of a turn, and an
   image needs an agent that takes images: "Send now" cancels and sends those. So does a message the agent
   answers with `promptRequired` while our turn still runs.
8. **On a paired device** a person's message steers with the right `start`, like a prompt. An agent there
   may not: the turn is not its own, and the desk refuses it.

9. **Claude's running script goes on in the background** (added 2026-12-22). Claude Code moves a command
   there when a message comes with priority `now`; the adapter can send one but offers no way to ask for it.
   So lotsman loads a few lines into the adapter's process that let its own `_meta.lotsman.background` ask,
   and that announce themselves in the `initialize` answer
   (`packages/core/src/agents/claude-background.ts`). An adapter that looks different is left alone and
   steers the plain way, with the line of point 6.
   - Asked for only while **exactly one** call is open and it is a complete command. While Claude writes,
     the same message cuts its answer off; with two commands, the second is dropped unrun. Both measured.
   - Used only for a command that **has started**. Before that the message would drop it: measured 0.1 to
     0.6 s after its input was complete, and later while a permission check ran. The ACP wire says nothing
     between a command's input and its result, but the adapter hears `task_started`, about 3 s into the
     command. So the request names the call, the lines look it up in the adapter's `liveBackgroundTasks`,
     and the answer says whether the command moves. If not, the message waits as in point 6; no delay is
     guessed.
   - The transcript says that the script goes on, or that it failed or was not run to its end. Nothing ends
     in silence, however late it comes. After 10 s without either, only the waiting line gives up, and
     "Stop and send" comes back.
   - Claude Code itself stops a moved command after 30 minutes in the background, plus the timeout it was
     started with. The transcript then says "stopped" (ADR 0016).
   - Off with `LOTSMAN_CLAUDE_BACKGROUND=0` (or `false`). To be removed when the adapter takes the wish itself.

   Considered: a fork of the adapter (a release to follow every few days), the SDK's `backgroundTasks()`
   (measured: it moved nothing, with and without the call's id), patching the installed file (it is the
   person's), and a wrapper program (needs the adapter's path on the host, from inside a Flatpak).

## Consequences

- Send now no longer throws away a turn on opencode and pi.
- A new agent gets steering by announcing it, with nothing listed in lotsman (no capability registry).
- A second `_meta` read to keep in mind when the field moves into the schema; then it follows the
  schema and the exception goes.

- "Send now" no longer means "at once": a long script still comes first, which is why point 6 exists.
- A press right after a steered message is not taken as Stop (the double-tap guard of "Send now").
  Escape and a host that cancels are never guarded.
- Only the chat that sent a message can send it again; another one on the same session shows the line
  without the button.
