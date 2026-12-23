# 43. Session notices and a model the agent moves to

- Status: **Proposed**
- Date: 2026-12-22
- Deciders: Pascal Garber
- Related: [ADR 0016](0016-agent-tasks-and-air-extensions.md) (what only the chat window announces),
  [ADR 0015](0015-parallel-conversations.md) (why a failed turn is on record),
  [guardrails](../guardrails.md)

## Context

When a model's safeguards stop a message, claude-agent-acp does one of two things:

- **Another model answers.** It tells the person so and, when the change lasts, moves the session.
- **Nobody answers.** It sends an explanation with request ids and ends the turn with
  `stopReason: 'refusal'`.

Lotsman showed both as an answer of the agent: a quote block of boilerplate in the first case, a message
like any other in the second, and nothing to go on with.

Read in the code of claude-agent-acp 0.119.2:

- A client that announces `session.notices` gets a `notice` update (`severity`, `title`, `description`).
  Any other client gets the same words as a quote in the answer.
- A lasting change is followed by a `config_option_update` with the full list and the new current model.
- The explanation of a refusal is one `agent_message_chunk` with a `messageId` of its own.
- The category of a refusal (`cyber`, …) is not a field. It is only in the explanation's prose.

`notice` is in the stable v1 schema, but newer than the copy pinned in `refs/acp`.

## Decision

1. **The chat window announces `session.notices`**, together with the AIR extensions. `lotsman start` and
   `listen` do not: they print the answer, and there the words belong into it.
2. **A notice is a compact row**, title first, the rest behind it. It is on record like the answer it
   stands beside. It is narrowed by its top-level fields (`packages/acp/src/notice.ts`), as the AIR
   updates are.
3. **"Now running on X" comes from the option list**, never from the notice's words and never from
   `_meta`. It is written when an update during a turn changes the current model. The notice right before
   it becomes its explanation.
4. **A change for one message is shown in the agent's words.** No field says "for this message only", so
   lotsman does not claim it.
5. **A refusal is told by `stopReason`**, its explanation by `messageId`. The chat says the model declined,
   offers another model, and keeps the explanation behind a disclosure. The category is not guessed from
   the prose. The https pages the explanation names are offered as links with their site's name.

## Consequences

- A session that started this one is told `failed: refusal` (or the kind of limit), not `finished`: the
  session tools read the failed turn from the record.
- MCP start failures, fast-mode and similar notes of claude-agent-acp become rows as well.
- An agent without `messageId` keeps its explanation as a bubble, with the declined turn under it.
- When an agent sends the category as a field, a name for it can go on the row.
- Taking the declined message out of the agent's memory (`_session/rewind`) is a separate change.
