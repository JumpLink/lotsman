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
login. `lotsman auth` and `lotsman login --agent pi` print that sentence and start nothing. `pi-acp`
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
- MCP servers are accepted but not passed on to Pi (a Pi MCP extension works on its own).
- Output arrives as message chunks only, with no separate thought stream.
- Custom providers (`lotsman provider`) and the context-limit setting are not available for Pi.
- Extension UI that needs a terminal (`ctx.ui.custom`, `ctx.ui.input`, `ctx.ui.editor`) is cancelled.
- Pi's startup report arrives as an ordinary agent message at the start of the first reply: the list
  of loaded skills (with their paths) and, if any, the "New version available" notice. The answer
  follows in the same bubble. Lotsman shows it as sent, because the transcript is a record, not a
  filter (guardrails). Seen headless with the GUI and pi-acp 0.0.36.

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
