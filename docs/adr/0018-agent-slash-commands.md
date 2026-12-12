# 18. Agent slash commands in the composer

- Status: **Proposed** (implemented; not yet checked in a running window)
- Date: 2026-12-07
- Deciders: Pascal Garber
- Related: [ADR 0011](0011-language-first-commands-as-shortcuts.md) (lotsman's own commands, a
  different thing), [ADR 0015](0015-parallel-conversations.md) (the pool of chats),
  `packages/core/src/slash-commands.ts`, `packages/widget/src/command-menu.ts`

## Context

Agents understand slash commands: `/compact` shrinks a long conversation, `/review` and `/init` start a
workflow, and every installed skill is one too. ACP announces them with the `session/update`
`available_commands_update` (name, description, optional `input.hint`). The way to run one is a
prompt whose text starts with `/name`. The GUI dropped the announcement, so on the phone a person
had to know the name and type it, and `/compact` is what an old, long conversation needs.

Measured on 2026-12-07 with a bare ACP client:

- **`claude-agent-acp` 0.114.0** announces once, on a timer right after the `session/new` (or load)
  answer: 103 entries here, Claude Code's built-ins (`compact` with the hint
  `<optional custom summarization instructions>`, `context`, `init`, `review`, `model`, …), the
  adapter's own `mcp` and `plugin`, and every skill. It filters out what needs a terminal (`clear`,
  `cost`, `login`, …). `/compact` comes back as a tool call titled "Compact conversation" with the
  token counts in `rawOutput`; on an empty session it answers "Error: No messages to compact".
- **opencode 2.4.4** announces twice after `session/new`: six built-ins first (`init`, `review`,
  `goal`, `compact`, …), then the full list with skills. No entry has an input hint. `/compact` is
  reported only as a `session_info_update` carrying an `opencode/compaction` `_meta` marker, because
  lotsman does not offer the `session.compaction` client capability that would turn it into a
  standard `compaction_update`. Lotsman passes `_meta` through without reading it (guardrail 4), so
  the turn ends without a line saying anything was compacted.

## Decision

**Lotsman offers the commands the agent announced, and sending one is an ordinary prompt.** Nothing
is run by lotsman, nothing is added to the agent's list, and a command the agent does not announce
can still be typed.

- **State in core.** `AgentSession` keeps the list per session (bounded like the option lists) and
  emits `onCommands` for the chat on screen. It takes an announcement for any session at any time,
  because Claude's can arrive before the controller knows the new session is its own.
- **A window-wide memory per agent and folder** (`CommandMemory`). Opening a stored conversation
  starts no agent (plan §6), so it has heard no announcement. Until it does, it offers what the same
  agent last announced for the same folder. The folder is part of the key because the list includes
  the project's own skills. The memory is in memory only. A stale entry costs a refusal from the
  agent, never an action.
- **Two ways in, one send path.** Typing `/` in the first column shows up to six matches above the
  entry. They are inline, not in a popover, because a popover takes the focus and closes the phone's
  keyboard. A `/` button in the row under the entry opens the full, searchable list, as a popover
  on a wide window and as a bottom sheet on the phone. In both, a command without an input hint is
  sent at once. A command with a hint is put into the entry as `/name ` for the person to finish. Both go
  through the composer's Enter path, so a command picked while a turn runs is queued like any message.
- **A pick never loses a draft** (`placeCommand`). The strip replaces the `/query` it was opened for.
  The menu replaces only an empty entry or a `/query`. Any other draft is kept, with `/name ` put in
  front and nothing sent. While the composer cannot send, a pick only fills the entry.
- **Keys.** While the strip shows, Enter or Tab takes the first match unless the typed name is a
  command itself (`completionFor`); Shift/Ctrl+Enter stays a line break. Esc hides the strip until the
  text changes and does nothing else that time.
- **No turn context in front of a command.** Hands-free puts a voice instruction before each prompt,
  and the agent runs a command only when the prompt starts with `/name`. A prompt starting with `/` is
  sent without it.
- **Matching is core's** (`matchCommands`): a name that starts with the query, then a part after a
  `:` (a plugin skill), then a name that contains it, then the description. A second `/` makes it a
  path, not a command.

## Consequences

- `/compact` is two taps on Claude (it has a hint, so it fills the entry, then Send) and one on
  opencode.
- A new chat on an agent that has never run in this window offers no commands until its first turn.
- opencode's compaction is not visible in the transcript. Showing it needs either the
  `session.compaction` client capability and a `compaction_update` renderer, or reading opencode's
  `_meta`. That is a separate decision.
- The list is drawn from the agent's words: every label is `useMarkup: false`.
