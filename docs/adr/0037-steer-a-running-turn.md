# 37. Steer a running turn

- Status: **Proposed** (2026-12-18)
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

The method and the capability are not in the ACP schema (`refs/acp/schema.v1.json`). Reading the
capability means reading `_meta`, which guardrail 4 forbids except for display.

## Decision (proposed)

1. **"Send now" steers when the agent offers it.** With `_meta.steering.supported === true` from
   `initialize`, "Send now" (the button, Ctrl+Shift+Enter, `lotsman_session_send` with
   `interrupt: true`) sends what waits with `_session/steering` instead of cancelling. Without it,
   "Send now" stays cancel-then-send. Stop stays cancel.
2. **Always `idleBehavior: "promptRequired"`.** lotsman never lets an agent start a turn it did not
   ask for with `session/prompt`. `promptRequired` (the turn ended meanwhile) falls back to an
   ordinary `session/prompt`; `failed` or an error keeps the message waiting and says so.
3. **Enter still queues.** A message typed while a turn runs waits and goes out after it, as one
   message (ADR 0010, amended 2026-12-18). Steering is the person's explicit choice, never automatic.
4. **Second exception to guardrail 4.** `_meta.steering.supported` on the `initialize` answer is
   read, as a capability, in one place in `@lotsman/acp`. It is a boolean; anything else counts as
   unsupported. The outgoing `_meta.steering.idleBehavior` is written, not parsed.
5. **The transcript shows it.** A steered message is drawn like a sent one, with the caption "added
   to the running turn", so the record says the turn was not restarted.

## Consequences

- Send now no longer throws away a turn on opencode and pi.
- A new agent gets steering by announcing it, with nothing listed in lotsman (no capability registry).
- A second `_meta` read to keep in mind when the field moves into the schema; then it follows the
  schema and the exception goes.

## Open for the person

- Point 3: should Enter steer by default while a turn runs, with the queue only for agents that cannot?
  Proposed: no. Queueing is what the person knows and liked; steering stays the explicit "Send now".
