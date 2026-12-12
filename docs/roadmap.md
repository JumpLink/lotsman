# Roadmap and non-goals

Moved from `AGENTS.md` (issue #15, context budget). What is deliberately not built yet, and where
the decision lives.

- **A web surface** — not adwaita-web, which is the browser path per beifahrer [ADR
  0008](adr/0008-messenger-channel-as-mcp-contract.md).
- **Telegram bot** — becomes a Curlew backend.
- **The XMPP channel for `lotsman listen`** — the `Channel` seam is there, curlew is not wired.
- **MCP wiring against the real apps and the principal policy beyond one task's rights** — decided
  in [ADR 0002](adr/0002-assistant-in-continuous-operation.md), not built.
- **Troedler integration**.
- **Speech recognition in the app** — push to talk (hold **F9**) is built in core and widget, and the app
  wires it to `@gjsify/speech-recognition` (Parakeet, downloaded on the first press) and
  `@gjsify/media-capture`; without the sherpa backend or model the button is disabled with the reason.
  GStreamer is a hard runtime dependency of the GUI, not an optional one. Hands-free and barge-in (stages 3–4): [ADR 0010](adr/0010-conversation-mode.md).
- **Claude billing** — the Claude Code adapter is built (`claude-agent-acp`, host install only); whether a subscription is metered through it is open: [claude-code.md](claude-code.md).
- **Agent picker follow-ups** — New chat's drop-down lists detected launchers only; it does not remember the last choice, and the CLI `lotsman start --agent` is unchanged. A per-agent login state in the picker is not built.

See also the non-goals in [docs/vision.md](vision.md): no agent or model of Lotsman's own, no package
dependency on Curlew or any other suite app, no messaging protocol inside Lotsman, no scheduler, no
open HTTP port, no trigger-borne permission, no user systemd units.
