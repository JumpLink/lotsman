# 30. Devices: questions on every paired device, sessions on another device

- Status: **Accepted**
- Date: 2026-12-12
- Deciders: Pascal Garber
- Related: [ADR 0003](0003-serve-tasks-questions-channel.md) (questions, channels, first answer
  wins), [ADR 0014](0014-agent-control-of-lotsman.md) (no self-approval),
  [ADR 0021](0021-the-main-session.md), [ADR 0023](0023-session-tools-in-every-session.md) (session
  tools, the tree), gjsify ADR 0156 (`@gjsify/peer`), [plan](../plans/devices.md)

## Context

The person runs Lotsman on more than one machine: a desktop, a laptop, a headless server, a phone,
VMs with another OS. Today each instance is an island. A question asked by a task on the server
waits until the person looks at the server; a session that needs Windows or a bigger GPU cannot be
started from the desktop.

`@gjsify/peer` (gjsify ADR 0156) gives each instance a pinned identity, a QR pairing, a device list
with opaque rights, a signed LAN beacon and a framed channel over mutual TLS. This ADR decides what
Lotsman puts on top.

## Decision

### Devices

- A **device** is one paired Lotsman instance. Its key file and device list live in Lotsman's
  state directory (`devices/identity.json`, `devices/devices.json`, both `0600`, directory `0700`).
  Neither holds a grant in the sense of guardrail 1: a right says which *kind* of answer a device may
  carry, every answer is still checked one by one.
- The **peer node runs in `lotsman listen`**, the headless process that already holds the question
  store and runs as a user service. The window does not open a second node; it reads the same
  question store it reads today and asks `listen` to forward what needs a network.
- `lotsman devices pair | list | rename | revoke | allow | deny` manages the list. `pair` prints the
  QR code (terminal) or scans a pasted string.
- **Rights per device**, each off until the person turns it on, on this device, for that device:

  | Right | Lets the other device |
  |---|---|
  | `view` | see this device's open questions and sessions |
  | `reply` | answer `reply` and `person` questions |
  | `grant` | answer `permission` questions (yes or no) |
  | `start` | start a session here |

  A right is never widened as a side effect (pairing grants nothing; an update keeps the list as
  it is). `revoke` closes the channel and keeps the entry so the device stays recognised and
  refused.

### Questions on every device

- A new `QuestionChannel` named `devices` sends every question to each connected device with
  `view`. On (re)connect a device receives every question that is still open. A question carries
  its **origin device**; the receiving `listen` keeps a mirror in its store, marked with that
  origin, so the window and `lotsman questions` show it like a local one, with the device name.
- Answering a mirrored question sends the answer to the origin device. The origin checks the
  right (`grant` for `permission`, `reply` for `reply`/`person`), then calls `answerQuestion` as it
  does for every other channel. **The first answer wins, as today**; the origin then broadcasts the
  resolution, each mirror flips to "answered on <device>".
- Only the same surfaces that may answer locally may answer remotely: the person's button, the
  notification action, `lotsman answer`. An agent's request is never answered by an agent on any
  device (ADR 0014, ADR 0023). A yes still mints its single-use token on the origin, never on the
  answering device.
- **Permission requests from interactive chats** in the window are published to the question store
  too, so they reach other devices. The window remains the first place they are asked.
- **Lock screen:** a notification for a question from another device shows "Lotsman has a question
  (session X)" until the screen is unlocked; the text appears only after.

### Sessions on another device

- A session belongs to the device it runs on. Other devices with `view` see it in the sidebar,
  marked with the device's name and icon; sessions of an offline device stay listed, greyed.
- "Run where?" in the new-session dialog (the card's *Device* row, ADR 0034 amendment) lists devices with their OS, architecture and agents;
  the working folder is a path on the target.
- `lotsman_session_start` gets an optional `device`; a new read-only tool `lotsman_devices_list`
  reports OS, architecture, agents, projects, online state and load. Starting on another device
  needs that device's `start` right for the asking device; without it the person is asked. The
  depth and child limits of ADR 0023 count across devices; permission requests of a remote
  session go to the person, never to the parent agent.
- This waits for the session host to leave the window (plan, phase 3): a session cannot be owned
  by a window that may be closed.

## Consequences

- `lotsman listen` becomes the one long-lived process per device; the window depends on it for
  anything that crosses a device.
- A device list is state worth backing up; losing it means pairing again, nothing worse.
- An agent gains no new way to approve itself: rights gate which device may *carry* a person's
  answer, never who answers.
- Internet use (WebRTC, TURN) comes through `@gjsify/peer` later and changes nothing here.

## Amendment: one profile per window and `listen` (2026-12-14)

A real two-device test showed that the development window (`build:app:dev`) wrote its questions to
`lotsman-devel/` while the systemd `listen` (a default bundle) read `lotsman/`: nothing crossed, for
questions, the answer inbox and the device list alike. The directory name comes from the build profile
(`build-profile.ts`), fixed at build time.

Rule: a window and the `listen` that serves it must resolve the same directory. The CLI takes
`--profile default|development` (or `LOTSMAN_PROFILE`; the flag wins) and uses that profile's directories
instead of the bundle's own. Rejected: a silent fallback or sharing one directory between profiles,
because the development profile exists so a dev build never touches real state; and a "no listen
running" banner alone, which reports the mismatch but does not fix it. An unknown profile is an error.
Running both pairs means two `listen` units, each with its own device identity and port.

## Amendment: a new pairing gets all rights (2026-12-14)

After the first real phone pairing the person decided: a newly paired device gets every right (`view`,
`reply`, `grant`, `start`) instead of none. The extra step (open the page, turn four switches on) confused
them, and it protected nothing the pairing had not already.

Reasoning: pairing needs physical access to both devices (a code or QR, valid five minutes, then
certificate pinning), and every paired device belongs to one person. A device that got this far is as
trusted as the one that paired it. Rights stay revocable per device (the switches, `lotsman devices deny`).
The default lives in `DeviceManager` (`packages/core`), so `lotsman devices pair` and Preferences → Devices
behave alike, on both sides of a pairing. The CLI says which rights were given; the scan-confirm dialog
says it before *Pair*. Pairings made earlier are not changed.

`start` means the device may start a session here without asking; it does not override `askBeforeStart`
(ADR 0032 and the profile): when that is on, the person is still asked, whichever device asks. As before,
rights gate which device may carry an answer, never who answers; an agent still cannot approve itself.
Rejected: keeping none as default with a hint; making only `view` and `reply` default (a second step the
person would hit anyway).
