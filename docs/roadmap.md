# Roadmap and non-goals

Moved from `AGENTS.md` (issue #15, context budget). What is deliberately not built yet, and where
the decision lives.

- **A web surface** — not adwaita-web, which is the browser path per beifahrer [ADR
  0008](adr/0008-messenger-channel-as-mcp-contract.md).
- **Telegram bot** — becomes a Curlew backend.
- **A chat channel for `lotsman listen`** — the messenger was removed ([ADR 0041](adr/0041-messenger-removed.md));
  a new one would be designed on the devices of [ADR 0030](adr/0030-devices.md).
- **MCP wiring against the real apps and the principal policy beyond one task's rights** — decided
  in [ADR 0002](adr/0002-assistant-in-continuous-operation.md), not built.
- **Troedler integration**.
- **Speech recognition in the app** — push to talk (hold **F9**) is built in core and widget, and the app
  wires it to `@gjsify/speech-recognition` (Parakeet, downloaded on the first press) and
  `@gjsify/media-capture`; without the sherpa backend or model the button is disabled with the reason.
  GStreamer is a hard runtime dependency of the GUI, not an optional one. Hands-free and barge-in (stages 3–4): [ADR 0010](adr/0010-conversation-mode.md).
- **Claude billing** — the Claude Code adapter is built (`claude-agent-acp`, host install only); whether a subscription is metered through it is open: [claude-code.md](claude-code.md).
- **Backgrounding a running shell on "Send now"** (opencode's Ctrl+B) — not reachable over ACP,
  checked 2026-12-15 against `refs/acp/schema.v1.json` and opencode's ACP source
  (`packages/cli/src/acp`, opencode 2.4.5). The TUI's `session.background` calls opencode's own
  HTTP API (`client.api.session.background`), not an ACP method; `initialize` advertises no
  capability or `_meta` key for it, and the only extension method is `_session/steering`
  (advertised as top-level `_meta.steering.supported`, "interim until ACP has native mid-turn
  steering"). "Send now" steers since [ADR 0037](adr/0037-steer-a-running-turn.md), so the shell is no
  longer killed, but the agent reads the message only when it has ended. For Claude it goes to the
  background (point 9); this entry is about opencode. Would need an ACP extension
  upstream (opencode, file by hand) and, before use, a capability check (Trap 2).
- **Agent picker follow-ups** — New chat's drop-down lists detected launchers only; it does not remember the last choice, and the CLI `lotsman start --agent` is unchanged. A per-agent login state in the picker is not built.

See also the non-goals in [docs/vision.md](vision.md): no agent or model of Lotsman's own, no package
dependency on Curlew or any other suite app, no messaging protocol inside Lotsman, no scheduler, no
open HTTP port, no trigger-borne permission, no user systemd units.
