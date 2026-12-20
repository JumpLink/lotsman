# 41. The messenger is removed, to be designed again

- Status: **Accepted**
- Date: 2026-12-20
- Deciders: Pascal Garber
- Supersedes: [ADR 0008](0008-messenger-channel-as-mcp-contract.md)
- Related: [ADR 0002](0002-assistant-in-continuous-operation.md), [ADR 0003](0003-serve-tasks-questions-channel.md),
  [ADR 0007](0007-profiles-tasks-triggers.md), [ADR 0011](0011-language-first-commands-as-shortcuts.md),
  [ADR 0030](0030-devices.md)

## Context

The messenger let `lotsman listen` ask a question in a chat, through an MCP server the person set
up, and start a run from a message there (`/ask`, `/run`, `/tasks`, `/status`). It was built so work could
go on from a smartphone. Lotsman now runs on the person's Linux phone, and paired devices (ADR 0030)
carry questions and sessions between devices. The concept came too early: it was a second way to
reach the person with its own settings, state files, reply parsing and a remote way to start an agent
with the person's rights, and each messenger session started its own set of MCP servers.

## Decision

Remove it: the channel, the receive loop, chat requests, the confirmation in the chat, the `lotsman
messenger` command and the settings page for both. It is designed again later, on devices, not on a
protocol and a prefix.

What stays, because it was never the messenger: the MCP client (`mcp/client.ts`), `combineChannels` and
`routeChannels`, the person sentences of a question, `localTime`.

## Consequences

- **Old files stay valid.** `channel.messenger` and `messenger` in `channel.active` of `settings.json`,
  and `messengerDetail` and `messenger` in `channels` of a profile, are accepted and ignored. A file that
  failed to parse would be read as the defaults, and the next save would replace everything in it. A
  profile left with no channel reaches nobody; `listen` says so at start. Lotsman does not rewrite the
  person's files, and the next save from the settings page drops the old entries.
- **Left behind on disk, not deleted:** `messenger-cursor.json`, `messenger-refs.json` and
  `pending-requests.json` in the state directory. The last may hold the text of a chat request (mode
  0600). The person may delete them.
- **`lotsman_run` (ADR 0011)** is taken only by the window. A headless `listen` no longer asks in a
  chat, so a request filed while only `listen` runs waits for a window.
- **The chat commands go.** `lotsman status` and `lotsman tasks` remain, and the `lotsman_status` and
  `lotsman_tasks` tools.
- **The "wait for you" minutes** (`personNeededMinutes`) lived in the messenger settings. The default of 30 minutes stays; the call's
  `timeoutMin` and the task's `personNeeded.timeoutMin` still override it.
- ADR 0008 is kept as history and marked removed.
