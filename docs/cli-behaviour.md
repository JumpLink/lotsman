# CLI behaviour

Moved from `AGENTS.md` (issue #15, context budget). The command list stays in [AGENTS.md](../AGENTS.md#the-cli); the reasons behind it are here.

**`listen` is [ADR 0003](adr/0003-serve-tasks-questions-channel.md), read it before touching
`packages/core/src/task/` and `questions/`**; the person's guide is [docs/listen.md](listen.md). It only receives (answers, question notices) and starts no task; tasks run on demand
([docs/tasks.md](tasks.md)). Users live in
`$XDG_CONFIG_HOME/lotsman/users.json` (never in the repo, `examples/users.example.json` is the shape), read at start like profiles.json (restart after editing); tasks are `tasks/<id>/SKILL.md`, read per run. Pure logic in core, GI
only in `app/src/core/desktop-channel.ts`, which `listen.ts` imports lazily so `answer` stays GI-free.
`serve/schema.ts` (`SERVE_CONFIG_SCHEMA`) is the one list of allowed keys, and the parser derives
from it: a new field goes there first, with a title and a description.

**Bundled before host, and the bundled copy is off PATH.** A Flatpak build unpacks the agents in
`packages/core/data/bundled-agents.json` under `BUNDLED_PREFIX` (`agents/catalog.ts` there, the one place the
prefix is written), never `/app/bin` — there it would shadow the person's own opencode, which carries
their login. The prefix is `/app/extra/agents`, not `/app/libexec`: the archive is Flatpak `extra-data`,
fetched at *install* time, and `apply_extra` can write only `/app/extra` (data/README.md). The Flatpak in one file has
them under `BUILT_IN_PREFIX` instead; `isBundledPath` knows both.
`detectAgents` ignores a host hit under either; `resolveAgent` takes the setting, else the first
host install, else the first bundled copy (`agents/detect.ts`, pure over facts gathered by
`probe.ts`). **The person's own agent is the default; the shipped opencode (own isolated config and
login) runs only for a person with none, or by setting, `agent.source: "bundled"`** ([ADR
0038](adr/0038-the-persons-own-agents-first.md)). A setting that cannot be honoured falls back to that
same default. The catalog's `env` is flags only, never a credential.
The person's choice (`{id, source}`, so "bundled opencode" ≠ "my opencode") is `app/src/core/settings.ts`, in
`$XDG_CONFIG_HOME/lotsman/settings.json` (`LOTSMAN_SETTINGS_FILE`), 0600/0700, an allowlist that accepts no secret;
precedence is `--agent` (CLI) / `LOTSMAN_APP_AGENT` (GUI dev hook) > setting > bundled > host, and a setting that names something
unavailable is reported (`note`), never skipped silently; a corrupt file falls back to defaults and says so.
`lotsman agents --use <id>[:bundled|host]|none` writes it.
`lotsman agents` also lists every installed agent and adapter with its version, who installed it and, where there is one, the newer version (asked at most once a day, `$XDG_CACHE_HOME/lotsman/adapter-versions.json`, `LOTSMAN_ADAPTER_VERSIONS_FILE`). `lotsman agents --update <id>` updates the agent and its adapter, `<id>:adapter` only the adapter: it shows the exact command, asks on the terminal (`--yes` skips that question), then reads the version again and checks that the agent answers. When it does not, it asks whether to go back to the earlier version; `--yes` never answers that one. Exit code 1 when anything asked for did not end well ([ADR 0054](adr/0054-updating-the-agents.md)).
`lotsman agents --check [<id>|<id>:host|<id>:bundled]` starts an agent as a chat does, opens a session, ends it and says whether that worked (exit code 1 if not). It sends no message and costs nothing. Without an id it takes the agent Lotsman would start. CI runs it with the shipped opencode (`scripts/check-shipped-agent`), and so does `scripts/refresh-bundled-agent --write`.
`lotsman agents --updates off|tell|auto` saves what Lotsman does about newer versions, for the window and `lotsman listen` alike; `tell` is the default. With `auto` both install a version by themselves once it is a day old and the agent rests; the first look is five minutes after the start. `listen` logs each update as `agent updates: …` and sends a notification only when one went wrong; the window shows the rest. The lock, which agents are in use and the versions tried are shared in `~/.local/state/lotsman/agent-updates/` (`LOTSMAN_AGENT_UPDATES_DIR`).
The GUI writes it from Preferences (`<Ctrl>comma`); a change applies the next time lotsman starts, and a settings file lotsman could not read is never destroyed by a save (`saveDecision`). The dialog's rows, its Flatpak async path and the hooks `LOTSMAN_APP_PREFERENCES[_AGENT]`: docs/dev-fixtures.md#the-preferences-dialog.
An empty session file opens on a live composer: the first prompt sends `session/new` (cwd: `LOTSMAN_CWD` → host cwd → `$HOME`), writes the record through the same `conversationRecord` as `lotsman start`, and New chat is `win.new-chat` (`<Ctrl>n`). A stored session reattaches on the copy its record names (`agentSource`) unless `LOTSMAN_APP_AGENT` pins one; hooks `LOTSMAN_APP_NEW_CHAT`/`LOTSMAN_APP_CWD` are in docs/dev-fixtures.md#first-run-and-new-chat. A bundled agent earns a one-time banner (`notices.json`), no agent at all an empty state naming the remedy; hooks in docs/dev-fixtures.md#the-bundled-agent-notice-and-the-no-agent-page.
**New chat can pick its working folder** (GUI): the first row of the card opens `Gtk.FileDialog.select_folder` (a portal inside a Flatpak). The default is `startFolder` in `settings.json` when the person set one (*Always Start Here*, [ADR 0068](adr/0068-the-folder-of-a-chat.md)), else the folder they last chose with that row (`lastCwd`, an absolute path, not a secret); neither counts while `LOTSMAN_CWD` or the dev hook pins one. A linked git worktree is never remembered. A folder an agent or the main session names for a session never becomes the default: it is often a worktree that is removed soon after. If the default is gone, the newest of the up to five chosen before it (`earlierCwds`) that is still there counts, else the usual `LOTSMAN_CWD` → host cwd → `$HOME`; it is looked up for every new chat. The card says so when the folder is a temporary one or a linked git worktree. The record stores it as `cwd`, the chat header shows it as a `~/…` subtitle, and an existing session keeps its folder until the person moves it (*Change Folder…*).\n\n**Own Working Folder** (GUI, [ADR 0060](adr/0060-a-working-folder-of-its-own.md)): a switch under the folder, only in a git repository with a commit whose default branch has the chosen folder. With the first message Lotsman makes a worktree in `$XDG_DATA_HOME/lotsman/worktrees/<six characters>/<repository>` (in a Flatpak `~/.local/share/lotsman/…`), on the branch named there or `lotsman/<the six>`, from the default branch as last fetched: it fetches nothing yet. The record's `cwd` is the worktree; the next new chat starts in the folder it was made from. The repositories where it was on last are `ownFolders` in `settings.json`.\n\n**Permission mode** (GUI): one button on the composer, Manual (every question is a card in the transcript) or Auto (allows `allow_once` for read/edit kinds, asks the rest, each answer a transcript line). Per chat, in memory; the last choice is the default for new chats (`permissionMode` in `settings.json`, never in a session record). See [ADR 0013](adr/0013-permission-mode-per-chat.md).\n\n**New chat shows the agent's options before the first message** (GUI): the options an agent last reported (ids, names, descriptions, categories, values, chosen values) are cached per agent id in `$XDG_CACHE_HOME/lotsman/agent-options.json` (`LOTSMAN_CONFIG_CACHE_FILE`, 0600/0700, a cache and not settings — declared `derived` in `.werkstatt-state.json`). A new chat draws that row; a pick made on it is held in memory, sent with `session/set_config_option` right after `session/new`, and the agent's answer then refreshes the cache. A pick the agent no longer offers is dropped silently and the agent's own value is shown. Existing sessions still show nothing until their agent has started.

**A further account of an agent** (`agentAccounts` in `settings.json`, [ADR 0056](adr/0056-several-accounts-for-one-agent.md)) is an entry of its own in that list, `--account <id>` beside `--agent` for `start` and `auth`, and `agentAccount` in the record; `resume`, `cancel` and `rewind` take it from there. An account that is not there starts nothing.

**New chat can pick its agent** (GUI): with more than one agent detected, a drop-down under the composer (default = the resolved setting) names the agent for that one chat; the record stores `agent` and `agentSource`, and resume uses them. A choice is for one chat and resets to the default on the next New chat; existing sessions keep their agent (`agents/new-chat.ts`).
With no `--agent` (CLI) or `LOTSMAN_APP_AGENT` (GUI), every command and the window use that resolution; `resume` and `cancel`
use the agent the session recorded. A **bundled copy runs inside the sandbox** (`AgentCommand.bundled`;
`toHostCommand` leaves it alone, the host cannot see `/app/extra`) with its own `HOME` and `XDG_*` under
`<data dir>/agents/<id>/` (`isolation.ts`, 0700), because `--filesystem=host` puts the person's real
`~/.config/opencode` in reach and its login must not be shared; `lotsman auth` logs in there too.
The two copies keep separate histories, so `lotsman start` records `SessionRecord.agentSource`
(`host`|`bundled`; **absent = host**, the old records) and `resolveRecorded` resumes on that copy — a copy
that is gone is an error naming why, never a fall to the other. The window resolves with
`gatherResolveContext(paths, false)`: no `--version` spawn, so it never waits on a child before it appears.

**One turn, not a REPL**, and that is a decision rather than a missing feature. A REPL needs
somewhere to put the approval surface, and the plan puts the surface in a later slice; a REPL now
would either prompt on a stdin that is also carrying the questions, or pretend the gate is not
there. `lotsman start` with no prompt opens a session and stops, which is how you get an id for
`lotsman resume`.

- **stdout is the answer, stderr is everything about it.** The agent's message goes to stdout so
  `lotsman start "…"` pipes somewhere useful; progress, notices, tool questions, thought chunks and
  the agent's own log lines go to stderr. A model's private reasoning is never on stdout.
- **Ctrl-C is the protocol's cancellation, not a kill**: `session/cancel` goes out, the agent stops
  cleanly and answers the turn with `cancelled`, and the transcript ends where the work ended.
- **A piped or redirected stdin cannot ask, so it declines.** The terminal gate needs a person;
  without one the only honest answer is no. `--deny-all` forces that even on a terminal.
- **`lotsman rewind <id> [--to <n>]` is hidden**: a way to drive a rewind without the window
  ([ADR 0044](adr/0044-rewind-the-transcript.md)). Without `--to` it lists the messages the agent can go
  back to. With it, it refuses a session `lotsman listen` runs, and any while a window is open: that agent
  still holds the dropped turns.
- Every option is read with `pickArgv`, which asks for both spellings. yargs exposes `--deny-all`
  as `denyAll` or `deny-all` depending on version, and a gate that silently stopped firing is the
  worst failure a flag whose whole job is stopping things can have.

## `listen` and the task code

`listen` is [ADR 0003](docs/adr/0003-serve-tasks-questions-channel.md); read it before touching `packages/core/src/task/` and `questions/`. A new task field goes into `task/skill.ts` first. Pure logic in core, GI only in `app/src/core/desktop-channel.ts` (imported lazily so `answer` stays GI-free). Guide: [docs/listen.md](docs/listen.md).

## `devices`

[ADR 0030](adr/0030-devices.md), plan [docs/plans/devices.md](plans/devices.md). The state directory holds
`devices/identity.json` (this device's keys, from `@gjsify/peer`) and `devices/devices.json` (the paired
devices), both `0600` in a `0700` directory.

- `devices pair` shows a pairing URI (valid five minutes, burned by three wrong attempts) and waits;
  `devices pair <code>` pairs with the URI another device shows. `--name` sets the name this device
  shows (default: host name), `--port` the port while showing. A terminal wide enough shows the QR code too.
  `--address <host>` (repeatable) puts a name or address first that this device cannot know itself: a public
  one, the end of a tunnel. While a node runs, the code also names the node's port, and the other device keeps
  that one: the port of the pairing closes with it.
- `devices address <device> <host:port>` adds an address by hand, for a device no beacon reaches. Two devices
  that know each other cannot pair again to learn one.
- `devices list [--json]` prints id, name and rights; a revoked entry says `revoked`.
- `devices rename <device> <name..>`, `devices revoke <device>`. `<device>` is an id, a unique id prefix
  or an exact name. `revoke` keeps the entry, so the device stays recognised and refused.
- `devices allow|deny <device> <right..>`: rights are `view`, `reply`, `grant`, `start` (or `all`,
  comma lists allowed). **A new pairing has every right** (ADR 0030, amendment of 2026-12-14); a revoked
  device cannot be allowed. A right says which kind of answer a device may carry, never a stored permission.
- `devices relay` shows the relay and how it stands with each device ([ADR 0059](adr/0059-devices-over-the-internet.md)).
  `devices relay use <line>` sets it up with the line `gjsify-relay add <name>` prints there (once, 15 minutes); `--ca`
  names a certificate authority of your own. `devices relay on|off <device>` lets one device be met over the internet:
  **off for every new device**, no right, and needed on both sides. `devices relay remove` forgets the relay.
  `devices/relay.json` (address and this device's key for it) and `devices/relay-rooms.json` (the secrets shared with
  other devices) are `0600`. All of it applies within seconds, without a restart.
- `devices revoke` also names what is left to do for a lost device: the other devices and the relay.
- A command that changes the list refuses to run when `devices.json` cannot be read, instead of writing
  an empty list over it.
- Nothing here connects devices after pairing yet: the peer node in `lotsman listen` is plan step 2.2.

