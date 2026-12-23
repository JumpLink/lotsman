# ADR 0026 — MCP servers for Pi through the environment

**Status:** Accepted

## Context

`pi-acp` 0.0.36 accepts the `mcpServers` of `session/new` and stores them, but does not pass them to
the `pi` it spawns (its README, "Limitations"). A Pi chat in lotsman therefore had no `lotsman mcp`, so
none of the session tools of [ADR 0023](0023-session-tools-in-every-session.md), and none of the
person's servers. Pi itself has MCP built in, and an extension can add a server for its session with
`pi.registerMcpServer(name, config)`. An extension cannot see the ACP request; it can see the process
environment, which `pi-acp` hands to `pi` unchanged. Agents must not file at pi-acp (Pascal does it by
hand; tracking issue in this repo).

## Decision

1. For the Pi launcher only, lotsman sets `LOTSMAN_MCP_SERVERS` on the agent process: the chat's
   active servers as `[{ name, config }]`, `config` in Pi's `mcp.json` shape (`piMcpServers`). SSE
   servers are left out: Pi has no SSE transport.
2. The Pi package in `pi-extension/` reads the variable, registers each server and deletes the
   variable from its environment. Without the variable it does nothing.
3. The check is by launcher id in `withMcpEnv`, not a flag in the launcher table, which stays a table
   of programs.
4. The list is added only to the command handed to the process, never to the remembered launcher, so a
   changed toggle does not read as a different agent.

## Consequences

- MCP stays the one interface between lotsman and every agent; Pi gets the same tools as opencode.
- This is the one place lotsman reads the shape of a server (stdio vs http) to convert it. The servers
  stay opaque otherwise; guardrail 4 still holds for `session/new`.
- The session token is in the `pi-acp` process environment as well as in the server's. The same user
  could already read the server's environment, and the extension removes it before Pi runs commands.
  The token stays in memory only, never in a file (guardrails).
- The list is fixed at spawn: a server switched off later still reaches Pi until the agent restarts.
  **Amendment ([ADR 0052](0052-which-mcp-servers-a-session-starts-with.md)):** a changed switch now restarts
  the process before the next message, and the session is loaded again.
- Once `pi-acp` passes `mcpServers` on, drop the variable and the extension.
