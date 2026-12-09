# Plan: session tools for every session, the main session as the voice assistant, agent-built surfaces

- Status: **Draft** (2026-12-09), for Pascal's review
- Replaces parts of: [ADR 0021](../adr/0021-the-main-session.md) points 4 and 5
- New ADRs it leads to: 0023 (session tools in every session), 0024 (the main session as the
  voice assistant), 0025 (agent-built surfaces)

Three changes. They share one principle: **a capability is a tool any session can be given; the
main session differs by its surface and its extra tools, not by a privilege over the others.**

## 1. Session tools in every session (ADR 0023, amends ADR 0021 § 4–5)

**Today.** Only the pinned main session gets `LOTSMAN_MAIN_TOKEN`, so only its `lotsman mcp` lists
`lotsman_session_start/send/read/list/stop`. A child gets no session tools ("no grandchildren").

**Change.** Every session's `lotsman mcp` gets a per-session token and the session tools. Nothing
about the permission rules of ADR 0021 § 4 gets weaker:

- **The token is per session, minted per process start**, never stored. The desk maps token →
  session id, so every request knows which session asked. That replaces "is it the main session?"
  with "who is the parent?".
- **A tree, with limits instead of a ban.** Each session records its `parent`. Limits, all in
  settings with conservative defaults: depth (default 2), live children per session (default 3),
  live sessions in total (phone: the existing resource limit of § 6). Over a limit the tool answers
  a refusal with the reason, not a question.
- **No laundering, at any depth.** A child's rights are the minimum along its whole path, not only
  its parent's. Starting a child with Auto, a bypass mode or a folder outside the roots is always a
  question to the person, exactly as today.
- **Permission requests still go to the person**, never to the parent agent. The card names the
  path ("‹main› › ‹refactor› wants to run …").
- **The self-approval rule stands.** No session tool answers, clicks or approves. The test that
  fails on an approving tool name runs over the whole tool list.
- **A session can only reach its own subtree.** `session_read`/`send`/`stop` on a session that is
  not a descendant is refused. The main session's subtree is its own tree plus, on request, other
  root sessions read-only (its job is the overview).
- **Off switch:** settings `sessionTools: "main" | "all" | "off"`, default `all` after this lands.

**UI.** The sidebar shows children under their parent (collapsible), with a mark for "started by
an agent". Stopping a parent asks whether to stop its children.

**Pi.** Pi's subagent extension starts Pi processes that Lotsman never sees. Through the session
tools, a Pi session starts *any* agent as a visible Lotsman session instead. An optional Pi
extension (`lotsman-pi`, shipped in this repo, opt-in) maps Pi's `subagent` tool onto
`lotsman_session_start`, so Pi's own workflow and Lotsman's tree agree.

## 1a. MCP servers and tools chosen before a session starts

**Today.** The new-chat card starts with every server of the host/profile on; a server can be switched
off per conversation (`mcp-toggles.ts`, applied with `session/resume`), and a pick made before the
first message is held (`#mcpOffPending`). Only whole servers, and only the person.

**Change.**
- **The new-chat card lists every available server** (host, profile, workspace `.mcp.json`) as a
  switch, before the agent starts. The choice is remembered per agent in `newChat` memory, like
  model and effort.
- **Per tool, not only per server.** Expanding a server lists its tools (Lotsman asks the server for
  `tools/list` once, cached like the options cache). Lotsman passes the server on unchanged and
  filters through a thin proxy (`lotsman mcp-filter <server> --allow a,b`) that answers `tools/list`
  with the allowed subset and refuses calls to the rest. Servers stay opaque: only names are read.
- **An agent picks too.** `lotsman_session_start` takes `mcp: { <server>: true | false | [tools] }`.
  The rule of § 1 applies: a child gets at most what its parent has (minimum along the path), so an
  agent can only narrow, never add a server the person did not give it. Adding one is a question to
  the person on the filled-in card.
- **Shown on the session**: the active servers and tools (#149's session info) on the card and in
  `lotsman_session_read`.
- Tests: subset filtering, refusal of a filtered tool call, the minimum rule, remembered choice.

## 2. The main session as the voice assistant (ADR 0024)

Its distinction is the surface and the toolset:

- **Voice first.** The main page opens in conversation mode (ADR 0010): wake word / power-key hold
  (phone), push to talk (desktop), spoken replies under the short-answer contract (ADR 0021 § 7).
  The transcript stays, voice is a mode of the page, not a second app.
- **Its own page**, not a chat row: a status header (what runs, what waits for the person), the
  sessions it manages as cards, the last spoken exchange large, the composer below.
- **Assistant tools, each its own opt-in MCP server**, from the workspace apps that already exist:
  calendar and reminders (`reminder`), mail and contacts (`curlew`), documents (Paperless via
  `steuererklaerung` — read only, never sums or bodies into a spoken answer), the phone (`device`
  MCP, ADR 0021 § 10), the browser (`beifahrer`). Lotsman knows none of them by name (MCP is passed
  through); a profile lists them. Every write is a confirmation (ADR 0011 § 3).
- **Spoken permission answers** keep the fixed template and the closed "ja"/"nein".

## 3. Agent-built surfaces (ADR 0025)

An agent shows the person something it built: a chart, a form, a small tool for the task at hand.
Offered as one Lotsman MCP tool, so every agent can use it, not only Pi:

```
lotsman_surface_show { kind, source, title, placement: "inline" | "window", id? }
lotsman_surface_update { id, source }      # replace, e.g. a live chart
lotsman_surface_close { id }
```

Events the person causes on a surface (a button, a submitted form) come back to the agent as a
user message tagged with the surface id — data, never an instruction to Lotsman (ADR 0011 § 4).

### Kinds, in the order they ship

| Stage | `kind` | Renders with | Runs where | Asks before showing |
| --- | --- | --- | --- | --- |
| 1 | `svg` | librsvg in a `Gtk.Picture` | in Lotsman (no script) | no |
| 1 | `markdown` | the transcript's own renderer | in Lotsman | no |
| 2 | `blueprint` | `Gtk.Builder` from a Blueprint, compiled with blueprint-compiler | in Lotsman, **declarative only** | no |
| 3 | `html` | `WebKit.WebView`, ephemeral, no network, CSP, no file access | WebKit's own web process | first time per session |
| 4 | `gjs` | a gjsify bundle (TypeScript, compiled by `gjsify build`) | **its own process**, sandboxed | every time |

**Blueprint (stage 2)** is the sweet spot for GTK: native widgets, Adwaita look, no code. Rules:
- An allow-list of widget types (layout, labels, buttons, entries, lists, `Adw.*Row`, charts as
  `Gtk.DrawingArea` are not allowed — that is SVG's job); `GtkBuilder` signal handlers and
  `Gtk.Builder` scope are **not** bound to anything in Lotsman. Instead a button carries an action
  name in a `surface.` action group that only produces an event back to the agent.
- No `GtkFileChooser`, no `GtkWindow`/dialog objects, no `<template>` of Lotsman's classes.
- Compiled out of process (blueprint-compiler), the XML checked against the allow-list before
  `Gtk.Builder.add_from_string`.

**HTML (stage 3)** is the Artifacts equivalent. A `WebKit.NetworkSession` that is ephemeral, a
`WebKit.UserContentManager` with one message handler (`surface`) as the only bridge, all
navigation and new windows refused, no `file://`.

**GJS (stage 4)** is the most powerful and the dangerous one. Code inside Lotsman's process could
reach the permission dialog, which is exactly what #151 closed. So: never in Lotsman's process.
It runs as `gjs -m` under bubblewrap (Flatpak: a portal subprocess) with no home access, no network
unless the person allows it, and `GJSIFY_DEVTOOLS_DENY` set. It opens its own window; inline it can
only appear as a picture it renders (an offscreen `Gtk.WidgetPaintable` sent as PNG).
Combination ("all of them") is the window case: a `gjs` surface may itself use SVG, Blueprint and
a WebView inside its own process.

### Where it lives

- `@lotsman/core`: surface model, validation (kinds, sizes, allow-lists), event routing. Pure.
- `@lotsman/widget`: the inline surface row and the surface window (stages 1–3).
- `app/`: the stage-4 runner (process, sandbox), Lotsman's MCP tools.
- Surfaces are part of the transcript record (source + kind), so a reopened chat shows them again;
  stage 4 shows a "run again" button instead of running on load.

## Order of work

1. ADR 0023 + § 1a (MCP choice per server and tool, for the person and the agent) + desk token per session + tree in the session record + limits + sidebar tree. Tests:
   depth/child limits, subtree access, rights as minimum over the path, the approval-name test.
2. ADR 0025 stage 1 (SVG, Markdown inline) with the MCP tool and the event path. Screenshot under
   `headless-run`.
3. ADR 0025 stage 2 (Blueprint) with the allow-list check.
4. ADR 0024: the main page and the assistant profile; uses the voice work of ADR 0010/0022.
5. ADR 0025 stage 3 (HTML), then stage 4 (GJS in a sandboxed process).
6. Optional `lotsman-pi` extension (subagent → session tool, surfaces from Pi's own JS).

## Open questions for Pascal

- Default depth 2 and 3 live children — right, or tighter on the phone?
- Should the main session read every root session, or only the ones it started?
- Stage 4 under Flatpak: a portal subprocess is enough, or a separate sandbox app id?
