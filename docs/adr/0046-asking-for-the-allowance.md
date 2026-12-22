# 46. An agent asks how much of an allowance is left

- Status: **Proposed**
- Date: 2026-12-22
- Deciders: Pascal Garber
- Related: [ADR 0017](0017-usage-indicator.md) (amended: limits are remembered now),
  [ADR 0011](0011-language-first-commands-as-shortcuts.md) (Lotsman's own tools),
  [ADR 0021](0021-the-main-session.md) and [ADR 0023](0023-session-tools-in-every-session.md) (starts),
  [guardrails](../guardrails.md), `packages/core/src/quota.ts`, `app/src/core/quota.ts`,
  `app/src/core/quota-probe.ts`

## Context

A session chooses agent and model for the sessions it starts, but could not see what is left of a
provider's allowance. A session was started on OpenCode Go after its monthly limit was used up, and stalled.

What each source offers, read in the installed code and tried without a login:

| Source | What it offers |
|---|---|
| claude-agent-acp 0.119.2 | `quota: {}` in `initialize`, the request `quota/status` and the push `quota/status_update` (ACP, unstable). Pools with meters: percent used, reset time, status, for the 5-hour window, the week, the week per model, and extra usage. Fed by each `rate_limit_event` and the SDK's experimental usage read. Pushed to every client. Empty until a session had an event. |
| the same, older versions | `_meta["_claude/rateLimit"]` on a `usage_update` (ADR 0017): the window that limits, more with `unifiedWindows`. |
| opencode 2.6.1, ACP | Nothing before a refusal: `quota/status` is "method not found". A used-up Go plan ends the turn with `-32603` and `data` `{errorName: "provider.go-limit", status: 429, retryAfterMs}`. The window's name is only in the message. |
| opencode 2.6.1, its local server | `GET /api/experimental/usage/limits` (`experimental.usage.limits` in its OpenAPI document): for Go, `rolling`, `weekly` and `monthly`, each with `percent`, `limited`, `resetsAt`; also the Console budgets. `null` when the login names no Console workspace, as an API key does. |
| `opencode stats` | Tokens and cost already spent. No allowance. |
| pi 1.9.0, pi-acp | Nothing: neither the RPC commands nor the ACP adapter report an allowance. |

## Decision

1. **One read-only tool, `lotsman_quota`**, in every session that gets Lotsman's server, also one without
   the session tools. Per agent and provider it gives each window with percent used and left, reset time,
   state, and when and from which source it was seen. The state is `ok`, `warning` (from 80 %, or when the
   source says so), `used-up`, `unavailable` or `unknown`.
2. **Unknown is said.** A provider nobody reported on is listed as `unknown` with the reason. A window whose
   reset has passed loses its figures and is `unknown`, not free.
3. **Claude's figures are what its agent pushes.** `quota/status_update` replaces `_claude/rateLimit` as
   soon as an agent sends it. Lotsman does not start a Claude session to get newer figures.
4. **opencode is asked, not its provider.** The tool runs `opencode api --standalone
   experimental.usage.limits` with the program, config and login a session would use. opencode reads its own
   credential and makes the request; Lotsman gets percentages and times. Asked only when the tool is called,
   at most once a minute. The route is experimental: any other answer is `unknown`.
5. **A refusal is remembered** with its end, under the provider of the model that was refused. It is over at
   that time, when a turn on that provider is answered, or when newer figures arrive. One without an end is
   believed for 24 hours. A short burst limit is not an allowance and is not remembered
   (`rateLimitOf(error).usage`).
6. **Providers stay apart.** The provider is the part of the model id before the slash. The free models of a
   provider are an entry of their own, so a used-up Go plan says nothing about them.
7. **Hints, never a refusal.** `lotsman_sessions_list` marks an agent with a used-up provider, and
   `lotsman_session_start` says so in its answer and starts anyway: figures can be old, and extra usage can
   let a turn through. Both read only what is remembered and ask nobody.
8. **Remembered across a restart**, which amends ADR 0017. One file per agent, source and provider in
   `quota/` under the state directory, `0600`, holding percentages, times, window names and provider names.
   No session, no text, no account name, no amount of money. The tier is `derived`. A changed login removes
   the agent's files. ADR 0017 kept limits live only because the indicator needs no more; a limit that lasts
   until next month is worth knowing after a restart. The indicator itself still shows live figures only.
9. **None of an agent's words cross into another session.** Window labels are Lotsman's own, by id; ids and
   provider names pass only as short tokens; a reset more than 400 days ahead is dropped. Stored files are
   checked the same way when read.

## Not done

- **The provider's own endpoint.** opencode's server reads `https://opencode.ai/zen/go/v1/usage` with the
  person's token. Calling it from Lotsman would need that token, and Lotsman reads no agent's credential.
  It would help only where opencode's own route gives no figures. That is the person's decision.
- **Console budgets.** They come as amounts of money with rules about which models they cover.
- **Paired devices.** The figures are this device's.

## Consequences

- With an opencode login by API key, the Go figures stay `unknown` until a turn is refused.
- Claude's figures are as old as the last Claude turn in Lotsman; use elsewhere since then is not in them.
- The signed-in answer of opencode's route is known from its schema, not yet from a live call.
- `quota/status_update` is not in the pinned v1 schema. It is read on the wire channel, field by field, and
  anything unknown in it is skipped.
