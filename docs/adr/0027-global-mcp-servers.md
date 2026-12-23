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
   **Amendment ([ADR 0052](0052-which-mcp-servers-a-session-starts-with.md)):** each server has a default for new
   sessions, and the switches work in a running chat too, from the next message.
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

7. **Sign-in with the browser (OAuth), for servers that want a login instead of a key.** A remote entry may
   say `"auth": "oauth"` (not together with `secretHeaders`). Lotsman, not the agent, runs the MCP
   authorization flow (`core/mcp-oauth.ts`): it finds the authorization server (RFC 9728, RFC 8414), identifies
   itself, runs authorization code with PKCE (S256), `state`, the RFC 9207 `iss` check and the RFC 8707
   `resource`, and receives the redirect on `127.0.0.1` (ports 47831–47835; the listener answers only the
   request that carries its `state`). Tokens live **only in the keyring** (slot `oauth` of the server's entry);
   `settings.json` holds `auth: "oauth"` and nothing else. When a chat opens, the token is renewed if it is
   about to run out and sent as `Authorization: Bearer`; the window also rebuilds the list shortly before the
   soonest token expires. No token, or a renewal that fails: the server is left out and named, never sent
   without it. Signing out revokes at the server (best effort) and deletes the tokens.
   **Client identity.** The client ID is the URL of a *client ID metadata document*
   ([`data/oauth-client.json`](../../data/oauth-client.json), published unchanged by the `gh-pages` branch at
   `https://jumplink.github.io/lotsman/oauth/client.json`; a test keeps the file and the code's constants
   equal). A server that has no such documents but offers registration gets dynamic registration (RFC 7591);
   one with neither is refused with a sentence. Only one thing is public and it holds no secret: the app's
   name and its loopback redirects. Changing a redirect port means changing the file and the branch together.
   An agent can propose such a server with `auth: "oauth"`; the person signs in under Preferences.

## Stages

1. Done: settings schema, keyring, resolver, start-up wiring.
2. Done: Preferences → MCP servers (add, edit, switch, remove, key into the keyring); agent-owned servers of
   opencode and Claude Code listed read-only (`own-mcp-files.ts`). New-chat card switches; toggles lock after the
   first message.
3. Done: a saved list reaches the next chat without a restart (the window reads `mcpServers` per chat).
   A new-chat card already on screen keeps the list it opened with.
4. Done: `lotsman_mcp_add` in `lotsman mcp` files a proposal (`mcp-inbox.ts`); the window asks on the usual
   confirmation card and writes `settings.json` only after a yes. It adds; removing and switching stay with the
   person in Preferences. A key is never part of a proposal: the person types it in Preferences.
5. Done: browser sign-in (point 7).

## Consequences

- Guardrail 4 holds: servers are still forwarded as objects; only `type` is read.
- The key sits in the agent process's request headers (http) or environment (stdio) while a session runs,
  as with any MCP server.
