# lotsman docs

Agent-facing guidance is in [../AGENTS.md](../AGENTS.md). The files here expand on specific areas.

## Development

- [Conventions](conventions.md) — toolchain, gjsify, commits, submodule rules.
- [CLI behaviour](cli-behaviour.md) — command semantics, bundled-agent precedence, one-turn rule.
- [Toolchain traps](toolchain-traps.md) — stale bundles, `node:child_process`, `.blp` imports,
  `@gjsify/napi`.
- [Surface rules](surface-rules.md) — hooks, failure dialogs, permission dialog, dual test run.
- [Dev fixtures](dev-fixtures.md) — stand-in agent, dev hooks, GTK probes, measurements.
- [Login](login.md) — OAuth and API-key login, provider catalog, inline onboarding.
- [Guardrails and privacy](guardrails.md) — the full text and incidents behind the four guardrails and the privacy rules.
- [Packaging](packaging.md) — the `gjsify.flatpak` source of truth, the finish-args that are not free.
- [ACP auth trap](acp-auth-trap.md) — the `authMethods` trap and how `auth.ts` answers it.

## Architecture

- [ADR index](adr/README.md)
- [Reference repositories](references/index.md): `refs/`, what each is for
- [Package layout](architecture/package-layout.md) — what lives in each package and why.
- [Embeddable widget study](architecture/embeddable-widget-study.md) — extracting `@lotsman/widget`.

## Product

- [Website](website.md) — how <https://jumplink.eu/lotsman/> is built and renewed.
- [Vision](vision.md) and [roadmap](roadmap.md) — what lotsman is and what it is not.
- [Plan: devices](plans/devices.md) — lotsman across devices: questions everywhere, remote sessions.
- [Plan: Lotsman becomes Leinenlos](plans/rename-leinenlos.md) — what carries the name, how an install changes over, the steps.
- [Plan: the model:large topics](plans/model-large.md) — order, issues and status of the large open topics.
- [Tasks](tasks.md), [profiles](profiles.md), [listen](listen.md).
- [Custom providers](custom-providers.md), [i18n](i18n.md), [releasing](releasing.md).
- [Server](server.md) — run Lotsman without a screen: install, service, pairing over SSH, firewall, rights, update.
- [Debian arm64 phone](debian-arm64.md) — install the `.deb` and an agent on a phone running plain Debian.
- [Develop on the phone](develop-on-phone.md) — build and run the Dev build on a Debian arm64 phone, unpack the `.deb` without dpkg.
- [Claude Code adapter](claude-code.md) — the second launcher, terms, what differs from opencode.
- [Pi adapter](pi.md) — the third launcher: install, sign-in, what pi-acp supports over ACP.
- [Where a voice conversation stands](voice/assistant-baseline.md) — what is built, unproven and missing, with measured times.
- [Power-key hold](voice/power-key-hold.md) — the `hold` / `hold-cancel` actions for push to talk from a hardware key.

## Design and packaging

- [GUI design](design/README.md) — principles and screenshots.
- [The main session's page](design/assistant.md) — a staged layout in two directions (ADR 0061).
- [Embedding guide](embedding.md) — for hosts using `@lotsman/widget`.
- [Packaging and Flatpak details](../data/README.md) — desktop entry, metainfo, finish-args,
  bundled agent.
