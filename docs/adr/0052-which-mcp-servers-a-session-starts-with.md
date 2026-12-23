# 52. Which MCP servers a session starts with

- Status: **Accepted**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0027](0027-global-mcp-servers.md) (the person's list; this amends its point 4),
  [ADR 0026](0026-mcp-servers-for-pi.md) (Pi's list, fixed at start; amended),
  [ADR 0023](0023-session-tools-in-every-session.md) (sessions as a tree),
  [ADR 0029](0029-starting-a-session-over.md), [ADR 0032](0032-asking-the-person.md),
  [ADR 0045](0045-interrupted-sessions-go-on.md), [ADR 0049](0049-the-model-and-effort-of-a-session.md),
  [guardrails](../guardrails.md)

## Context

Every server the person configured started in every session. About ten servers per session are around 1 GB
and 20 processes; with 24 agents the computer ran out of memory. Most sessions use one or two of them.

The person asked for a choice per server: on in every new session, or only when switched on. Their proposal:
Lotsman's own server is the only one on by default, and each session can still be changed.

## Decision

1. **A field per server: `defaultOn`** in `settings.json` → `mcpServers`, beside `enabled`. `enabled: false`
   still means "offered in no chat". A server a package brings gets the same choice as a short note
   (`{ "name": "…", "defaultOn": false }`); the note is removed once it says what the package says. A package
   may ship `defaultOn: false`.

2. **An entry without the field stays on.** Taking tools away from people who only updated, without a word,
   would be worse than the memory. Preferences offers one tap instead, "Only Lotsman by Default", with Undo.
   **A server added from now on is off** unless the person switches it on in the form; one an agent proposes
   (`lotsman_mcp_add`) is always added switched off. A server a package brings later is on, since Lotsman
   cannot tell a new one from an old one.

   *Amended 2026-12-23:* the person looked for the defaults on the new-chat card and not in Preferences. While
   the card's switches differ from the defaults, it offers **"Use as Default for New Chats"**. It sets the
   default of each server the card names, the agent's own included. A card an agent filled does not offer it.

3. **Lotsman's own server stays on** and is listed first on the page, without a switch. `ownMcp` and
   `LOTSMAN_MCP` turn it off as before. Without it an agent could not ask for another server (point 7).

4. **What a session has belongs to the session.** Its record holds `mcp`: the **names** of the servers
   switched on, written when the session starts and when the person changes a switch. Every later start of its
   agent reads them: a restart of the agent, the window or `lotsman listen`, *Start Over*, a move to another
   device, `lotsman resume`. The defaults of the day are not asked again.
   - A record without the field is from before this ADR and keeps every server, as it had.
   - A session that starts without any server says so with an empty list, so it does not turn into "every server".
   - A name without a configured server is kept and does nothing: a key may be missing today.
   - **After a move** the names came from another device, so they only choose among the servers *this* device
     has. One that is off by default here is asked of the person; after a no the session moves without it. A
     record from an older Lotsman there names none and gets this device's defaults.
   - **This is scope, not permission (guardrail 1).** The names say what is reachable. The command, address,
     key and token come from the settings and the keyring at each start, and every tool call is still asked
     about. `cleanMcp` lets nothing but names in, on read, on write and from another device, so a record
     cannot bring a command of its own.

5. **A running chat can switch a server on or off, from the next message.** This replaces the lock of ADR
   0027 point 4. Measured with `scripts/probes/acp-mcp-switch-on.mjs`, for a server that was off from the
   start:

   | Agent | How | On | Off |
   | --- | --- | --- | --- |
   | claude-agent-acp 0.119.2 | `session/resume` | works, the model sees the tool | server ends |
   | opencode 2.6.1 | `session/resume` | server starts | the server keeps running until the agent ends |
   | pi-acp 0.0.36 | new process, `session/load` | server starts | server ends |

   opencode and Pi hide MCP tools behind a code tool, so there the probe saw the server start, not the tool
   offered to the model. An agent that offers neither way keeps the switches locked, with the reason. The
   change waits while the session has work in the background, because Claude Code and Pi start again for it and
   that work would be lost; the row says so.

6. **A session an agent starts never has more than its starter, unless the person says yes.**
   `lotsman_session_start` takes `mcp: { name: true | false }`. Left out, the child gets the servers that are
   on by default *and* that the starter has. `true` switches on one that is off by default. One the starter
   does not have shows the filled card, which names it, whatever `askBeforeStart` says; the person sends it or
   not. This holds for `root: true` too.

   Why not simply allow it: the person decides per session who can reach their mail. If a child could have the
   mail server its parent was not given, the parent would read the mail through the child, and the choice
   would mean nothing. Why not refuse it: a parent that hands work to a specialist often has no use for the
   server itself. `lotsman_sessions_list` names every server, its default and whether the caller has it.

7. **A running session can ask for a server: `lotsman_mcp_request`** (`server`, `why`). The person sees the
   question card of ADR 0032 in that chat. The tool answers at once, since the person may take hours; the
   decision arrives as a message, and after a yes the server is there from that message on. Only the offered
   "Switch It On" is a yes. After a no the same server is not asked for again in that session; a question that
   was stopped decides nothing and sends nothing. It is there for every session, like `lotsman_ask_person`.

8. **A server that is off in Lotsman is off, whatever the agent's own files say.** The agents also start
   servers from files of their own, and those often name the same servers. Seen on the person's computer:
   sessions started with every server off ran all nine, because a folder above the session's had an
   `.mcp.json` with the same names and `enableAllProjectMcpServers`. So the switch, "Only Lotsman by Default"
   and point 6 had no effect there. Two rules now, the same for every agent:

   - **A name Lotsman knows is Lotsman's to decide**, for the session and for the default. Off means that no
     file starts it; on means that Lotsman's entry runs. A server that is offered in no chat counts as off.
   - **The servers only the agent's files name start or do not, together.** One switch per agent, "Start Its
     Own Servers Too", on unless the person says otherwise, so an update takes no tool away. Off, the agent
     starts with nothing but Lotsman's list. "Only Lotsman by Default" switches these off as well, and Undo
     brings them back. Stored as `agentMcp: { "<agent>": false }` in `settings.json`.

   **In a session's list the agent's own servers are one more name, `@<agent>`** (`@claude`, `@opencode`,
   `@pi`). A server's name cannot start like that. So everything above holds for them without a rule of its
   own: the record keeps the choice (still scope, not permission), the card and the running chat have a switch
   for them, *Start Over* and a move carry it, and an agent can ask for it.

   **A child gets them without a question only when its starter has them:** the same agent, switched on
   there, and the child's folder brings nothing that the starter's does not. The same name in another file
   counts as another server, since it may be another program. Otherwise it starts without them and the answer
   says so, or the card asks, as in point 6. Pi without Lotsman's extension starts its own servers whatever it
   is told: then the person is always asked, and the chat shows no switch that would do nothing.

   **A supervised session (ADR 0053) never has them.** One function writes what either needs into `_meta`
   (`session-meta.ts`), so neither overwrites the other. Any other session keeps its `settingSources`: the
   person's rules, hooks and skills load as ever, and only the servers are chosen.

   How each agent is told, measured with `scripts/probes/acp-mcp-own-files.mjs` by counting the processes that
   start, never by what an adapter says it accepts:

   | Agent | How | Reaches |
   | --- | --- | --- |
   | claude-agent-acp 0.119.2 | `_meta.claudeCode.options` of `session/new`, `load`, `resume`: `strictMcpConfig` with `disableClaudeAiConnectors`, or `settings.deniedMcpServers` by name | new, load, resume, a new process, subagents with servers in their own file |
   | opencode 2.1.4, 2.6.1 | `OPENCODE_CONFIG_CONTENT`: the names switched off, and a policy against the others | new, load, resume; its own servers on or off needs a new process, which loads the session again |
   | pi-acp 0.0.36, Pi 1.9.0 | `LOTSMAN_MCP_OWN`, read by Lotsman's Pi extension, which builds Pi's own MCP support again over a shorter list | new process, load |

   `disabledMcpjsonServers` is not enough for Claude Code: the same name in `~/.claude.json` still starts.
   Pi without Lotsman's extension cannot be told; its switch is locked with the reason.

   Which files each agent loads, from the same probe (`files`); the page shows what this list finds, for the
   folder the last chat ran in:

   | Agent | Files |
   | --- | --- |
   | Claude Code | `.mcp.json` of the folder **and of every folder above it**; `~/.claude.json` for the person and for exactly this folder |
   | opencode | `opencode.json(c)` and `.opencode/` of the folder and of every folder above it; the person's config |
   | Pi | `~/.pi/agent/mcp.json`; `.pi/mcp.json` of the folder itself, if the person trusted it |

   Plugins and claude.ai connectors belong to the agent's own servers too, but cannot be listed without a
   network call or credentials, so the page says it in a sentence. **No file of an agent or a project is ever
   written**, and only names, hosts and program names are taken from them.

   One session with nine small servers and Lotsman's (servers started, processes, memory as PSS):

   | Agent | All off in Lotsman, before | All on | One on | Only Lotsman |
   | --- | --- | --- | --- | --- |
   | Claude Code | 10, 12, 432 MiB | 10, 12, 435 MiB | 2, 4, 183 MiB | 1, 3, 150 MiB |
   | opencode | 10, 12, 679 MiB | 10, 12, 800 MiB | 2, 4, 544 MiB | 1, 3, 527 MiB |
   | Pi | 10, 12, 438 MiB | 10, 12, 443 MiB | 2, 4, 187 MiB | 1, 3, 161 MiB |

   The servers of the probe do nothing; real ones are bigger, so the difference is too.

## Consequences

- An older Lotsman refuses a `settings.json` with `defaultOn` or `agentMcp`. Restart the window and `lotsman listen` together.
- `lotsman start` and `lotsman resume` in a terminal hand out Lotsman's own server and, on resume, what the
  record names, minus servers that need the keyring or a sign-in. `lotsman listen` alone has the same gap.
- A chat a paired device opens or starts on this computer has this computer's servers, by the same switches.
  *Amended 2026-12-23:* it had none, and since whoever opens a chat first starts its agent, one opened from the
  phone had none in the window either, not even Lotsman's own. Run by `lotsman listen` it has the gap above.
- Tasks and `lotsman start` follow the switches too: a server that is off by default does not start from an
  agent's file, unless the task names it itself. The helper sessions of Lotsman (a session's name, an agent's
  options) start with no server at all.
- An agent process reads the person's switches when it starts and at each session call. A change on the page
  reaches the next session, not a running one, like the defaults.
- A config policy the person wrote for opencode themselves can allow what Lotsman denies for all; the names
  Lotsman knows are switched off one by one and stay off.
- A setting for one server is read when a chat is made. The empty new-chat card on screen follows a change of
  the defaults; a server added while it is open appears in the next chat, as before.

## Not built

- A switch for each server of an agent's files. It would copy the agent's own list into Lotsman; adding the
  server to Lotsman's list gives it a switch.
- "Always for this folder": a project that always needs one server. The record and the start's `mcp` cover the
  cases seen so far.
- Asking for a server from a session no window shows (`lotsman listen` alone): the question needs a chat.
