# Claude Code as a second agent

Status: **built.** Lotsman offers Claude Code next to opencode, through an ACP adapter:

```
Lotsman → claude-agent-acp → Claude Agent SDK / the person's own Claude Code login
```

The adapter is `@agentclientprotocol/claude-agent-acp` on npm (Apache-2.0, binary `claude-agent-acp`,
0.114.0 when this was written). The package moved from Zed's name to the `@agentclientprotocol`
organisation; use the new name. Terms and adapter README re-read on **2026-12-02**, against Anthropic's
"Legal and compliance" page for Claude Code. Nothing on the page contradicts the four rules below. Re-read
it before changing anything here: it has changed several times this year.

opencode stays the default agent. Claude is a second launcher (`claude` in `LAUNCHERS`): pick it with
`--agent claude`, `lotsman agents --use claude`, or the Preferences dialog.

## Why not through opencode

opencode removed its Claude Pro/Max login on 2026-03-19 (PR #18186, after a legal request), and
Anthropic rejects those tokens server-side since January. A Claude subscription is therefore not
reachable through opencode at all. Only an API key is.

## What the terms say (read 2026-12-02)

- An end user may sign in to the **unmodified Claude Code binary** with their own subscription, also
  where a platform hosts it.
- A developer may not offer Claude.ai login in their own app, route requests through Free/Pro/Max/Ultra
  credentials on the user's behalf, or collect, store or intermediate Claude.ai credentials. Sign-in
  must complete through Anthropic's own flow.
- Products built on the Agent SDK are pointed at API-key authentication.
- Preinstalling or running Claude Code inside a product needs the Commercial Terms, the binary must
  stay unmodified, and nobody may pay for, resell or intermediate Claude usage on end users' behalf.
- The name may be used in plain text ("runs Claude Code"), not in a product name or logo.

Changes since the 2026-10-04 reading: Ultra is now listed beside Free, Pro and Max, and the page states the
"unmodified binary, each user authenticates with their own credentials" conditions explicitly. No rule
below needed to change.

## The grey zone, accepted

The adapter sits on the Agent SDK, and the page does not say whether a user with a subscription is
then "in the unmodified Claude Code" or in Agent SDK use. The decision (2026-10-04) is to accept that
risk. It is not legal advice, and nothing here is promised to users: ask Anthropic before advertising it.

## Rules for the adapter

1. **Host install only, never bundled.** Same order as every agent: the person's own copy
   (`npm install --global @agentclientprotocol/claude-agent-acp`). Bundling needs the Commercial Terms.
   The Flatpak manifest and the bundled-agent catalog carry no Claude entry. Inside a Flatpak the adapter
   is started on the host, exactly like a host opencode.
2. **Only the agent's own login, never Lotsman's.** Lotsman may start the unmodified `claude auth login`
   (CLI: inherited stdio; window: a subprocess, the browser opened by `claude`) and restart the adapter after
   a zero exit. It never offers, proxies, parses or stores a Claude flow, token or code, and shows no
   provider-connect screen for Claude. [ADR 0031](adr/0031-sign-in-through-the-agents-own-login.md).
3. **API key is the documented way** (`ANTHROPIC_API_KEY` in the environment `claude-agent-acp` starts
   in); a subscription is the person's own choice.
4. **Say it in plain text.** "Runs Claude Code" is allowed; the name or logo in Lotsman's own name or
   logo is not.

5. **One change to the running adapter, none to Claude Code.** Lotsman loads a few lines into the adapter's
   Node process (through its environment, nothing on disk) so that "Send now" can move a running script to
   the background ([ADR 0037](adr/0037-steer-a-running-turn.md), point 9). They read which commands
   the adapter knows to be running, and send nothing anywhere. `LOTSMAN_CLAUDE_BACKGROUND=0` starts it
   untouched.

## What differs from opencode

- **Always the host copy.** There is no bundled Claude, so no isolated `HOME`/`XDG_*`: the adapter uses
  the person's own `~/.claude` and sign-in, which is what makes the subscription path legitimate.
- **No custom providers.** `lotsman provider` and the provider settings are opencode-only (the config
  file and the login server are opencode features). For Claude the command says so and names the
  alternatives, instead of failing oddly.
- **No in-app login.** The provider-login dialog and the onboarding page need opencode's HTTP login API;
  for Claude they are unavailable with the sign-in hint as the reason.
- **MCP.** The adapter honours `mcpServers` on `session/new` and on `session/resume`, and stops servers
  that left the list ([ADR 0007](adr/0007-profiles-tasks-triggers.md), M1). Lotsman forwards them unchanged.
  Claude Code also starts servers by itself: from `~/.claude.json`, from `.mcp.json` of the folder and of
  every folder above it, from plugins and from claude.ai connectors. Lotsman writes the SDK options
  `strictMcpConfig` or `settings.deniedMcpServers` into `_meta.claudeCode.options` of every session call, so a
  server that is off in Lotsman stays off ([ADR 0052](adr/0052-which-mcp-servers-a-session-starts-with.md) point 8).
- **Skills.** The adapter reads `<cwd>/.claude/skills` and `$CLAUDE_CONFIG_DIR/skills`. Lotsman sets
  `CLAUDE_CONFIG_DIR` only for a further account (below), so the person's own skills apply; a profile has no skills-path field (ADR 0007, M2).

## A second account

Claude Code keeps a login, its settings, skills and transcripts in one folder. A second login lives in another
folder, and Lotsman starts the agent there when a chat is on that account
([ADR 0056](adr/0056-several-accounts-for-one-agent.md)):

**Preferences → Agent → Accounts → Add Account…**: a name and a folder. Lotsman makes the folder, or takes one that
is signed in already as it is. *Sign In…* on the next page starts Claude Code's own login in your browser. The
account is there at once, also for `lotsman listen`.

By hand it is the same: sign in with `CLAUDE_CONFIG_DIR=~/.claude-work claude auth login`, and name the folder in
`~/.config/lotsman/settings.json`:

```json
"agentAccounts": { "claude": [{ "id": "work", "name": "Work", "folder": "~/.claude-work" }] }
```

*Remove Account…* takes it off the list; the folder, the login and the conversations in it stay. Chats on it can be
read and take no more messages until you add the folder again.

New chat then offers *Claude Code* and *Claude Code · Work*. On the command line it is
`lotsman start --agent claude --account work`, and `lotsman auth --agent claude --account work` signs in again.
The chat stays on its account until you move it: under the chat options, *Account*, or with one press in the
banner of a used-up limit. The conversation is copied to the folder of the other account, and what the agent sends
goes to the provider under that account. Whether it may is for you to know. The old file stays where it was.
When the account or its folder is gone, the chat says so and starts nothing.
Skills and settings are not shared between the folders.

## Open: billing

Sources disagree on whether, since 2026-06-15, Agent SDK and third-party use is metered from a
separate credit pool at API rates instead of the subscription limits. The legal page says only that the
advertised limits "assume ordinary, individual usage of Claude Code and the Agent SDK". It does not answer
the billing question. Unresolved: measure it with a real account before writing user-facing text that
promises "your subscription".

The owner assumes the adapter counts against the Claude subscription, because it runs through Claude Code.
This is unverified.
