# 20. A context limit per agent

- Status: **Proposed** (implemented and unit-tested; not yet checked against a live compaction)
- Date: 2026-12-07
- Deciders: Pascal Garber
- Related: [ADR 0017](0017-usage-indicator.md), [ADR 0015](0015-parallel-conversations.md),
  [guardrails](../guardrails.md) (4), `packages/core/src/context-limit.ts`,
  `packages/core/src/usage-state.ts`, `app/src/frontends/gui/preferences.ts`

Number 0019 is held by the session-rename ADR, in flight at the time of writing.

## Context

The usage indicator (ADR 0017) shows how much of the context window is free. On a 1M-token model
that number says little: long before the window is full, a person may want the agent to compact
(summarise the conversation and go on with less), because a smaller context is cheaper, faster and
keeps the model on topic. Claude Code compacts on its own when it nears its threshold; lotsman did
not let a person move that point, and the indicator measured against the whole window either way.

What the agents offer, measured in their code:

- **Claude Code** (through claude-agent-acp) reads `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, a token count
  of at least 100k, and compacts as if the window were that large. The `size` it reports in
  `usage_update` stays the model's window, and the adapter never reports the compaction point.
  claude-agent-acp also accepts a per-session environment in `session/new` as
  `_meta.claudeCode.options.env`.
- **OpenCode 2.4** takes `size` from the model's `limit.context` (models.dev, or
  `provider.*.models.*.limit.context` in its config) and keeps compaction under `compaction`
  (`auto`, `buffer`, `keep.tokens`) in its own config file. It has no environment variable for it.

## Decision

**A per-agent "Context limit" setting in Preferences, for Claude Code, passed as
`CLAUDE_CODE_AUTO_COMPACT_WINDOW` in the launcher's environment.**

- **Stored** in `settings.json` as `contextLimits: { "<agent id>": tokens }`. Absent means the
  agent's default. The parser refuses a value under 100k: Claude Code would ignore it, and a
  setting with no effect is a lie on screen.
- **Offered** in Preferences → Agent → Context limit: Agent default, 200k, 400k, and Other with an
  entry that takes `300k`, `1.2M` or a plain count. A typed value is checked against the window the
  chat on screen last reported: a limit above it would never be reached. Radio rows, not a combo
  row, for the reason the agent choice uses them: every option is visible at 360 px.
- **Passed through `AgentCommand.env`**, not through `session/new` `_meta`:
  - lotsman sends no `_meta` on any session call. Writing a Claude-only `_meta` key would add a
    second agent-specific channel next to guardrail 4's opaque one.
  - Sessions are opened in seven places (the chat, tasks, prechecks, questions, requests, jobs,
    the CLI). The launcher's environment is the one place every one of them, and every
    `session/load` and `session/resume`, goes through.
  - Each chat runs its own process (ADR 0015), so "per process" is "per chat" already.
  - On a Flatpak `toHostCommand` turns the environment into `flatpak-spawn --env=`, so it reaches
    the host's agent unchanged.
- **The chat's agent process reads it once, at start.** `AgentSession` asks for the setting each
  time it starts a process. A process that is running keeps the limit it was started with:
  `#connect` treats a launcher that differs only in this variable as the live one. A changed
  setting therefore never restarts a conversation unasked, and never makes the chat forget the
  agent's rate limits as a login change does. To apply a change at once, Preferences restarts the
  chat on screen between turns (`restartAgent`, the same restart a provider change uses); during a
  turn it says the change waits for the next start. Other chats pick it up when their agent starts
  next: on app restart or after a failure.
- **The indicator measures against the limit in effect.** `contextLimitOf` reads the limit back
  from the command the process was started with, or from lotsman's own environment, which the agent
  inherits. When that limit is below the reported `size`, the line says "X % free until
  auto-compact" and the popover lists both the room until compaction and the context window. A
  limit at or above the window changes nothing and is not drawn. The math is in
  `usageView(state, now, compactAt)`, unit-tested on GJS and Node.
- **OpenCode: read-only, and not read yet.** Showing its compaction point would mean finding and
  parsing its JSONC config across global, project and `OPENCODE_CONFIG` layers, and lotsman would
  still be guessing which layer wins. That is not cheap, so the indicator keeps measuring against
  OpenCode's reported `size`. **lotsman does not write OpenCode's config:** it is the person's own
  file. A bundled copy's config is isolated and blanked on purpose (`isolation.ts`), and a write
  there would be a second source of truth for a setting OpenCode already owns.

## Consequences

- A person on a 1M Claude model can say "compact at 400k" once and see the room left before that
  point, in every chat started after the change.
- The CLI (`start`, `resume`) reads the same setting, so a turn there compacts where a chat would.
- The value travels in a process environment, which is visible in a process listing. It is a
  number, never a credential, so this does not touch the privacy rules.
- `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` (a 200k window that `size` follows) is a different knob. It
  is not offered here; the presets cover the same need without changing which model runs.
- If claude-agent-acp ever reports its compaction point, the indicator should prefer the report and
  this setting should only write.
