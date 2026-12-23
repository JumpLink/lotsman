# Pi as a third agent

Status: **built.** Lotsman offers [Pi](https://pi.dev) next to opencode and Claude Code, through an ACP adapter:

```
Lotsman → pi-acp → pi --mode rpc (one process per session)
```

The adapter is `pi-acp` on npm (MIT, binary `pi-acp`, 0.0.36 when this was written). It starts the
person's own `pi` from `PATH`, so both must be installed. Like Claude Code, Pi is **host only**: lotsman
never bundles or installs it.

## Install and sign in

```bash
npm install --global @earendil-works/pi-coding-agent pi-acp
```

`pi-acp` needs Node 22+ and a `pi` of v0.99.0 or newer. Sign in with Pi's own flow: run `pi` in a
terminal and type `/login`, or set your provider's API key in the environment. Lotsman handles no Pi
credential. With a provider, `lotsman auth --agent pi --provider <id>` starts Pi's own `pi auth login <provider>`
([ADR 0031](adr/0031-sign-in-through-the-agents-own-login.md)); without one it prints that sentence. `pi-acp`
advertises a terminal login method, but its `authenticate` returns at once without checking, so lotsman
does not treat it as a login that took.

## What works over ACP

Read from the `pi-acp` 0.0.36 source:

- **Resume.** `loadSession` is advertised and `session/list`, `close` and `delete` are offered, so
  resume and restarting a chat work. `pi-acp` keeps a mapping from the ACP session id to Pi's own session
  file (`~/.pi/pi-acp/session-map.json`); a session unknown to it is refused.
- **Slash commands.** `available_commands_update` lists Pi's prompt templates, skill commands
  (`/skill:<name>`) and extension commands, plus built-ins such as `/compact`, `/export` and `/session`.
  `pi-acp` sends the Pi ones to Pi unchanged.
- **Permissions.** Pi has no per-tool permission prompt of its own. `pi-acp` calls
  `session/request_permission` only for extension dialogs (`ctx.ui.select`, `ctx.ui.confirm`), which
  lotsman asks a person as usual.
- **Auth.** `initialize` returns one terminal method (`pi-acp --terminal-login`). A session with no
  provider configured fails with an auth-required error.
- **Context usage** is reported as `usage_update` after each turn.

## Known gaps

- No `fs/*` or `terminal/*` delegation: Pi reads, writes and runs commands itself.
- `pi-acp` accepts MCP servers but does not pass them on to Pi. Lotsman's Pi extension closes the gap,
  see below.
- Output arrives as message chunks only, with no separate thought stream.
- Custom providers (`lotsman provider`) and the context-limit setting are not available for Pi.
- Extension UI that needs a terminal (`ctx.ui.custom`, `ctx.ui.input`, `ctx.ui.editor`) is cancelled.
- Pi's startup report arrives as an ordinary agent message at the start of the first reply: the list
  of loaded skills (with their paths) and, if any, the "New version available" notice. The answer
  follows in the same bubble. Lotsman shows it as sent, because the transcript is a record, not a
  filter (guardrails). Seen headless with the GUI and pi-acp 0.0.36.

## MCP servers through the lotsman extension

Without help a Pi chat has none of the MCP servers lotsman gives a chat, its own `lotsman mcp`
included, so no session tools. Install the extension in this repo once:

```bash
pi install <path to the lotsman checkout>/pi-extension
```

For a Pi chat lotsman also puts the chat's server list, in Pi's `mcp.json` shape, into
`LOTSMAN_MCP_SERVERS` of the `pi-acp` process. Pi inherits it, and the extension registers each server
for the session and removes the variable, so the commands Pi runs do not inherit the session token.
The `lotsman` server is registered with `exposure: "direct"`, so its tools are declared one by one
and need no `codemode`. In a terminal the variable is unset and the extension does nothing. SSE servers are left out: Pi has no
SSE transport. The list is fixed when the process starts, so a server switched on or off in a running
chat restarts the process before the next message and loads the session again. Pi's own
servers (`mcp.json`) are kept off by the same extension: `LOTSMAN_MCP_OWN` says whether they start at all and
which names Lotsman decides about. Without the extension Lotsman cannot switch them, and the page says so. An
older copy of the extension ignores the variable. Why this way:
[ADR 0026](adr/0026-mcp-servers-for-pi.md), [ADR 0052](adr/0052-which-mcp-servers-a-session-starts-with.md).

## Pi customises itself

Pi loads extensions, prompt templates and skills from `~/.pi/agent` and the project's `.pi` directory.
Because `pi-acp` starts a fresh `pi` for each session, such changes show up in lotsman in a **new
session**, and in a loaded one when `pi-acp` restarts its process (it does on `session/load`). The
command list is re-published after `session/load` and on `session/new`.

**`/reload` does not reach Pi.** Measured with `pi-acp` 0.0.36 and `pi` 1.8.0: the
`available_commands_update` after `session/new` lists `pi-acp`'s built-ins, Pi's prompt templates,
skills and extension commands, but no `/reload`. In Pi, `/reload` belongs to the interactive terminal
mode; `pi --mode rpc` has no reload command, so a typed `/reload` reaches Pi as ordinary prompt text.
Two ways remain to pick up a change:

- start a new session, or reload the session in lotsman (`session/load` restarts the `pi` process);
- give Pi an extension command that calls `ctx.reload()`. Pi's RPC mode passes that action to
  extension commands, and `pi-acp` lists extension commands, so such a command shows up in lotsman's
  command list like any other.
