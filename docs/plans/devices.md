# Plan: lotsman across devices

**Read this first** after a compaction or a handover. It is the single source of status for the
devices work; update the step's row and the log after every step.

## Goal

Lotsman instances on one person's devices (desktop, laptop, headless server, phone, VMs with
another OS) find each other and connect over the fastest path. On top of that:

1. **Questions everywhere.** Open questions (replies and permission requests) appear on every
   paired device until answered. The first answer wins; the others show "answered on <device>".
2. **Sessions on other devices.** A new session picks the device it runs on. The sidebar lists the
   sessions of all devices, remote ones marked with device name and icon, offline ones greyed. An
   agent may pick a device for a subsession (other OS, stronger machine).
3. **Remote sessions as if local.** Every paired device can type into, cancel and answer any
   session of any other device, with the same chat surface as a local one (Phase 3 + 4.8).
4. **Agents talk to agents.** An agent may start sessions on other devices, send a prompt to
   another session and ask it a question; every such call goes through the same rights and
   cards as a person's (4.6, 4.9).
5. **Files across devices.** Images and files (screenshots, attachments) travel between paired
   devices: pasting an image into a remote session's composer sends it to the origin, an agent
   can hand a file to a session on another device, and a person can send a file to a device
   (4.10–4.11).
6. **Internet** last. First the local network and a direct address, which also covers a VPN
   (WireGuard, Tailscale).

The transport is a shared gjsify package, `@gjsify/peer` (working name), so other apps can reuse
it.

## Model

- **Peers, not a star.** Every node is equal. A session belongs to the device it runs on; other
  devices watch and steer it. No data sync, no primary/secondary, no snapshots, no conflict
  resolution.
- **Device identity:** Ed25519 signing key, X25519 key, self-signed TLS certificate, key file mode
  `0600`, never in an environment variable.
- **Pairing:** QR payload with a single-use 128-bit secret and a MAC over both TLS certificate
  fingerprints. Keys are pinned; no certificate authority.
- **Device list** with per-device rights and revocation. Rights: *view*, *answer replies*,
  *grant permissions*, *start sessions*. A device never gains a right silently.
- **Discovery:** signed UDP beacon plus a manual address (from the QR code); mDNS via Avahi later.
- **Channel:** WebSocket over mutual TLS with pinned fingerprints; framed request/response/event
  protocol with multiplexing and heartbeat. Whoever can listen, listens; both sides may dial.
- **Path choice:** all candidates in parallel (Happy Eyeballs, RFC 8305), lowest round trip wins,
  re-measured continuously, switch on network change (`Gio.NetworkMonitor`), reconnect.
- **WebRTC DataChannel** is the last channel (Phase 5). No own server and every NAT are not both
  possible: hard NATs need TURN.
- **Guardrails stay.** Permission requests always reach a person (ADR 0023), never self-approval
  (ADR 0014), no stored grant (ADR 0003). A remote device is one more channel into
  `answerQuestion`, checked against its rights on every answer.

## Status legend

`todo` · `doing` · `review` (PR open) · `done` · `blocked` · `skipped`

## Phase 0 — Record the decisions

| # | Step | Repo | Branch / PR | Gate | Status |
|---|---|---|---|---|---|
| 0.1 | This plan | lotsman | #244 | PR merged | done |
| 0.2 | ADR `@gjsify/peer`: identity, pairing, device list with rights, discovery, channel, path choice, protocol | gjsify | gjsify#2828 (ADR 0156) | ADR merged | done |
| 0.3 | Issues for the gaps: mDNS via Avahi/D-Bus, SPKI pinning, X.509 generation (if `asn1.ts` cannot), TLS `minVersion`/`ciphers` no-ops | gjsify | #2829 #2830 #2831 | issues filed | done |
| 0.4 | ADR 0030: devices, questions on all devices, sessions on other devices, per-device rights | lotsman | #244 | ADR merged | done |
| 0.5 | Note in steuererklaerung ADR 0006: channel and pairing come from `@gjsify/peer` | steuererklaerung | steuererklaerung#319 | PR merged | done |

## Phase 1 — `@gjsify/peer` (each step with tests under GJS)

| # | Step | Repo | Branch / PR | Gate | Status |
|---|---|---|---|---|---|
| 1.1 | Device identity: keys, self-signed cert, fingerprint, storage | gjsify | gjsify#2832 | tests green GJS+Node | done |
| 1.2 | Pairing (QR payload, single-use secret, MAC over fingerprints), device list with rights and revocation; pure logic | gjsify | gjsify#2836 | tests green | done |
| 1.3 | Channel: WebSocket over mutual TLS, pinned fingerprints, framed protocol, multiplexing, heartbeat | gjsify | gjsify#2837 | loopback test green | done |
| 1.4 | Discovery: signed UDP beacon + manual address | gjsify | gjsify#2839 | two-process test green | done |
| 1.5 | Path choice: parallel candidates, RTT, network change, reconnect | gjsify | gjsify#2841 | tests green | done |
| 1.6 | Release; bump all `@gjsify/*` pins in lotsman | gjsify, lotsman | lotsman#251, 2.1 PR | lotsman tests green | done: pins at 0.64.72 (lotsman#251 had 0.64.71; 0.64.72 adds `@gjsify/crypto/asn1` and the beacon/path race fix) |

## Phase 2 — Questions on all devices

| # | Step | Repo | Branch / PR | Gate | Status |
|---|---|---|---|---|---|
| 2.1 | `lotsman devices pair\|list\|rename\|revoke\|allow\|deny`, rights per device | lotsman | feat/devices-cli | tests green | done (lotsman#252, #253; GJS+Node 2521 tests green) |
| 2.2 | Peer node in `lotsman listen`; `QuestionChannel` "devices"; resend open questions on reconnect; remote answers into `answerQuestion` with origin device and rights check | lotsman | feat/devices-node | tests green | done (lotsman#254) |
| 2.3 | Window: questions from other devices, notification with answer buttons, "answered on X" | lotsman | feat/window-remote-questions | headless screenshot | done (lotsman#258), shot `docs/design/screenshots/remote-questions.png` |
| 2.4 | Publish permission requests of interactive window chats as questions | lotsman | feat/window-question-publish | tests green | done (lotsman#260) |
| 2.5 | Lock screen: only "Lotsman has a question (session X)" until unlocked | lotsman | feat/lock-screen-question | tests green | review: PR open, GJS+Node 2556 tests green |
| 2.6 | Phone as a headless node, end to end | lotsman | — | manual run logged | todo |
| 2.7 | `lotsman_ask_person`: an agent in any window chat asks the person; card, sidebar mark, published as a `reply` question (ADR 0032) | lotsman | feat/ask-person | headless screenshot, tests green | review: PR open |
| 2.8 | Devices page in Preferences (list, rights, rename, revoke, pair by QR/text) and the window runs the device node when no `listen` of the profile does (`node.lock`); one core (`DeviceManager`) for CLI and UI | lotsman | feat/devices-ui | headless screenshots at 360 px, tests green | done (lotsman#271) |
| 2.9 | Scan a pairing code: camera (Camera portal, GStreamer, `zbar` if present) or picture file; pure TS decoder in core; scanned pairing code confirmed before pairing, other payloads rejected (ADR 0033) | lotsman | feat/qr-scan | headless screenshots at 360 px, tests green | done: PR #272 merged |

## Phase 3 — Move the session host out of the window

Largest refactor. **Own plan first (Opus)**: `SessionDesk` moves into a host without GTK; the
window connects to it locally; sessions survive a closed window.

| # | Step | Repo | Branch / PR | Gate | Status |
|---|---|---|---|---|---|
| 3.0 | Write `docs/plans/session-host.md` | lotsman | #279 | PR merged | done |
| 3.1–3.8 | Steps of [session-host.md](session-host.md): `ChatBackend`, `HostedSession`, `SessionService`, host lock, local link, window on the host, `listen` host, closed window | lotsman | #281–#289 | per step | done (3.4 skipped; open points in session-host.md log) |

## Phase 4 — Sessions on other devices

Pulled forward before Phase 3 for reading and answering (ADR 0034): the origin serves from its own
records and question store, so a `listen` node and a window node both serve. Session text crosses
only the pinned device channel and is cached in memory only. Prompting a remote session waits for
Phase 3 and reuses the same request shape.

| # | Step | Repo | Branch / PR | Gate | Status |
|---|---|---|---|---|---|
| 4.0 | One jump target (device, session, card id) for every question; notification and strip point at the card, local and remote alike (ADR 0034) | lotsman | feat/question-target | probe + screenshots at 360 px and desktop, tests green | review: PR open |
| 4.1 | Protocol on the device channel: `s.list`, `s.read {id, after?}` (needs `view`, checked per call); `q.open` carries session id and the card (ADR 0034 §4) | lotsman | — | two-node loopback test | done (#293) |
| 4.2 | `RemoteSessions` in the window: memory-only lists and transcripts per device, poll 2 s while open; an offline device keeps its last list greyed until window close (ADR 0034 §8), dropped on revoke, lost `view` or window close; read through `listen`'s node over the local link when it holds the node (§9) | lotsman | feat/remote-via-listen | tests green | done (#296); via listen: #302 |
| 4.3 | ~~Sidebar: sessions of other devices grouped per device~~ (replaced by 4.12), *waits for you* mark, offline greyed; read-only transcript page; the remote card answered inline (`reply`/`grant` on the origin); strip only a pointer | lotsman | — | headless screenshots at 360 px and desktop | done (#296) |
| 4.4 | "answered on <device>" log line in `listen` and the window | lotsman | — | tests green | done (#293, #296) |
| 4.5 | New session: "Run where?" with OS and agents per device, cwd on the target (after Phase 3; `s.prompt`/`s.start` take the 4.1 call shape) | lotsman | feat/run-where | tests green | done (#304) as a "+" per device group; the regular flow is 4.13 |
| 4.6 | `device` param (id or name) for `lotsman_session_start`, checked like the person's start (`start`, else ask, 4.7); `lotsman_sessions_list` lists devices (OS, arch, agents, online) and their sessions | lotsman | — | tests green | done (#317) |
| 4.7 | Starting remotely needs the *start sessions* right, else ask the person | lotsman | feat/ask-to-start | tests green | done (lotsman#305) |
| 4.8 | Remote transcript writable: prompt, cancel, model/mode switch through `s.prompt`/`s.cancel` (after Phase 3); the same `LotsmanChat`, no remote-only chat | lotsman | — | two-node loopback test | done (#303) |
| 4.9 | Agent ↔ agent: tools `lotsman_session_send` / `lotsman_session_read` / ask another session, local and on other devices; a call is labelled with the asking session, needs `start`/`reply` like a person's, never answers a permission card ([ADR 0035](../adr/0035-agents-talk-to-agents.md), proposed) | lotsman | #287 | ADR + tests green | ADR merged (proposed); tests todo |
| 4.10 | File transfer on the device channel: chunked, size-capped, hash-checked, needs a right per call; lands in the origin's state dir (0600), never auto-opened ([ADR 0036](../adr/0036-files-across-devices.md), proposed; blob API in `@gjsify/peer`) | lotsman, gjsify | docs/adr-files-across-devices | ADR + two-node loopback test | done (lotsman#288) |
| 4.11 | Uses: paste/drop an image into a remote composer (ACP image block on the origin), screenshots from one device into a session on another, agent tool to send a file to a session/device, "Send to device" in the UI (ADR 0036 §4) | lotsman | — | tests + probe screenshot | todo |
| 4.12 | One session list for every device (ADR 0034 amendment §8): same row, sort, tree and collapse; device chip, offline greyed; filter *Only this device* | lotsman | — | headless screenshots at 360 px and desktop, tests green | review |
| 4.13 | Device row on the new-chat card and on a new sub-session (ADR 0034 §10); cross-device parent on `start` and `s.list` (§11) | lotsman | — | two-node loopback test, screenshots | todo |

## Phase 5 — Internet

| # | Step | Repo | Branch / PR | Gate | Status |
|---|---|---|---|---|---|
| 5.1 | Relayed transport and relay server in `@gjsify/peer`: rooms, access keys, TLS over the joined stream, direct path replaces relayed; the program `gjsify-relay` and its image ([ADR 0059](../adr/0059-devices-over-the-internet.md), proposed) | gjsify | gjsify#2870, replaced by gjsify#2886 | two devices, relay and proxy in containers; GJS and Node | done; in gjsify 0.66.0 |
| 5.2 | Tunnels survive a change of channel; then `lotsman devices relay`, room secrets, Preferences, internet access per device (off by default), "through the relay" in the window | lotsman | #552, feat/devices-relay | tests + screenshot at 360 px | review |
| 5.3 | Relay on the person's server; phone on mobile data reaches the desktop; keepalive measured on the phone | lotsman | — | manual run recorded in the log | works, battery not measured |
| 5.4 | Direct path across networks: WebRTC DataChannel with STUN, signalled over the relayed channel | gjsify | — | test green | later |

Iroh only as a sidecar, so second choice.

## Out of scope here

The tax app adopting `@gjsify/peer` (its own plan). A storage mailbox (folder, WebDAV, S3) for
offline devices: maybe later, for questions only.

## Open questions

- Answered 2026-12-13: open questions reach an offline device on its next connect; no mail, no
  mailbox (content would cross a third-party server). Maybe later: a content-free hint if no device
  answered for a while.
- Answered 2026-12-13: no VPN between the devices, so away from home needs Phase 5.
- Answered 2026-12-13: the first second node is the phone.

## Log

- 2026-12-12 — Plan written (0.1).
- 2026-12-12 — ADR 0156 (gjsify#2828), gap issues gjsify#2829–2831; X.509 builder lives inside `@gjsify/peer` (no Node API to extend). ADR 0030 written (0.4).
- 2026-12-12 — #241 merged a git directory instead of the plan: a worktree of a submodule inherits
  `core.worktree` from the submodule's config, so `git add -A` staged the gitdir. #243 restored the
  tree. **Lesson: never `git worktree add` from the hub's submodule checkout; work in a plain clone
  under `~/Projekte/.worktrees/` and check `git rev-parse --show-toplevel` before the first commit.**
- 2026-12-12 — 0.5 PR open; 1.1–1.3 delegated to a child session working in a plain clone.
- 2026-12-13 — 1.1–1.3 merged (gjsify#2832, #2836, #2837). The channel carries its own RFC 6455
  framing over `@gjsify/tls` because `@gjsify/ws` (libsoup) cannot present client certificates.
  1.4–1.5 delegated. History of lotsman `main` rewritten to drop the #241 merge (no content lost).
- 2026-12-13 — 1.4–1.5 merged (gjsify#2839, #2841). `@gjsify/peer` 0.64.71 is on npm; 1.6 bumps all `@gjsify/*` pins in lotsman to it (check and GJS+Node tests green). 0.64.71 may predate the beacon/path race fix.
- 2026-12-13 — 1.6 merged (lotsman#251, pins at 0.64.71). 2.1 written (core `devices.ts`, CLI `devices`, German catalogue, docs); `check` is green but the GJS/Node test bundle fails to build: `@gjsify/peer@0.64.71` imports `@gjsify/crypto/asn1`, absent from the published `@gjsify/crypto` exports (0.64.71 and 0.64.72-next.406). Needs a gjsify release.
- 2026-12-13 — gjsify 0.64.72 is out (`@gjsify/crypto/asn1` exported, beacon/path race fixed). 2.1 bumped all pins to 0.64.72; check and GJS+Node tests green (2521). Note: a stale `~/.cache/gjsify/metadata` made `gjsify install` say "No version of @gjsify/cli satisfies 0.64.72"; clearing it fixed that.
- 2026-12-13 — 2.1 merged (lotsman#252, #253). 2.2 written: `DeviceNode` in `@lotsman/core` (`questions/device-node.ts`) on `@gjsify/peer` 0.64.72 (endpoint, beacon, one `PeerLink` per device). The node compares the question store with what each connected device was told every 2 s, so a local `lotsman answer`, an expiry and a reconnect all flow through one diff. Mirrors get local ids `R1…` (`Question.origin`), hold no session, action or token, and are excluded from task ceilings. `answerQuestion` hands a mirror to `deps.forward`; without a node (the `lotsman answer` process) a mirror says where to answer it. The origin also requires `view` for a remote answer. Two-node loopback test under GJS and Node. Not done: `lotsman answer R1` from a second process cannot forward (needs the node in `listen`; 2.3 answers from the window through `listen`).
- 2026-12-13 — Preferences: "Ask before a session is started" moved out of "Main session" into its own "Sessions" group, reworded for every session (lotsman#255, ADR 0023 amendment); German catalogue updated. Not a plan step.
- 2026-12-13 — 2.3 written. `RemoteQuestionTracker` (`@lotsman/core`, no gi) turns two reads of the store into rows and the events appeared/resolved; `RemoteQuestionStrip` (window) draws them above the session list and sends a `Gio.Notification` with the buttons. The window runs no node: it files `{question, text}` in `answer-requests/` (`app/src/core/answer-inbox.ts`, mirror ids only, dropped after 10 min) and `listen` calls `answerQuestion`, which forwards a mirror. Headless screenshot taken with synthetic mirrors (a headless session has no notification daemon, so the banner itself was not seen). Not done: `lotsman answer R1` as its own process still cannot forward.
- 2026-12-13 — 2.4 written. `WindowQuestions` (`@lotsman/core`, `questions/window-publish.ts`) puts a window chat's permission request into the question store as `W1…` (user `window`), so `listen`'s `DeviceNode` mirrors it to paired devices. The card stays the first place asked. The widget (`publishQuestion` option) watches the store: a remote answer arrives through `answerQuestion`, and the card is settled with the agent's own `allow_once`/`reject_once` — the token is minted in the window, never an `allow_always`. The window's own answer closes the stored question; the first answer wins (a settle on a question no longer open does nothing). At most 3 open window questions are published; a window start cancels what a dead window left, and `listen`'s restart sweep leaves `W` questions alone. Not done: no real two-device run (loopback and unit tests only); a second process writing the store at the same moment can lose an update, and the question then expires.
- 2026-12-13 — Open questions answered (see above). Sub-session starts no longer ask (lotsman#255).
- 2026-12-13 — 2.4 merged (lotsman#260). 2.5 written. `noticeFor` (`@lotsman/core`, `questions/lock-notice.ts`) decides the notification text: locked, the title is "Lotsman has a question (session X)" with no body and no answer buttons; unlocked, the full one. `screen-lock.ts` reads `GetActive`/`ActiveChanged` from `org.gnome.ScreenSaver`, else `org.freedesktop.ScreenSaver`; with neither the screen counts as unlocked. A question that arrived locked gets its full notification, replacing the bare one, when the screen unlocks. X is the question's task, or the device name for a window chat's request (the session id is not on the wire). Not done: the lock path was not seen on a real locked screen (headless has no screen saver); only the text decision is tested.
- 2026-12-13 — First two-device run: "desktop questions are not mirrored" was not a mirroring bug. All 8 questions `lotsman questions --all` showed as `open` had `expiresAt` in October (never swept, status still `open`), so none was open and the diff rightly sent nothing. Fixed the display (`expired <date>`), `listen` now logs per device: connected (dialled/accepted), view granted or not, open count, and "sent N open question(s)" / "received a question (kind)", no content. A test pins both dial directions (origin dials) and that an expired-but-`open` question is not sent. Not checked: a live mirror once a real question is open (needs a fresh question and the new build in the units). opencode may not ask for `/tmp` writes; not a 2.4 finding.
- 2026-12-14 — 2.7 decided by the person and written (ADR 0032). `lotsman_ask_person` in `lotsman mcp` files a `person_ask` control request; the window's `SessionDesk` finds the asking chat by its token and `LotsmanChat.askPerson` shows a card (`ask-card.ts`) and publishes a `W…` `reply` question with `choices` (`WindowQuestions.publishAsk`). A remote answer goes through `answerQuestion`, which stores the text in `reply` for the window to take; `DeviceNode` notes `answeredOn`. Chats without session tools get an ask-only token. No answer is "Not answered". Headless shot `docs/design/screenshots/ask-person.png` (probe `app/tests/probes/ask-person.ts`); GJS+Node tests green. Not done: no run against a real agent or a second device; the agent's own MCP timeout may end a long wait first.
- 2026-12-14 — Real two-device test: the development window's questions never reached `listen` because the window uses `lotsman-devel/` (build profile) and the normal `listen` uses `lotsman/`. Fix: `--profile development` / `LOTSMAN_PROFILE` on the CLI (`profileForRun`), docs/listen.md, unit example, ADR 0030 amendment, test. Start the matching one with `lotsman listen --profile development`.
- 2026-12-14 — 2.8 written. A person testing on a real phone saw nothing: pairing and rights were CLI only and the window ran no node. `DeviceManager`/`DeviceStore` (`@lotsman/core`, no gi) now sit under `lotsman devices` and *Preferences → Devices* (`devices-page.ts`: ExpanderRow per device with four switches, rename, revoke dialog; pairing code as QR from a pure encoder `qr.ts` plus selectable text, 5 min; paste field). `NodeLock`/`NodeKeeper` (`questions/node-lock.ts`) keep one node per profile: the window runs it unless `listen` holds `devices/node.lock`; `listen` asks the window to yield. `presence.json` carries connected/last seen from the node to other processes. Remote answers in the window go straight to the node when it runs it. Headless shots at 360 px (`docs/design/screenshots/devices-list.png`, `devices-pair.png`, probe `app/tests/probes/devices-page.ts`); the QR in the shot decodes with zbar to the pairing URI. Docs: `LOTSMAN_PROFILE=development` is the way under `gjsify run` (gjs swallows `--profile`). Not done: no run on a real phone; for one short non-ASCII text (`abcdeé`, version 1) the encoder differs from `qrencode` module for module, cause not found (ASCII short texts decode correctly; zbar reads the `é` bytes in its own charset); texts of 40–600 chars match `qrencode` exactly, and pairing URIs are in that range.
- 2026-12-14 — 2.7 follow-up: pi gave up on a long `lotsman_ask_person` (60 s default MCP timeout, progress resets it; opencode core 12 h default, older builds shorter). The tool now waits 30 s per call and answers "Still open" with the id; a call with `{id}` waits on the same control request (no new card, no second mirror); an answer between calls stays in the control response. `createToolServer` passes a `ToolContext.progress` and the `lotsman mcp` writes `notifications/progress` per 5 s when the call has a `progressToken`. ADR 0032 amended. Synthetic tests (`ask-person-wait.test.ts`), GJS+Node green. Not done: not re-run against real pi/opencode.
- 2026-12-14 — 2.9 written (ADR 0033). *Scan a code* under the paste field: camera button and image-file button. `decodeQr` (`@lotsman/core`, `qr-decode.ts`, pure TS, versions 1–40, L/M/Q/H, Reed–Solomon, rotated/mirrored/inside a larger picture); `classifyScannedCode` lets only a `parsePairingUri`-valid text through, which fills the field and waits for *Pair* in a dialog; anything else is shown as rejected. Camera: Camera portal → PipeWire fd → `pipewiresrc`, `zbar` in the pipeline when installed, else `decodeQr` on every third frame; no camera, no portal in a Flatpak or no GStreamer base: the button is off and the row says a screenshot still works. GNOME 51 runtime has `pipewiresrc`/`appsink`/`videoconvertscale` and no `zbar`; no `finish-args` change. Tests (synthetic): the QR in `devices-pair.png`, encoder round trips, damage, rotation, classification. Probe (`app/tests/probes/devices-page.ts`) under headless-run at 360 px: shots `devices-scan.png`, `devices-scan-confirm.png`; a still picture through the real GStreamer pipeline read the code with `zbar` and with `decodeQr`; the file path read it too. Found on the way: `1 << 30` inside a template literal made xgettext skip the rest of a file. Not done: no real camera, no portal dialog, no run on the phone.
- 2026-12-14 — Default rights changed (ADR 0030 amendment): a new pairing gets all rights (view, reply, grant, start) on both sides, from `DeviceManager`; CLI message and the scan-confirm dialog name them; the empty-list hint changed. Existing pairings untouched; switches and `devices deny` still revoke. `start` stays subject to `askBeforeStart`. Tests (synthetic): both sides list all four, deny takes one away.
- 2026-12-14 — Phase 4 pulled forward and re-planned (4.0–4.7, ADR 0034). 4.0 written: `QuestionTarget` (`@lotsman/core`, `questions/question-target.ts`) names every question's card by device, session and id on that device; `RemoteQuestionTracker({ here })` also lists the window's own `W…` questions; the strip is titled *Open questions* and gives a question with a card *Show* instead of answer buttons; its notification opens `app.open-question` and has no buttons; `LotsmanChat.revealQuestion` scrolls to the card and focuses the card itself. Probe `app/tests/probes/question-jump.ts` (shots `question-jump.png`, `question-jump-360.png`). Not done: remote targets route nowhere until 4.1–4.3 (the origin does not send the session yet); a question beyond the 3 published per window has no row.
- 2026-12-14 — The person set the end goal: remote sessions are used exactly like local ones (type, cancel, answer), agents may start sessions on other devices and talk to other sessions. Goals 3–4 and rows 4.8–4.9 added.
- 2026-12-14 — 3.0: [session-host.md](session-host.md) written. Host in core (`host/`), one per profile by lock, window is a viewer over `ChatBackend`, calls carry a principal so 4.5–4.9 are rows of one table.
- 2026-12-15 — 3.1–3.8: sessions run in a GTK-free host (`packages/core/src/host/`), in `listen` when it runs, else in the app process; a closed window leaves them running. Open for 4.x: the desk port in `window.ts`, publishing a card of a `listen`-hosted session with no window, listing `listen`'s live sessions in a new window. Details in [session-host.md](session-host.md).
- 2026-12-14 — The person added: files and images (screenshots, pasted images) travel between devices, also pasted into a remote session. Goal 5 and rows 4.10–4.11 added.
- 2026-12-15 — 4.9: ADR 0035 (proposed) written: send/read/ask tools on `h.prompt`/`h.read`, an `agent {device, session}` principal, label on every prompt shown in the target transcript, no card answers, hop/cycle/rate limits. Open questions for the person at its end.
- 2026-12-15 — 4.10/4.11: ADR 0036 (proposed) written: offer/chunk/done frames (256 KiB, hash, caps), right `files` per call, inbox `devices/inbox/<device>/` 0600, never auto-opened, 7-day retention; remote paste becomes an ACP image block on the origin; `lotsman_file_send`; blob API proposed for `@gjsify/peer`. Open questions at its end.
- 2026-12-15 — The person accepted the proposed answers to the open questions of ADR 0035 and 0036; both are Accepted.
- 2026-12-15 — 4.1–4.4 written. 4.1 (#293): `s.list`/`s.read {id, after?}` on the device channel (`DeviceNode`), `view` checked per call through the session host's `mayCall` (so 4.8's `s.prompt`/`s.cancel` are rows of the same table); only line text, time and a tool line's head cross, the folder as its last segment; `q.open` of a `W…` question carries its session id and a `QuestionCard` (`*_always` dropped on both sides). Two-node loopback test. 4.2: `RemoteSessions` (`@lotsman/core`) keeps lists and followed transcripts in memory (snapshot, then deltas; a shorter total is a new snapshot); the window polls every 2 s; a revoked device or lost `view` is forgotten, an offline one keeps its last list greyed, window close clears all. 4.3: `RemoteSessionsPane` groups per device under the local list (`CollapseState`, closed by default, the heading carries the strongest mark); a row opens a read-only page (`LotsmanReader`, `@lotsman/widget`) whose open questions are the origin's own cards (`buildPermissionCard`/`buildAskCard`), answered inline through the mirror; the strip keeps only *Show*. Shots `docs/design/screenshots/remote-sessions.png`, `remote-sessions-360.png` (probe `app/tests/probes/remote-sessions.ts`). 4.4: `<id> answered on <device>` logged by origin and mirror; the page replaces an answered card by the resolution line. For 4.8: `LotsmanReader` is the stop-gap; 4.8 swaps it for `LotsmanChat` over a `ChatBackend` whose calls go over the device channel with a `device` principal. Not done: remote sessions are listed only while the window runs the node (with `listen` holding it the sidebar says so); no run between two real devices.
- 2026-12-15 — Phase 3 leftovers closed. (a) #298: `UnwatchedCards` (`host/unwatched-cards.ts`) publishes a hosted session's card as a `W…` question exactly while no viewer shows it (remote yes = `allow_once`; a viewer arriving, the card closing or the session ending cancels it); `listen` reconciles every second; a window connecting to `listen` no longer cancels open `W…` as stale. (b) #299: a window polls the host's `list` every 2 s (link or own service) and marks running/waiting rows no chat of it holds; an unknown live id reloads the list once. (c) #300: the desk's `SessionHost` port is `deskHost` in `app/src/core/desk-host.ts` (no gi); `live`/`cancel` fall back to the host for a session no chat holds. Loopback test over a real link covers (a)+(b). Refactor commits: `refactor(gui): share the session row's activity mark` (#296), `refactor(gui): the desk's session-host port leaves window.ts` (#300). Not done: no end-to-end run with a real `listen` and a second device; `start`/`ask` of the desk still need a window (4.5/4.7).
- 2026-12-15 — Remote sessions through `listen` (ADR 0034 §9). `listen`'s session host link serves `devices.peers/list/read/answer` (`host/device-desk.ts`) from its node; the window's `remoteSource` reads its own node or that link, and answers a mirror over it (inbox only if the link fails). Offline: greyed until window close, written in §8. Smoke, headless: stand-in device (`app/tests/probes/standin-device.ts`) paired via loopback, real `listen`, real window: group and card shown (`docs/design/screenshots/remote-via-listen.png`), `LOTSMAN_APP_REMOTE_CARD=Erlauben` pressed the card, the stand-in got `W1 yes`, both sides logged "answered on". Plain window after #300 (stand-in turn, no `listen`) fine (`window-desk-host.png`). Refactor commit: `refactor(devices): share the paired-peer reading`. Not done: no two real devices; the 4.8 writable transcript.
- 2026-12-15 — 4.8: a remote session opens as the same `LotsmanChat` over `RemoteBackend`; its calls go through a tunnel on the device channel (topic `s.link`, `host/tunnel.ts`) to the origin's session host, with the device as the principal. `mayCall` checks every call at the origin: `view` reads/attaches, `start` resumes a stored session, prompts, cancels and switches model/mode, `grant` answers a card (`allow_once` only, `*_always` stripped). A device opens no new session and reaches no `devices.*`. Works with the node in the window (serves its own host, or relays to `listen`'s via `as-device`) and in `listen` (the window pipes a local link into `listen`'s tunnel, `devices.pipe`). Without a tunnel the chat shows the polled transcript, "read only". Tests: `app/tests/unit/host/device-tunnel.test.ts` (two nodes on loopback, fixture agent: direct, through `listen`, other process). Smoke, headless: stand-in device now serves a host on a fixture agent; `LOTSMAN_APP_REMOTE_PROMPT` sent a prompt from the window, the agent answered and asked, card without "always" (`docs/design/screenshots/remote-chat.png`). Refactor commits: `refactor(host): a link is a FrameLink, not a socket`, `refactor(devices): wire lines become entries in core`, `refactor(host): mayCall checks read, config, resume`. Not done: 360 px shot (headless capture came out blank), no two real devices.
- 2026-12-15 — 4.5: a "+" on an online device's group opens "Run where?" in the page: the device's OS, arch and agents from its host (`info`, needs `view`), a folder typed as a path there (its home suggested), then the same chat on a session that host starts (`start {agent, cwd}`, needs `start`). The agent goes by key (`id:source`) and is resolved by the origin, never a command line from the device; a folder must be an existing directory there. Tests: `device-tunnel.test.ts` (info needs view, start needs start, unknown agent, relative and missing folder refused, prompt reaches the agent). Smoke, headless: stand-in device with `info`/`startFor`, `LOTSMAN_APP_REMOTE_CARD=new` started a session and `LOTSMAN_APP_REMOTE_PROMPT` prompted it (`remote-new-session.png`, `remote-new-session-360.png`); also a 360 px run for 4.8 now works. Not done: a folder picker on the target (typed path only).
- 2026-12-15 — 4.7: a device without `start` that starts a session (`start`) is not refused outright: the origin's window asks its person (`gui/ask-start.ts`, *Allow once* / *Deny*, closing is no), after resolving agent and folder so the question names what would run. A yes lets that device drive that one session on that link; its rights stay as they are, a stored session is still not resumed for it. Opening a stored session to read it asks nobody (4.8 stays read-only there). `listen` serving the tunnel has no person to ask and refuses with the rights' reason. Tests: `device-tunnel.test.ts` (a typo is refused before asking, no, yes, the yes covers only that session). Smoke, headless: `STANDIN_ASK_START=1` has the stand-in (with `view`, without `start`) ask to start on the window's machine; the dialog at desktop and 360 px (`remote-ask-start*.png`).
- 2026-12-15 — Real-device feedback on 4.3/4.5: the per-device groups and the "+" on them miss goals
  2–3. ADR 0034 amended (one list, device chip, device row on every new session, parent across
  devices); 4.3 replaced by 4.12, 4.5's regular flow is 4.13, 4.6 takes `device` as id or name and
  `lotsman_sessions_list` gains devices.
- 2026-12-15 — 4.12 written. `RemoteRows` (`app/src/core/remote-rows.ts`, no gi) turns the devices'
  lists into `SessionRecord`s keyed `remote:<device>:<id>` with the parent rewritten to its row's key
  (same device, this device, a third one); `SessionList.setRemote` merges them with the local records,
  so sort, date headers, tree and collapse are one code path. A remote row has a device chip
  (`deviceChip`), no row menu, is dimmed when offline, opens through `onOpenRemote`; *Only this device*
  in the main menu (`win.only-this-device`, memory only). The per-device groups and their "+" are gone
  (4.13 brings the device row to the regular new session). Probe `remote-sessions.ts` (shots
  `one-session-list.png`, `-360.png`). Found, not caused here: the probe's card checks fail on `main`
  too since 4.8 (the page is a `LotsmanChat` without a tunnel, so the mirror's card is not drawn).
- 2026-12-15 — 4.13 part 1: the new-chat card has a *Device* row (`NewChatCardView.setDevices`,
  `LotsmanChat` `newChatDevices`/`onNewChatDevice`): *This device* first and default, then the online
  devices with OS, arch and agents from their host's `info` (asked once per device while online,
  `RemoteSessionsPane.info`), from `deviceChoices` (`app/src/core/device-choice.ts`). Another device
  opens that device's form (agents and folder there), which has the same row; *This device* there goes
  back to the window's new chat. 4.7's ask-to-start still applies at the origin. Probe
  `device-row.ts` (shots `device-row.png`, `-360.png`). Not done: the draft typed before switching is
  not carried over; no run of the whole window with the stand-in device for this step.
- 2026-12-15 — Housekeeping. #308: the composer has one button (send / stop / send now); opencode's Ctrl+B
  (background a running tool) is not reachable over ACP (#307). #311: `@gjsify/peer` is on `next`
  (blob transfer, gjsify#2844; the flap fix, gjsify#2845: only the winning path is upgraded) and a
  device stays online 5 s after its last channel closed. #327: a session's parent may be on another
  device (`parentDevice`, display only). #328: the settings mode test no longer depends on the umask.
  Open: receive-loop suite timeouts under GJS (#315), the `remote-sessions` card probe (#316), the
  `device` parameter for the AI (4.6, #317), the device row for sub-sessions and drafts (#319).
- 2026-12-18 — One session, one avatar. The sidebar avatar (#323) hashed the list key, which for a
  remote row is `remote:<device>:<id>`, so a session looked different on the device it runs on and on
  one that lists it. `avatarOfRow` (`session-avatar.ts`) hashes the session's own id (the row's
  `RemoteOrigin.sessionId`), the id `s.list` has always carried: no wire change, and a peer on an older
  build is unaffected (each device decides its own rows). A session started over (ADR 0029) has a new
  id and so a new avatar, on every device alike.
- 2026-12-24 — ADR 0059 written: relay first, WebRTC later (#324). Checked in the source: `@gjsify/tls` upgrades a given socket as client and as server. Nothing built.
- 2026-12-26 — 5.1 built in gjsify. #2870 brought a relay over raw TCP. #2886 replaces it: WebSocket behind
  the person's own HTTPS server, public keys only on the relay, a program and a container image of its own,
  so 5.2 has no `lotsman relay` any more. Its end-to-end test runs two devices, the relay and nginx in
  containers: proxy and relay restarted, idle for longer than the proxy allows, a revoked key, a stranger,
  a flood, a changed byte, large files both ways. Not checked: a phone on mobile data and its battery (5.3).
  ADR 0059 now says what was built, what the relay sees and which attacks remain. #2886 is not merged yet.
- 2026-12-26 — 5.2 written. Tunnels move to a new channel (#552). On top of that the relay: `AllowedRooms` gives a
  room only for a device whose switch is on, so the switch needs no change in `@gjsify/peer`. The switch is kept in
  `devices.json` as `internet`, beside the rights and not one of them (`devices-internet.ts`). Found while testing: both
  devices dial at once, so a second relayed channel could open just after the switch was turned off; it is checked when
  it opens now. Run with the real relay program and two `listen` in a network namespace of their own. Waits for the
  first gjsify release with #2886.
- 2026-12-26 — gjsify#2886 merged and released in 0.66.0; all pins in lotsman moved to it.
- 2026-12-28 — 5.3, first run. The relay runs as a container behind nginx on a server of the person's own. A phone
  with Wi-Fi off reached the desktop through it on mobile data, and the person wrote in a chat that runs on the
  desktop. With Wi-Fi on again the direct channel took over, and the chat went on. Setting it up showed that the
  image could not check a `wss://` address and that the guide's health check needed a shell (gjsify#2940).
  Still open: what the ping every 50 s costs the phone's battery.
