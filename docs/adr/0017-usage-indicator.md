# 17. The usage indicator

- Status: **Proposed** (implemented and unit-tested; not yet checked against a live rate limit)
- Date: 2026-12-07
- Deciders: Pascal Garber
- Related: [guardrails](../guardrails.md) (4), [ADR 0016](0016-agent-tasks-and-air-extensions.md),
  `packages/core/src/usage-state.ts`, `packages/core/src/usage.ts`,
  `packages/widget/src/usage-indicator.ts`

## Context

Pascal wants to see, in the chat, how much context is still free before the window is full, how
close he is to his plan's limits, and what the session has cost. It has to work for Claude Code
(claude-agent-acp) and for opencode alike.

Lotsman's `UsageUpdate` type had `inputTokens`/`outputTokens`/`cacheReadTokens`/`cacheWriteTokens`,
a shape the v1 schema no longer has. The schema's `usage_update` carries `used` (tokens in
context), `size` (the context window) and an optional cumulative `cost`. Measured in the agents'
own code:

- **claude-agent-acp 0.114** sends `used`/`size` on every streamed message of a turn, `cost` once
  after the result, and the SDK's rate-limit info (`SDKRateLimitInfo`: `status`
  allowed/allowed_warning/rejected, `rateLimitType` five_hour/seven_day/…, `utilization` as a
  fraction, `resetsAt` in epoch seconds, the overage fields) in `_meta["_claude/rateLimit"]`. Its
  `_meta` patches what the client holds: a limit is sent once and not repeated on the next update.
- **opencode 2.4** sends `used`, `size` (the model's context limit) and `cost` (the session's plus
  its subagents') once after each turn. It reports no limit.

The only usage line on screen was a transcript line with the cost.

## Decision

**A live usage line above the composer, decided in core and drawn by the widget.**

- `core/usage-state.ts` folds each `usage_update` into a `UsageState` field by field, so a limit
  survives the context updates that follow it, and turns the state into a `UsageView`: every
  sentence, the severity and the headline are decided there and unit-tested on both runtimes.
- **Context** is shown as what is still free: a level bar and "62 % free", rounded down, because
  overstating the room left is the error that costs the person something. Under 20 % free it warns.
  claude-agent-acp starts from a 1M placeholder `size` and asks Claude Code for the real window
  (`getContextUsage`) right after `session/new`; that answer usually lands before the first result,
  so the placeholder is rarely drawn. Where the agent compacts on its own is a lotsman setting,
  not a report: [ADR 0020](0020-context-limit.md).
- **The headline limit** is the worst one, then the fullest: "5 h: 40 %, resets 07:00". It warns at
  `allowed_warning` or 80 % utilization. It is an error when the agent says requests are refused
  (`status: rejected`), or when the limit is reached and extra usage is out of credits. A window
  whose reset time has passed is left out until it is reported again, and a refusal past its reset
  is over: the view names its next reset time and the widget redraws then (one GLib timeout,
  removed when the chat shuts down). The bars in the sheet take the same warning and error colours.
- **Cost** is shown to the cent ("0.42 USD", "<0.01 USD"); the transcript keeps four places.
- A tap opens every figure: a popover on a wide window, a bottom sheet on the phone (the config row's
  `openMenu`).
- **A part the agent did not report is not drawn.** opencode's line has context and cost and no
  limit; nothing is shown before the first report.
- **Limits are per window and agent, context and cost per session.** Each chat runs its own agent
  process (ADR 0015), but a rate limit belongs to the account. So the window holds one `LimitMemory`,
  keyed by the agent's id, and every chat on that agent shows it and redraws when it changes: a
  refusal heard in one chat shows in all of them. When a chat's agent is restarted after a login, or
  replaced by another command, that agent's limits are forgotten, because the new login may be
  another account (a subscription before, an API key after). Context and cost are the session's own:
  a chat keeps the figures of the session its agent holds. All of it is live state, never persisted.
  *Amended by [ADR 0046](0046-asking-for-the-allowance.md): the limits are also remembered in the state
  directory, for `lotsman_quota`. The line still draws only what it heard live; with several accounts the sheet
  draws the remembered figures of each ([ADR 0056](0056-several-accounts-for-one-agent.md)).*
- **The transcript records the turn's account only**: an update with a cost becomes
  `usage: context 76000/200000, 0.4213 USD`. Recording every streamed context update would write
  dozens of lines per turn into `sessions.json`.
- `UsageUpdate` follows the schema: `used` and `size` required, `cost` optional, the old token fields
  removed because no agent lotsman runs sends them.

**Amendment to guardrail 4 ("`_meta` is passed through, never parsed").** `usage-state.ts` reads one
key of the agent's `_meta`, `_claude/rateLimit`. It is display only and gates nothing; every field is
narrowed on its own and anything missing, malformed or unknown is skipped, never an error. No other
`_meta` key is read. The guardrail's purpose, that an unknown extension never breaks lotsman, holds.

## Consequences

- opencode shows no limit until it reports one; nothing here guesses a plan's limits.
- A limit is only as fresh as the agent's last report. Claude Code reports one when a request crosses
  a threshold, so an idle chat can show a figure that is hours old; the reset time beside it says
  when it stops being true, and the row disappears after it.
- Old stored transcripts keep their `usage: in …, out …` lines. Since the indicator shows the usage,
  the chat draws no usage line, old or new (`toTranscriptItems`); the record and `lotsman sessions`
  still hold every one.
- `unifiedWindows` (every window on every observation) is not in the SDK's public type. It is read
  when present, so the sheet lists every window once claude-agent-acp passes it through.
