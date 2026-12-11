# 27. Global MCP servers

- Status: **Accepted** (all four stages built)
- Date: 2026-12-11
- Deciders: Pascal Garber
- Related: [ADR 0011](0011-language-first-commands-as-shortcuts.md), [ADR 0022](0022-speaking-through-a-server.md) (keyring),
  [ADR 0026](0026-mcp-servers-for-pi.md), [profiles](../profiles.md), [guardrails](../guardrails.md)

## Context

A chat got only Lotsman's own server. Anything else came from a profile (`listen`, requests) or from the
agent's own config. A person could not add a server such as ElevenLabs once for every agent, and could not
see what each agent already brought.

## Decision

1. **Two kinds of server.** *Agent-owned*: set up in the agent (`opencode.jsonc`, …); Lotsman only
   **shows** them, read-only, never edits. *Global*: the person's list, the same for every agent,
   edited in Lotsman.
2. **Global servers live in `settings.json` → `mcpServers`** (`global-mcp.ts`): `name` plus either
   `command`/`args`/`env` or `url`/`headers`/`secretHeaders`, and `enabled`. The name `lotsman` is reserved.
3. **No credential in the file.** A credential header is declared by name in `secretHeaders`; its value is in
   the keyring (schema `eu.jumplink.Lotsman.McpSecret`, attributes `server`, `header`). The parse refuses a
   credential-looking plain header, env name or field. A secret with no stored value **skips the server** with
   a notice; it is never sent unauthenticated.
4. **Chosen per new chat, before the first message.** The new-chat card has an "MCP servers" group with one
   switch per server (own and global). Once the chat has a session the switches are shown but locked: changing
   tools mid-conversation is not offered, which also avoids the resume that some agents answer by leaving the
   old server running. The row's second line (host or command) is the only place Lotsman reads a server's shape
   for display.
5. **Other agents change the list only through a person.** A tool in `lotsman mcp` files a *request*
   (add/remove/toggle) that the window asks about, like `lotsman_run`; secrets are never part of a request and
   are entered by the person in Preferences.

6. **System servers, read-only, the user on top.** A package (Atoll, a distro) brings servers in
   `$XDG_CONFIG_DIRS/lotsman/mcp-servers.json` (default `/etc/xdg`), `{ "version": 1, "mcpServers": [...] }`
   with the same entries as point 2. Lotsman never writes these files; a package update never touches the
   person's choices. A directory earlier in `XDG_CONFIG_DIRS` wins a name over a later one. The user's file wins
   over all of them: a whole entry of the same name **replaces** the system server, and the short form
   `{ "name": "…", "enabled": false }` only switches it. A bad system file is skipped whole and named on the
   console. Credentials follow point 3: a system file declares `secretHeaders` and the person enters the key.
   Preferences marks such rows "from the system" and offers no removal; removing the person's copy restores it.

## Stages

1. Done: settings schema, keyring, resolver, start-up wiring.
2. Done: Preferences → MCP servers (add, edit, switch, remove, key into the keyring); agent-owned servers of
   opencode and Claude Code listed read-only (`agent-mcp.ts`). New-chat card switches; toggles lock after the
   first message.
3. Done: a saved list reaches the next chat without a restart (the window reads `mcpServers` per chat).
   A new-chat card already on screen keeps the list it opened with.
4. Done: `lotsman_mcp_add` in `lotsman mcp` files a proposal (`mcp-inbox.ts`); the window asks on the usual
   confirmation card and writes `settings.json` only after a yes. It adds; removing and switching stay with the
   person in Preferences. A key is never part of a proposal: the person types it in Preferences.

## Consequences

- Guardrail 4 holds: servers are still forwarded as objects; only `type` is read.
- The key sits in the agent process's request headers (http) or environment (stdio) while a session runs,
  as with any MCP server.
