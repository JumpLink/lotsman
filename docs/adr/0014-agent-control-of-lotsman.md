# 14. Agent control of Lotsman

- Status: **Proposed** (part 1 and interrupted turns implemented; part 2 is a follow-up)
- Date: 2026-12-05
- Deciders: Pascal Garber
- Related: [ADR 0011](0011-language-first-commands-as-shortcuts.md) (Lotsman's own MCP server, the
  `lotsman_run` confirmation), the development profile (`app/src/core/build-profile.ts`)

## Context

An agent that works *on* Lotsman through Lotsman needs two things: to see the window it changed,
and to start the rebuilt app without the conversation being lost. It must not gain a way to approve
its own permission prompts, which are drawn in that very window.

## Decision

### Part 1 — two tools in Lotsman's own MCP server

- **`lotsman_screenshot`**: a read-only PNG of the main window, returned as MCP `image` content. It is
  rendered inside the GUI process (`WidgetPaintable` → `GskRenderer.render_texture` → PNG), so it works
  headless (`GSK_RENDERER=cairo`).
- **`lotsman_restart`**: save state, start the new copy detached, quit; the conversation resumes.

The tools run in the `lotsman mcp` stdio child, which cannot reach the window. They use a file inbox
like `lotsman_run` (`control-inbox.ts`): a request is a file, the window claims it by rename, a
screenshot is answered by a response file the child waits for (bounded: 40 polls × 250 ms). Requests
older than 60 s are dropped, so a restart filed while no window was up never fires later.

**Confirmation.** The default profile asks the person (the shared `ConfirmationBook`, same card as
`lotsman_run`). The development profile (`.Devel`) restarts without asking. A screenshot never asks.

### The self-approval rule

**No tool acts on the agent's own instance beyond these two.** No keys, no actions, no widget driving,
no clicking. The window shows the permission prompts of the agent talking through it; any such tool
would let it approve itself. Structurally: `CONTROL_KINDS` is closed to `screenshot` and `restart`,
`SelfControlSurface` offers no input member, and a test fails on a tool name that suggests pressing or
approving. Widening any of these is a decision that needs a new ADR.

### Restart and resume

1. Write `restart-resume.json` (open session id, version, time, and the text the person had typed or
   queued but not sent) to the state directory, mode 0600. That text is the only prompt text kept
   outside `sessions.json`: it lives there until the next start takes it, and it is put back into the
   entry, never sent. A record too old to act on still gives the text back.
2. Start a wrapper: `systemd-run --user --scope` when a user manager answers (probed once), else
   plain `setsid`. The scope or session keeps the new copy out of the old copy's cgroup and terminal.
   In a Flatpak: `flatpak-spawn --host … flatpak run <id>`. The wrapper waits (bounded, 20 s) until the old pid is gone and then
   `exec`s the app, because a second `GApplication` with the same id would hand over and exit.
   A bundle inside a checkout (a `node_modules/.bin/gjsify` up to three directories above it) is
   started through that `gjsify run`, not the bare interpreter: the wrapper inherits the old
   process's `GI_TYPELIB_PATH` / `LD_LIBRARY_PATH`, and a native package installed since (sherpa,
   2026-12-06) would otherwise be missing from the new copy.
3. Quit through the normal close path (agent shut down first).
4. The new copy takes the record once (stale after 120 s), opens that session; the agent is
   re-spawned and bound with ACP `session/load` (`claude-agent-acp` advertises `loadSession`).
5. It sends one automatic turn: `Lotsman restarted, version <version incl. git hash>.`

A relaunch that fails leaves the old copy running and removes the record.

### Interrupted turns

A copy that ends without closing (crash, kill, the phone going down) used to leave the conversation
standing. While a turn runs, the window keeps `turn-running.json` (session id, version, time; never the
prompt) in the state directory, synced on the control poll; the turn's end and a clean close remove it.
At start the copy takes both files once (`takeAnyResume`): a restart record wins, else a marker younger
than **24 hours** reopens that session and sends one automatic turn saying Lotsman ended mid-turn and to
continue. A day covers a phone that went down overnight; older, the checkout and the person's plans have
likely moved on. The development profile continues at once; the default profile asks first with the
same card (`resume-interrupted`). The marker is a scope like the record: it says what to reopen, never
what is allowed. It names the session the running turn belongs to, not the one on screen. A person who
closes the window or quits the app mid-turn ended it: nothing is continued. The automatic continuation
is continued **at most once**: its marker carries `continued`, so a turn that crashes the app every
time does not prompt the agent again on every start.

Turns that run in `lotsman listen` are `listen`'s to continue. It keeps `hosted-turns.json` (session ids and
times) in the state directory, and its next start continues each of them under the same rules: a day,
once, and only in the development profile, because `listen` cannot show the card; the default profile logs
them. systemd stops the whole control group, so a turn whose agent died in the last 5 seconds still counts as
cut off. The window marks such a turn `inListen` and leaves it alone while it is connected to `listen`.
A continued session starts in the default permission mode and without the window's MCP servers.

### The last open conversation (development profile)

The development copy is restarted many times while testing. It remembers the open conversation's id in
`last-open.json` and reopens it on a plain start, sending nothing; the installed app starts on the list.

### Part 2 — gjsify devtools (not built here)

`gjsify debug` / `@gjsify/devtools-mcp` (D-Bus `org.gjsify.Devtools`: screenshot, actions, keys, tree,
properties, CSS, gsettings) are used **only** against "Lotsman (Dev)" (`eu.jumplink.Lotsman.Devel`,
`GJSIFY_DEVTOOLS=1`), **from a session in a different instance**, never the agent's own. Enforced since
#151: the window lists its own bus name in `GJSIFY_DEVTOOLS_DENY` before any agent starts, and the
bridge refuses it (gjsify ADR 0154). Recipe: [dev-fixtures.md](../dev-fixtures.md#driving-lotsman-dev-from-an-agent--and-never-its-own-window).

## Consequences

- An agent can iterate on Lotsman's UI with a screenshot and restart loop.
- The restart tool answers "requested" only; the agent process ends shortly after in either profile.
- Overlaps with the session-info work (window.ts, hooks wiring) are small and mechanical.
