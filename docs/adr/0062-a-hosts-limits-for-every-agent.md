# 62. A host's limits hold for every agent, and one helper for hosts

- Status: **Accepted**
- Date: 2026-12-25
- Deciders: Pascal Garber
- Related: [ADR 0001](0001-lotsman-as-an-embeddable-widget.md) (the widget),
  [ADR 0006](0006-per-user-agent-install.md) (the download),
  [ADR 0038](0038-the-persons-own-agents-first.md) (the person's own agents first),
  [ADR 0052](0052-which-mcp-servers-a-session-starts-with.md) (a session's servers),
  [ADR 0053](0053-finding-what-uses-the-memory.md) (supervised sessions)

## Context

An app that embeds the chat should use the agent a person already has. That agent brings the person's settings along:
allowed shell commands, MCP servers, hooks, plugins, memory and project files. An app whose documents may hold text that
steers an agent, and which has private data, must be able to say "only my MCP tools".

`hostTools`, `confirmTool` and `gate` were meant for that, and they are answers to `session/request_permission`. So they
work only when an agent asks. **Measured on 2026-12-25: opencode does not ask.** With an empty configuration, 2.1.4 (the
copy Lotsman ships) and 2.6.7 ran a shell command and an MCP server's writing tool without a question. Pi has no question
of its own, and Claude Code asks nothing the person has allowed in their settings.

The same app should not have to copy how Lotsman's window finds agents, and it has to work for a person who has never
heard of one.

## Decision: limits

1. **A host says `limits: { tools: 'host-only', dir }`** to `LotsmanChat`, `AgentSession`, `runJob` or `openAgent`. There
   is one level. Without the option nothing changes.
2. **The agent is started with nothing of its own**, by switches of that agent:
   - *Claude Code*: SDK options with each session call. No built-in tool, no settings file, no hooks, no memory, no server
     but the list.
   - *opencode*: a home and a config folder in the host's `dir`, and one config layer that denies everything but the
     host's tools. The data folder stays the person's, because the login is there. The host's servers are in that layer
     and not in `session/new`, because 2.1.4 reaches those only through its code mode, whose `fetch` no rule stops.
   - *Pi*: `pi-acp` starts a small program from `dir`, which starts Pi with its own `--no-…` switches and one extension
     that registers the host's servers.
3. **Lotsman stands between the agent and the host's servers.** The agent gets a small program per server that knows a
   port on this computer and a token. The real server is started by the host, so its variables never reach the agent.
   Each `tools/call` waits for the chat: a `hostConfirmed` tool for the host's own dialog alone, any other for the
   host's `gate` and then the person. The rule sees the
   server's and the tool's real name, never the agent's spelling and never a name out of the arguments. Everything that
   is not a clear yes is a no, and the model reads that nothing was done.
4. **`unasked` names the tools that run without a question**, for example `[{ kind: 'read' }]`. The kind comes from the
   server's own annotations. `hostConfirmed` and `gate` still come first.
5. **`gate` is also asked when nobody else is**: in Auto, for an "always" given earlier, for an `unasked` tool. This
   holds without limits too; before, those answers went past it.
6. **What the agent asks about on its own is refused** under limits, with a notice. An "always" is remembered by Lotsman
   for the chat, never by the agent.
7. **An agent that cannot be held is not offered**, and the reason is a sentence for the person
   (`offeredUnderLimits`). `openAgent` checks the installed version again and starts nothing if it is older than the
   one measured, if it cannot be read, or if the agent would run outside the app's sandbox. Agents other than these
   three are never offered. If an own opencode is too old, the shipped copy takes its place.
8. **A chat begun without limits is not continued under them.** Its stored history still holds what the agent read then.
   The record of a chat begun under limits says `hostOnly`: a fact about its past and no permission (guardrail 1).
9. **The host's servers are stdio ones**, named with letters, digits and `-`. Others are refused: Lotsman does not stand
   in front of a remote server, and agents rewrite other names.

10. **Resources and prompts are asked about like tools.** The agent may list them; reading one waits for the same
    rules, under the name of the request (`resources/read`, `prompts/get`), and is a `read` for `unasked`. A request the
    relay does not know gets MCP's "method not found" and no question: Claude Code and opencode 2.6.7 send
    `server/discover` at each connection, which a person cannot judge. So a server has to answer `initialize`; one that
    speaks only a newer way does not work here.

    **The question has the app's words on top.** Lotsman holds the call itself, so it knows the tool by the server's name
    for it (`PermissionView.hostTool`), and the app's `toolPresenter` may name it for the person. The real name and the
    input stay under it. A name an agent gives a call never gets the app's words in a question: without limits an agent
    could call its shell `add_note`.

    **The app's servers have no switch** in a new chat or its menus, and none can be off: an agent has nothing else.

## Decision: one helper for hosts

11. **`AgentSetup` (core) knows about agents, `EmbeddedChat` (widget) draws it.** Agents, default, picker, accounts, last
    choice, missing adapter, download, what each agent offers. Lotsman's window uses the same `AgentSetup`, so there is
    one way. `LotsmanChat` and all its options stay.
12. **The safe way is the short one.** The helper sets `limits` with the host's own folder. A host that wants none writes
    `limits: 'none'`.
13. **The default is Lotsman's** ([ADR 0038](0038-the-persons-own-agents-first.md)): the person's own agent first, then
    the shipped or downloaded opencode. Under limits it is the first one that can be held.
    **The texts of the chat do not name Lotsman** (2026-12-26). The person sits in another app, has never heard of it and
    may not have its command. They say "this app", or name what the agent does; `host-words.test.ts` keeps it so.
14. **What the helper remembers is in the host's folder**: the last choice, what agents offered, the conversations, a
    downloaded agent. From Lotsman's settings file it takes one key, `agentAccounts` (names and folders), because the
    person set their accounts up there. A chat that runs does not change its account in a host.

## Decision: the first minute without an agent

15. **Under limits nothing promises a free model**, because none answers (measured below). `modelPolicyUnder` takes
    opencode's free models away, on top of the host's own `modelPolicy`: they are not in the list, and no message goes to
    one. A provider comes first: a page before the first chat, and a notice with the button for whoever says "Not Now".
    An agent that offered nothing but free models is asked again at each start and after a login.
    *Amended 2026-12-26:* **a chat starts on a model that may be used.** opencode without a login takes a free one by itself
    also where a model server on the computer offers others, so such a person began with "This model is not allowed
    here". Under limits a new chat whose agent would start on a denied model now starts on the first allowed one, and the
    card shows it before the first message. What the person chose for the agent earlier comes first. It is nobody's pick,
    so it is on no record as one ([ADR 0049](0049-the-model-and-effort-of-a-session.md)). A later process puts the chat
    back on the model it ran on. If nothing may be used, the page for a provider shows also when the login server says
    nothing.
16. **Without any agent, a shipped one included, one page with one button**, with name, version, size and server at the
    button. Nothing is fetched before the press, and only the pinned file is accepted. The page says that a provider
    comes next, or, where free models may be used, who gets what the person writes.
17. **With `limits: 'none'` a free model comes first and the own provider second.** opencode is asked what it offers
    before the chat opens, because which free model it takes is its own choice and changes. The warning about it stands
    there before the first message, with the button for a provider. If opencode does not answer in 20 s, the chat opens
    with the warning all the same. Where the host's `modelPolicy` allows no free model it is as under limits.
18. **At the limit of the free models** the chat says so and offers to connect a provider; the same if a free model is
    gone. This goes by opencode's own `errorName`, not by the words. Lotsman never changes the model by itself.

## What was measured

`node scripts/probes/acp-host-limits.mjs`, 2026-12-25: a throwaway home whose invented settings allow everything, a local
stand-in for the model that asks for tools it was not offered, and no network. Versions: `claude-agent-acp` 0.119.2,
opencode 2.1.4 and 2.6.7, Pi 1.11.0 with `pi-acp` 0.0.36.

| | Claude Code | opencode 2.1.4, 2.6.7 | Pi |
|---|---|---|---|
| **Without limits** | | | |
| shell and file writes run without a question | yes | yes | yes |
| the host's writing tool runs without a question | yes | yes (2.1.4: through code mode) | not seen: behind code mode |
| the person's servers, hooks, plugins, extensions start | yes | yes | yes |
| the person's rules, skills and memory reach the model | yes | yes | yes |
| **With limits** | | | |
| tools offered to the model | the host's | the host's | the host's |
| shell, file write, web or code mode asked for all the same | nothing happens | nothing happens | nothing happens |
| anything of the person's starts or is read | no | no | no |
| the host's tool after a no, after a yes | does not run, runs once | the same | the same |
| the same after another process took the session up | yes | yes | yes |
| a yes after 70 s still counts | yes | yes | yes |
| **Begun without limits, continued under them** | | | |
| the person's files are still in the history | yes | yes | yes, and the old list of tools too |

**opencode 2.1.4 without a login**, 2026-12-25, in an empty home, with an invented word as the message:

- `session/new` answers in one to four seconds. The model it starts with was not the same each time; all it offers are
  free ones.
- **A free model answers without an account, but not under limits.** The same model, within two minutes, one message
  each: it answered with no configuration, with sharing off, and with only the shell denied. With all of opencode's
  own tools denied it refused at once, with and without a host's tools, with `errorName: "provider.free-limit"`. An
  answer before and after the first refusal rules out a limit that was used up. opencode's documentation says
  "Free-tier chat models require OpenCode; use paid models or Go from other clients"
  (<https://opencode.ai/docs/zen/>); that this is the reason is an assumption. We did not look for a set of tools that
  gets past it.
- Where a model server runs on the computer (Ollama), opencode offers its models too, without a login. The chat then starts
  on one of those instead of asking for a provider. That they answer under limits was not measured.
- A model that is gone answers `Model is unavailable.`; a saved default that is gone is replaced without a word.
- From the press on the button to the chat it took 14 s: 114 MB, checked and unpacked.

Run `acp-host-limits.mjs` again before a floor in `LIMITS_MEASURED` or the shipped opencode is raised.

## What does not hold

- **The model is held, not the program.** The agent runs as the person, without a sandbox. Whoever replaced the program,
  or runs other programs as the person, is not kept out.
- **A version newer than the measured one is trusted** to keep its switches. The probe has to be run to know.
- **The names of the host's tools, resources and prompts** are listed to the agent without a question.
- **Under limits a person without an account with a provider has no assistant** (measured above), only a chat that says
  what it needs. Open: what they are offered then.
- **A free model is known by its name** (`isFreeModel`). One with another name is refused by the service; the chat then
  says that free models do not answer here.
- **Free models are not ours.** Also without limits their providers may end or limit them any day.
- **What the tools return goes to the provider of the model.** Limits say what an agent can do, not who reads along.
- **The agent's own transcript** is written where the agent keeps its sessions, in the person's folder.
- **Settings an administrator installed for the whole computer** were not measured. Claude Code may still follow them.
- **A provider set up only in the person's config file** is not there under limits: opencode's custom providers, Claude
  Code's `apiKeyHelper`. The login itself is.
- **A real login was not measured** with these limits: the model was a stand-in and its key an invented one.
- **Without `limits`** a host's rules still see only what an agent asks about.

## Consequences

- A host with private data sets `limits` and marks its writing tools in `hostConfirmed`. Its server should still check
  what it is asked to do.
- The first message of a new agent process waits until the agent knows the host's tools: about half a second longer.
  A server that does not come is waited for once, 15 s at most, and the chat says once that its tools are not there.
- An update of an agent may need a look at the switches. The versions are in one place, and the probe says what broke.
