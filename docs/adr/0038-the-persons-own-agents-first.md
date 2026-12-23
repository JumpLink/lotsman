# 38. The person's own agents first, the bundled OpenCode last

- Status: **Accepted**
- Date: 2026-12-19
- Deciders: Pascal Garber
- Related: [ADR 0006](0006-per-user-agent-install.md), [ADR 0031](0031-sign-in-through-the-agents-own-login.md),
  [docs/claude-code.md](../claude-code.md), [docs/login.md](../login.md), [docs/pi.md](../pi.md)

## Context

Until now the bundled OpenCode was the default and a host install an opt-in (`agent.source: "host"`).
A person who already uses Claude Code, Pi or their own OpenCode had to find that setting first. A second
case showed up on the workstation: `claude` was installed, `claude-agent-acp` was not, and Claude Code
was simply missing from the picker, with no word about why.

The next release has to work on two machines: one with no agent at all, one with only `claude`.

## Decision

1. **Every installed agent is offered: Claude Code, OpenCode and Pi.** The person's own install comes
   first. With no setting, the default is the first host install in launcher order; the bundled (or
   per-user, ADR 0006) OpenCode is the default **only when the person has no agent of their own**. A saved
   setting still wins, and a session keeps the copy that recorded it (`resolveRecorded`, unchanged).
2. **Claude Code without its adapter is shown, not hidden.** When `claude` is on PATH and
   `claude-agent-acp` is not, the picker lists Claude Code as *needs its adapter*. Choosing it asks the
   person, then runs `npm install --global @agentclientprotocol/claude-agent-acp` as a subprocess and
   offers the agent once the program is found. No npm: the command is shown to copy instead. (How this
   is drawn, and the restart it needs for now: see the amendment below.)
   **Not bundled**, because the adapter pulls in the Claude Agent SDK, which carries Claude Code itself,
   and shipping that in a product needs Anthropic's Commercial Terms
   ([claude-code.md](../claude-code.md) rule 1). Installing it on the person's request into their own npm
   prefix is the person installing it, like typing the command.
3. **Login is the browser, through each agent's own flow** (ADR 0031). Claude goes through Claude Code
   (`claude auth login`). OpenAI goes through OpenCode's browser login (opencode's `openai` OAuth method,
   on offer in the provider dialog since `docs/login.md`); **Codex is allowed as a fallback** for the day
   that method is gone or refused, and only then gets a launcher. Other providers keep the OpenCode
   provider dialog (browser or key).
4. **Pi stays supported at low priority.** Web search and similar features for Pi (lotsman's own tools
   over MCP, or Pi extensions) are later work, tracked as an issue.

## Consequences

- `resolveAgent`'s default changes; `newChatAgents` lists every host agent before the bundled copy.
- Existing records are untouched: a session started on the bundled copy still resumes on it.
- A person with their own OpenCode now uses its config and login instead of the isolated one; the
  setting `agent.source: "bundled"` brings the old behaviour back.
- The picker gains an entry that is not startable yet (Claude Code without adapter), with its own action.

## Amendment (2026-12-19): how point 2 is drawn

- The agent that needs its adapter is **not an entry of the agent drop-down**. It gets its own row in a
  *Not set up yet* group on the new chat card, with *Install…*, and an *Install the … adapter…* button on
  the no-agent page. The drop-down keeps listing only agents a chat can start on (`newChatAgents`), so a
  pick can never be one that fails on the first prompt.
- The question shows the exact npm command; Cancel is its default and close response. npm runs with no
  stdio (`runAdapterInstall`), a wait dialog can cancel it, and the outcome is read from the exit code: no
  npm (spawn `ENOENT` or the shell's 127) and a failure both show the command to copy.
- After a successful install the person is asked to **start Lotsman again**: the agent list is probed
  once at startup, so the outcome dialog offers **Restart now** (the self-restart `lotsman_restart` uses, on the
  person's own click) and *Later*. Offering the agent in the running window without a restart is follow-up work.

## Amendment (2026-12-22): an adapter behind the registry is offered an update

> The update itself is now [ADR 0054](0054-updating-the-agents.md): agents too, by whoever installed them, checked
> by an answer instead of the exit code, and shown in Preferences. Its part 2 adds the standing yes: *By itself*.

`claude-agent-acp` ships its own Claude Agent SDK, and that SDK holds the model list. Updating Claude
Code leaves it alone, so new models stayed invisible in Lotsman until the adapter itself was updated, and
nothing said so ([#433](https://github.com/JumpLink/lotsman/issues/433)). Now:

- The installed version is read from the adapter's own `package.json` behind the resolved bin (`pi-acp
  --version` prints nothing). The registry's `latest` comes from `@gjsify/npm-registry`, through the
  registry the person's npm uses (a scope's registry from the user config, then `npm_config_registry`,
  then the config's default), at most once a day (`adapter-versions.json` in the cache directory), one
  try with a 5 s timeout. Only package names leave the machine. A failed check is not written, and a
  cache that lacks a package asked for is not fresh, so the next start asks again.
- Only a **host** adapter is offered an update; a bundled copy is Lotsman's to pin.
- `lotsman agents` prints an `update available:` line with both ways out; `lotsman agents --update <id>`
  asks on the terminal with the exact command (`--yes` skips the question).
- The window shows an *Adapter updates* group on the new chat card with *Update…*, filled once the check
  answers after the window is drawn. The update has the same three dialogs and the same rules as the
  install: the exact command, pinned to the version shown; Cancel as default and close response; the
  outcome by exit code. **No restart is offered**: every chat spawns its own adapter, so the next new
  chat already runs the new version, and running chats keep theirs. A success removes the offer from
  every card.
- **npm may not own the adapter Lotsman starts** (pnpm, Volta, a distribution package, another Node). The
  adapter's version is read again after the run; if it did not change, the outcome says so with the path
  instead of "updated".
- The Preferences agent page does not show the offer yet; the card and the CLI do.
- The run itself is still `npm install --global`. Installing into a Lotsman-managed prefix without npm
  (the installer of `@gjsify/cli` made a library) is stage 2 of #433.

## Amendment (2026-12-22): the options before the first chat

New chat's card shows what each agent offered when it last answered, so it was empty before the first
chat and stale after an adapter update (#433). After the window is drawn, Lotsman now asks each
startable agent in the background: `initialize`, `session/new`, `session/close` where advertised, then
the process ends (one minute at most, one agent at a time).

- **No prompt is sent.** No turn runs and nothing is billed. Permission requests are refused and no MCP
  server is passed.
- The `session/new` folder is `options-probe` under Lotsman's cache directory, so an agent that records
  an empty session (opencode) files it there and not under one of the person's projects.
- An agent is asked only when its cache entry is missing or another version wrote it. The version is the
  adapter's `package.json`, else `--version`; for an adapter with a separate program (`pi-acp` and `pi`,
  `claude-agent-acp` and `claude`) both count, so a Claude Code update asks again too. That is deliberate:
  a probe is cheap. An agent whose version cannot be told is asked once. A bundled copy uses its pin.
- A failure (not logged in, timeout) keeps the old entry and is asked again at the next start.
- After a successful *Update…* or *Install…* that agent is asked again at once, whatever its entry says,
  in the same queue as the start's probe (one process at a time, stopped on quit). So new models show
  without a restart. After *Install…* the agent can still be picked only after a restart, since the agent
  list is read at start; with *Later* its options are already cached for then.
- **Running chats are told.** Each chat keeps the adapter process it started with
  (`AgentSnapshot.agentProcess`: which launcher, since when). When an adapter changes, installed or
  updated in the window or found changed on disk when the window comes to the front (at most once a
  minute, timed by the manifest's mtime, so a chat started between the change and the look is not told),
  a chat whose own process is older shows a notice with *Restart agent* (`staleAdapterNotice`). The button
  waits while a turn or background work runs, restarts the agent and loads the session again at once
  (`restartAgent({reattach: true})`), so the new model list is there before the next prompt.
- **Amended 2026-12-23: *Restart Agent* is in the session row's menu too**, for every chat with an agent
  process of its own, wherever it runs: in the window, in `lotsman listen` or on a paired device. A
  subagent's page has none and gets no entry.
  - An idle agent restarts at once. When a turn, an open question or background work would end, the window
    asks first and names it, in the words of *End Agent*. What is lost comes from the session host at that
    moment, not from the row. If the agent starts to work in between, the host refuses and the window asks.
  - A yes cancels the turn, waits for the agent to end it, and ends the process if it does not. The turn counts
    as stopped by the person. A message queued meanwhile goes to the new process. No prompt is sent.
  - The host call is `restart`. A paired device needs `start`, as it does to stop a session, and sees the
    entry only while it has that right. No agent can call it, here or on another device.
