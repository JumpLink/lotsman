# 52. Which MCP servers a session starts with

- Status: **Proposed**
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

8. **Servers Lotsman does not control are shown as such.** The same probe (`own`) gave each agent files of its
   own, with a session that named one other server:

   | Agent | Starts by itself |
   | --- | --- |
   | Claude Code | `~/.claude.json` (for the person and for the folder), the folder's `.mcp.json` |
   | opencode | its user config, the folder's `opencode.json` |
   | Pi | `~/.pi/agent/mcp.json`; not the folder's `.pi/mcp.json` |

   Preferences lists them with the agent and, for a folder's file, the folder (the one the last chat ran in),
   and says that they start in every session of that agent and that Lotsman cannot switch them. Names and
   hosts only are taken from those files, and nothing is ever written there.

## Consequences

- An older Lotsman refuses a `settings.json` with `defaultOn`. Restart the window and `lotsman listen` together.
- `lotsman start` and `lotsman resume` in a terminal hand out Lotsman's own server and, on resume, what the
  record names, minus servers that need the keyring or a sign-in. `lotsman listen` alone has the same gap.
- A session a paired device starts on this computer still gets no servers from here, as before; opened in the
  window later it has none either, until the person switches them on.
- A setting for one server is read when a chat is made. The empty new-chat card on screen follows a change of
  the defaults; a server added while it is open appears in the next chat, as before.

## Not built

- "Always for this folder": a project that always needs one server. The record and the start's `mcp` cover the
  cases seen so far.
- Asking for a server from a session no window shows (`lotsman listen` alone): the question needs a chat.
