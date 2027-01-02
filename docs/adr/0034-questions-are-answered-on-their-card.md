# 34. A question is answered on its card; sessions of other devices are read in the sidebar

- Status: **Accepted**
- Date: 2026-12-14
- Deciders: Pascal Garber
- Related: [ADR 0030](0030-devices.md) (devices, rights), [ADR 0032](0032-asking-the-person.md)
  (`lotsman_ask_person`), [ADR 0023](0023-session-tools-in-every-session.md), [plan](../plans/devices.md)
  Phase 4

## Context

The first real phone test answered a remote question in the strip above the session list. It worked
and the person disliked it: the strip is a second place to answer, out of the conversation the question
belongs to, and it does not look like the card the same question gets on the device that asked it. The
person asked for the sessions of the other devices in the sidebar, and for a tap on a question (strip
row, notification) to lead into that session's transcript, where the question stands as the same card
as a local one.

The person added: the jump is **not** a remote feature. A notification for a local question on a single
device must lead to its card the same way. One path, one card widget, for every question.

## Decision

### One navigation target for every question

1. **`QuestionTarget` = device + session + question id on that device** (`@lotsman/core`,
   `questions/question-target.ts`, no `gi://`). A window chat's question (`W…`, a permission request or
   `lotsman_ask_person`) has `device: null` and its own id; a mirror names its origin device, the session
   id the origin sent and the origin's `W…` id. The card is found by the same key wherever it is drawn.
   A question with no card (a task question of `listen`) has no target.
2. **`routeTarget`** decides where a target leads, given what the window can show: a local session, a
   remote session, or nothing (the window is only presented). The window opens what it says and then
   asks the chat to reveal the card (`LotsmanChat.revealQuestion`): scroll to it, focus the card itself,
   never a button (a stray Enter still answers nothing, as on every card).
3. **The question list and the notifications point, they do not answer.** The strip above the session
   list lists the window's own open questions (`RemoteQuestionTracker({ here })`) and the mirrors, each
   with *Show*; a notification's default action is `app.open-question` with the encoded target and has no
   buttons. A row whose card is on screen is not repeated; a local question is not notified while the
   window is active. Only a question without a card keeps its answer buttons and dialog, because it has
   no transcript to go to. The lock screen rule of ADR 0030 is unchanged.

### Sessions of other devices (plan Phase 4, read only)

4. **Protocol**, on the existing device channel (`DEVICES_APP_ID`), both directions, every call checked
   against the asking device's rights when it arrives (the list is read then, not at connect):
   - `s.list` → `{ sessions: WireSession[] }`. A session: id, agent, the working folder's last segment
     (never the full path), label (`labelOf`), `updatedAt`, `parent`, and `activity`
     (`waiting` when a question of that session is open, `running` when the node's host reports a turn,
     else none). Needs `view`.
     Since 2026-12-24 a viewer may say which list it has, `{ have }`: the answer then carries a `tag`, and
     is `{ same: tag }` alone when nothing changed (`listAnswer`, `KnownLists`). An older origin ignores
     `have` and sends the list, an older viewer sends none and gets no tag.
   - `s.read {id, after?}` → `{ id, total, from, entries }`: without `after` a snapshot of the newest
     150 entries (the transcript window's size); with `after` the entries from that index on, so a viewer
     follows with a poll of a few bytes. A shorter `total` than the viewer's means the session started
     over and the viewer takes a new snapshot. Entries are the record's own lines (kind, text, time, tool
     kind/title/status); **no tool input, no images**. Needs `view`.
   - `s.page {id, page, at}` (since 2026-12-30): one piece of a page of a line, when the person there asks for it. Needs `view`
     ([ADR 0066](0066-a-page-in-a-process-of-its-own.md#7-on-a-paired-device)).
   - `q.open` (ADR 0030) now carries the session id and, for a window question, the card: the permission
     view (tool, kind, locations, input, the agent's options) or the ask (question, choices, context).
     The viewer draws it with the same `buildPermissionCard` / `buildAskCard` as the origin's window.
     On a mirror the `*_always` options are dropped before drawing: a remote yes is `allow_once` on the
     origin (ADR 0030), and the card must not offer more.
5. **Answering on a remote card** goes the way every remote answer goes: `answerQuestion` on the
   mirror, `forward` to the origin, the origin checks `reply`/`grant` and its window settles its own card.
   The first answer wins; the other card says "Answered on <device>".
6. **Privacy.** Session text crosses only the pinned, mutually authenticated device channel. The viewer
   keeps lists and transcripts **in memory only** (`RemoteSessions`, dropped when a device disconnects or
   loses `view`, and when the window closes). Nothing is written to the state directory, so no ADR-level
   exception is needed. The mirror's card fields sit in the `0600` question store like its text does today.
7. **Where it runs.** The origin serves from its own records (`sessions.json`) and question store, so a
   `listen` node and a window node both serve. Viewing needs the node in the window (plan 2.8: the window
   runs it unless a `listen` of the profile holds `node.lock`); with `listen` holding it the sidebar says
   that remote sessions are not shown. Phase 3 moves the session host out of the window, and the node with
   it; the viewer then asks the host. Sending a prompt to a remote session (`s.prompt`, needs `start` or a
   new right) is Phase 3 and fits the same call shape; nothing here assumes the transcript is read only
   except the missing composer.
8. **The sidebar** (*superseded 2026-12-15, see the amendment below*) lists remote sessions in a group
   per device below the local ones, headed by the device's name, offline groups greyed with their last list until the window closes. Rows carry the
   same activity mark (*waits for you*) as local rows. Tapping a row opens a read-only transcript page;
   a tap on a remote question uses the same route.
   **An offline device keeps its last list, greyed, until the window closes; it is not dropped after a
   grace period.** A list that vanishes when a phone sleeps for a minute hides the card the person was
   about to answer; greyed, the person sees it is stale. Dropped only on revoke, lost `view` or window
   close (memory only either way).
9. **When `listen` holds the node** the window runs none and reads through `listen`'s: `devices.peers`,
   `devices.list`, `devices.read`, `devices.page` (ADR 0066), `devices.answer` and `devices.take-over` (ADR 0040) on the session host's local link (`host.json`
   token, `device-desk.ts`). No second node, no second protocol: `listen` relays `s.list`/`s.read` and a
   mirror's answer; the origin still checks `view`/`grant`/`reply` per call.

## Consequences

- The strip is no longer an answering surface for questions with a card; the answer dialog survives
  only for task questions of another device.
- `q.open` grows; an older origin sends no card and no session, and its mirrors stay answerable in the
  strip as before (no target).
- A remote transcript is as fresh as its last poll (2 s while open; since plan 4.8 an online page hears the
  origin live and polls only until it is filled); a very long session shows its newest 150 entries, older
  ones on request.
- The lists are asked for every 2 s while the session list or a remote page is on screen, and every 10 s
  while a conversation covers the list on a narrow window. While the window is out of sight (covered,
  minimized, or **behind the lock screen**, which the desktop does not call suspended) none is asked for,
  only who is connected is looked up every 30 s; all are asked at once when it is back (`remote-pace.ts`,
  2026-12-24). A device that is not connected is not asked. No question waits for this: `q.open` comes by
  itself, and the look into the question store that raises its notification goes on every second.
- Every right is still a right to *carry* a person's answer or to *see*; none lets an agent decide.

## Amendment: one list for every device (2026-12-15)

The person tested #296/#304 on real devices: a group per device at the bottom of the sidebar makes a
remote session a second-class one, and a new session could pick its device only through the "+" of
that group. Goals 2–3 of the plan ask for sessions of every device to be used alike. §8 is replaced:

8. **One list.** Remote sessions stand in the same session list as local ones, with the same row
   widget, sorted together by activity (`updatedAt`), under the same date headers, nested in the same
   tree (a child under its parent, also when the two run on different devices) and collapsed the same
   way. A remote row differs only by a **device chip** (computer icon and the device's name) on its
   second line; a row of an offline device is greyed with its last list, as before. A filter *Only
   this device* in the sidebar's menu hides the remote rows (memory only, off by default). The list
   keys a remote row `remote:<device>:<id>`, so a local id never meets a remote one. What a row
   derives from its session (the avatar, #323) is derived from the session's own `<id>`, never from
   that key: the key differs per device, the id is the one `s.list` already carries, so one session
   looks the same on every device and the wire gains no field (2026-12-18).
10. **Choosing the device is part of every new session.** The new-chat card (the regular *New
    session*) has a *Device* row: *This device* first and default, then every online paired device
    with `view` (its OS, its form and its agents from its host's `info`); a device without `start` stays offered, and
    starting there asks its person (plan 4.7). On another device the card's agent list and folder are
    that device's (the folder is a path there, its home suggested). The same row is on a new
    sub-session a person starts from a row's menu, so a child may run on another device than its
    parent.
11. **A parent across devices.** `start {agent, cwd, parent?}` takes the parent as `{device, id}`;
    the origin stores it as `parent` and `parentDevice` (display only, like `parent`; guardrail 1),
    and `s.list` sends both. A viewer nests a row under `parentDevice`'s session, or under its own
    local one when `parentDevice` is this device.

Rejected: keeping the per-device groups and adding the chip (the groups were the complaint); a
separate *Remote* tab (the same split, one level up); hiding offline devices' rows (§8's reason
stands).
