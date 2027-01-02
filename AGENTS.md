# AGENTS.md — lotsman

AI-agent guide for the **lotsman** repo. Follows the [agents.md](https://agents.md/) convention;
the human overview is [README.md](README.md). This repo is a submodule of **werkstatt**, whose
[AGENTS.md](../../AGENTS.md) carries the broader workspace rules — this file is the lotsman-specific
layer.

## What this is

An **ACP client** for coding agents as subprocesses over the [Agent Client Protocol](https://agentclientprotocol.com), bound to a surface on **GJS via gjsify**.
Direction: [docs/vision.md](docs/vision.md).

## Package layout — and the one rule that holds it together

`@lotsman/acp` is pure and knows no subprocesses; `@lotsman/session` has no `gi://`; `@lotsman/core` has
no `gi://`, yargs or widget; `@lotsman/widget` is the chat surface and has no app logic; `@lotsman/page` opens a page in a
process of its own and knows no chat; `lotsman-cli`
(`app/`) is the shell around them. Import packages by their barrel `src/index.ts`, never by file.
Details: [docs/architecture/package-layout.md](docs/architecture/package-layout.md).

**There are two `core` directories on purpose.** `packages/core/src` (LGPL) holds what any host
would need; `app/src/core` (AGPL) holds what is true of **this** app only. Before adding to
`app/src/core`, ask whether a host would want it; if yes it belongs one level down. [ADR
0001](docs/adr/0001-lotsman-as-an-embeddable-widget.md).

**No named imports from a `.blp`, anywhere.** See [docs/toolchain-traps.md](docs/toolchain-traps.md#named-imports-from-a-blp).

## Conventions

Hard toolchain and commit rules: [docs/conventions.md](docs/conventions.md).

## The CLI

```bash
lotsman start [prompt..] [--agent opencode] [--account work]   # new session, one prompt turn (accounts: ADR 0056)
lotsman sessions [--all] [--long] [--archived]   # lotsman's own records; archived ones apart (ADR 0055)
lotsman resume <id> [prompt..]                # reattach, then one turn
lotsman cancel <id>                           # session/cancel
lotsman auth [--agent opencode]               # interactive-login escape hatch
lotsman login [provider] [--method id]        # login, no terminal
lotsman agents [--check [id]] [--update <id>] [--updates off|tell|auto]   # launchers, versions; does an agent start; update an agent and its adapter, or let them update by themselves (ADR 0054)
lotsman listen [--quiet]                      # receive answers, carry questions to you
lotsman questions [--all] [--json]            # what agents are waiting on
lotsman answer <id> [text..] [--dialog]       # yes/no or reply
lotsman run <id> [--param k=v] [--json]       # run a task now
lotsman tasks | status [--json]               # tasks / running, last runs, questions
lotsman devices pair [code] | list | rename | address | revoke | allow | deny   # paired devices, rights view/reply/grant/start (ADR 0030)
lotsman mcp                                # stdio MCP server: lotsman_status / lotsman_tasks / lotsman_quota (read-only; status also says when the processor is overloaded, ADR 0063; what is left of each provider's allowance, ADR 0046) / lotsman_memory (what uses the memory, ADR 0053) / lotsman_disk (free disk space, ADR 0057) and lotsman_run (files a request; the window asks, runs only after a yes — a headless `listen` does not; ADR 0011; lotsman_ask_person in every window chat, answered only by the person, ADR 0032, also when an agent proposes another folder for its chat, ADR 0068; lotsman_show there too, data drawn as native widgets, ADR 0065, or a page the person opens in a box of its own, ADR 0066; lotsman_mcp_request likewise, a server switched on only by their yes, ADR 0052; off: settings `ownMcp:false` or LOTSMAN_MCP=0)
```

Full behaviour, bundled-agent precedence and one-turn semantics:
[docs/cli-behaviour.md](docs/cli-behaviour.md).

## Licence

Apps (`app/`, repo root) are AGPL-3.0-or-later; packages under `packages/*` are
LGPL-3.0-or-later. A LGPL package never depends on an AGPL one. No SPDX headers.

## Privacy — this repo is PUBLIC

Full text: [docs/guardrails.md](docs/guardrails.md).

- Session text lives in `$XDG_DATA_HOME/lotsman/sessions.d/` (one record and one transcript file per
  session, ADR 0042; `sessions.json` beside it is a marker), mode `0600` in a `0700` directory,
  **never** in the repository. Through 0.1.1 the directory was `kurier`; `migratedPaths()` renames
  each old directory once if free, loudly on failure. Every
  `LOTSMAN_*` knob also answers to `KURIER_*` (`envKnob`).
- The one secret in a file: the device key, `devices/identity.json` under the state directory (`0600`, `0700`, written by `@gjsify/peer`, [ADR 0030](docs/adr/0030-devices.md)); never in an environment variable, a record or the repository. Otherwise there is **no `secret` tier** in files. The one other secret: a hosted speech key, in the keyring only
  ([ADR 0022](docs/adr/0022-speaking-through-a-server.md)); copied to a paired device only by the person, never by an agent ([ADR 0070](docs/adr/0070-copying-settings-to-another-device.md)). Otherwise lotsman stores no credential: `lotsman auth` runs the agent's own login;
  `lotsman login` holds an API key in memory for one call only. Never put a token in a session record,
  launcher `env`, or file here.
- Test fixtures are **synthetic only**. A real session id, prompt or reply never goes into a test.
- The transcript is a *record of what happened*, not a re-derivation. Do not add filtering as
  "protection" — a filter with no gate behind it is a policy in the wrong place.

## The four guardrails

Incidents and full wording: [docs/guardrails.md](docs/guardrails.md).

1. **A session is a scope, not a permission.** A stored session may never be pre-authorized; it says
   what is *reachable*, every call is checked again ([why](../beifahrer/docs/adr/0006-recipes-are-data-run-as-ordinary-calls.md)). `assertScopeIsNotAuthority` (`gate.ts`) throws
   if a persisted record ever grows an `allow`/`permissions`/`grants`/`capabilities`/`policy` key.
2. **Fail closed on `request_permission`.** `denyAll` is the default; the surface asks a person and
   answers `cancelled` if nobody chose. `allow_always`/`reject_always` are **passed through**, not
   filtered: the agent remembers an "always", lotsman stores no policy. Only `allow_once` is
   `SUGGESTED`; there is **no timeout**. `lotsman listen` narrows this further
   ([ADR 0002](docs/adr/0002-assistant-in-continuous-operation.md),
   [ADR 0003](docs/adr/0003-serve-tasks-questions-channel.md)): it strips `*_always`, mints a
   single-use token for a yes, and never stores a grant. A subagent's request, or one from a session
   the chat cannot place, is asked in the chat, labelled; Auto and stored grants never answer it
   ([ADR 0016](docs/adr/0016-agent-tasks-and-air-extensions.md)).
3. **`fs/read_text_file` and `fs/write_text_file` are answered `false`** in the capability
   announcement and refused if asked anyway. File access is a decision, not a default.
4. **`_meta` is passed through, never parsed.** Unknown `_meta` and unknown capability keys must
   never be errors ([measured handshake](refs/acp/SOURCE.md#what-one-real-agent-answers)). Exceptions:
   `steering.supported` as a capability ([ADR 0037](docs/adr/0037-steer-a-running-turn.md)); display only: `_claude/rateLimit` for the usage line ([ADR 0017](docs/adr/0017-usage-indicator.md)) and `opencode/compaction` for the compaction line ([guardrails](docs/guardrails.md)).

Plus: **no central capability registry**, and **MCP is passed through, not known** (`newSession`
forwards `mcpServers` as opaque objects and only reads `type`).

## The two traps

**Trap 1 — `authMethods` is real and interactive.** `opencode acp` sends a `description` the schema
does not define and no `type` tag. `lotsman auth` exists because without it the first session dies on
an error message instead of on code. Details: [docs/acp-auth-trap.md](docs/acp-auth-trap.md).

**Trap 2 — capability negotiation is uneven.** Not every agent can do everything. **Check the
capability, do not assume it.** `AcpClient.reattach` tries `session/load` first, falls back to
`session/resume`, and rejects with `UnsupportedCapabilityError` if the agent offers neither. Asking
for an unadvertised capability is a hard error, always.

## Run / build / test

```bash
gjsify install                              # never npm install
gjsify foreach -A check                      # type-check everything
node scripts/check-schema.mjs                # code against refs/acp/schema.v1.json
gjsify workspace lotsman-cli build            # → app/dist/lotsman.gjs.mjs
gjsify workspace lotsman-cli test             # @gjsify/unit, GJS and Node; four runs: test.mts, test-folders.mts, test-keeper.mts, test-devices.mts
gjsify workspace lotsman-cli test:real-agent  # real stdio chain against a real agent
gjsify run app/dist/lotsman.gjs.mjs <command>
gjsify workspace lotsman-cli build:app        # → app/dist/lotsman-app.gjs.mjs (GTK bundle)
```

Behaviour rules that change every task:

- **A hook set to `0` or `false` is off**, in lotsman and the stand-in alike.
- **Every pointer-only hook goes through the surface**, never around it.
- **Failures are classified by type and turn state, never by wording**; only `auth` and
  `unsupported` earn a dialog; `model` and `rate-limit` get one banner per session over the composer
  (`limit-notice.ts`). `'auth'` vs `'model'` is `FailureContext.promptSent`, required so a
  call site cannot omit it.
- **Free models are detected by rule (`isFreeModel`), never listed by hand, never auto-selected or
  hidden**; every one in use earns `FREE_MODEL_WARNING`.
- **The permission dialog: both end button slots are a decline**, `buildDialog` names
  `default_response` explicitly, no allow option holds the focus.
- Phone floor is 360 px (`WINDOW_MIN_WIDTH_PX`).
- **GJS is mandatory, not optional**: a pure Node test would be green and miss the real question. If
  a change makes the Node run impossible, the change is in the wrong file.

Measurements, dev hooks, GTK behaviour and the dual-run rationale:
[docs/dev-fixtures.md](docs/dev-fixtures.md), [docs/surface-rules.md](docs/surface-rules.md),
[docs/toolchain-traps.md](docs/toolchain-traps.md).

`refs/acp/schema.v1.json` is the normative artifact; refresh with `./scripts/update-acp-schema`.
`scripts/check-schema.mjs` fails the build when code and schema disagree — read the diff before
committing a refresh.
Every other `refs/` entry is read-only inspiration, never build input:
[docs/references/index.md](docs/references/index.md).

## Packaging

**The `gjsify.flatpak` block in `package.json` is the source of truth**. `npm run packaging:validate`
is THE gate (`--show-manifest` only prints). Details: [docs/packaging.md](docs/packaging.md), [data/README.md](data/README.md).

## What is deliberately not here yet

A web surface · Telegram bot · a chat channel for `lotsman listen` (the messenger was removed, [ADR 0041](docs/adr/0041-messenger-removed.md)) · MCP wiring beyond one task's rights
· troedler integration · Claude Code adapter. Status and rationale: [docs/roadmap.md](docs/roadmap.md).
