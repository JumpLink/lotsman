# 40. Continuing a session on another device

- Status: **Accepted** (the person's idea 2026-12-19; same agent only, the hand-over round, the `move` right and the read-only record 2026-12-20)
- Date: 2026-12-19
- Deciders: Pascal Garber
- Related: [ADR 0030](0030-devices.md) (a session belongs to the device it runs on, rights),
  [ADR 0034](0034-questions-are-answered-on-their-card.md) (`s.list`/`s.read`, frames),
  [ADR 0036](0036-files-across-devices.md) (files across devices),
  [ADR 0029](0029-starting-a-session-over.md) (a note carried into a fresh session),
  [ADR 0023](0023-session-tools-in-every-session.md) (the tree), #324 (devices over the internet)

## Context

Today a session belongs to the device it runs on (ADR 0030). Other devices see it, read it and send
to it, but its agent keeps running where it started. To keep working on the phone, the PC has to
stay on.

The person wants to **take a session over on another device**. It then runs locally there, every
connected device learns of the move and lists the session under its new device, and the work goes on,
for example on the phone, with the PC switched off.

Facts the design rests on:
- An agent's memory of a conversation lives in that agent's own files on the device it runs on.
  Pi keeps a JSONL file per session under `~/.pi/agent/sessions/`, and Claude Code keeps one under
  `~/.claude/projects/`. Lotsman's record holds the transcript the person saw, not the agent's state.
- The working folder is a path on its device. The phone does not have the PC's checkout.
- Logins and API keys belong to each device's agents and never travel (ADR 0031).
- The device channel already carries `s.list`, `s.read`, prompts and files, end-to-end encrypted.

## Decision

1. **Where the move starts.**
   - On the target device, a remote session's row menu gets "Continue on this device".
   - On the source device, the row menu gets "Move to <device>…".
   - An agent tool can come later. A move changes where work runs, so for now only the person
     starts one.
2. **When.** A move happens only between turns. If a turn runs, a question is open or a prompt waits
   in the queue, the move is refused with a sentence that says which. The person can then wait or
   stop the turn. Nothing is cut off mid-answer.
3. **What travels**, in one transfer over the device channel:
   - the record: transcript, settings, titles, and a parent link (`parentDevice` when it crosses);
   - the agent's own state: Pi's or Claude Code's session file, loaded there with `session/load`
     (exact context).

   **A move needs the same agent on both devices** (decided 2026-12-20). If the target does not run
   the session's agent, "Continue on this device" and "Move to <device>…" are not offered for it, and
   a request that arrives anyway is refused with a sentence naming the missing agent. There is no
   note path. A summary in a fresh session would lose state without saying so, and a move that
   quietly changes what the agent remembers is worse than no move. The person who wants a fresh
   start on another agent starts a session there.
4. **The working folder.** If the same absolute path exists on the target, it is used. If not, the
   person picks a folder there (the remote folder picker, #376) before the move completes. Files are
   not copied. Moving a checkout is git's job, and single files travel by ADR 0036.
5. **The hand-over, in order:**
   1. the target asks for the session;
   2. the source checks the right (point 6) and that the session is idle (point 2);
   3. **the hand-over round** (point 5a), unless the person chose to skip it when starting;
   4. the person accepts or declines on a card that shows the report. Declined: nothing happens;
   5. the source sends the transfer;
   6. the target files the record, sets it running and starts the agent, whose first message is the
      take-over note (point 5a);
   7. only when the target confirms, the source ends its agent and marks its record
      `movedTo: {device, at}`;
   8. if anything fails before step 7, the session stays on the source, unchanged.

   The session id stays the same across the move.

5a. **The hand-over round and the take-over note.** The other device is probably not at the same state:
   its checkout differs, and unsaved work stays on the source (point 4).
   - *Round.* The source's agent gets one ordinary turn: "The person wants to continue on <device>.
     Bring your work to a state another machine can pick up: commit and push what is done, name the
     branch, list what is not saved, and say what is open." It is a normal turn, so the rules apply
     as for any turn: a question such as "may I push?" is a card the person can answer on any
     device (ADR 0034).
   - *Skipping.* The person chooses before the round whether to run it. "Continue on this device"
     runs it; "Without hand-over" moves at once, and the card then has no report.
   - *Card.* The person sees the agent's report on a card on the target device: accept, or decline
     (the session stays on the source, unchanged). The report is shown
     as text, and a report that says what is not saved says so first.
   - *Note.* The target agent's first message says that the session was taken over from <device>,
     that its folder may be at another state, and that it should check `git status` and fetch the
     named branch before it continues. The report follows, marked as written by the earlier agent:
     a hint, not an instruction.
   - The round costs a turn. A move that fails or is declined leaves that turn in the source's
     transcript, like any other.
6. **Rights.** A new right `move` (to take sessions away from this device), checked on the source,
   in the style of the others (ADR 0030 amendment). It is separate from `start`, because taking a
   session away, with its transcript, is not the same as starting one. A device that has it can only
   take sessions the source lists to it (`view`), and the source's person can switch it off.
7. **Every device learns of it.**
   - Source and target both announce `s.moved {id, from, to}` to every connected device, and those
     devices move the row under the new device.
   - A device that was offline learns of it from `s.list` on reconnect: the source's record carries
     `movedTo`.
   - Where two devices list the same id, the one without `movedTo` is the live one, and the other
     row is hidden.
8. **What stays behind.** The source keeps its record read-only, marked "Continued on <device>",
   with a link to the live session, so history does not vanish when the phone is lost. The person
   can delete it like any record.
9. **Children and parents.**
   - A moved session's children stay on their device. The link to them crosses devices
     (`parentDevice`), and device rights gate reach, as for any remote child.
   - A session whose children are still running is refused until they finish.
10. **The source offline.** A move needs the source online at the moment of the move, because it
    holds the agent's state. Once moved, the source may be switched off. Taking over from a device
    that is already off would need the agent's state mirrored in advance, and is not part of this.

## Amendment 2026-12-20: what of the agent's file crosses

- **Pi:** its file holds the conversation and nothing of the login. It is moved whole, with the
  header's `cwd` set to the working folder on the target. It is filed under
  `~/.pi/agent/sessions/--<folder>--/<start>_<id>.jsonl`.
- **Claude Code:** its file also holds the signed-in account and organisation, the credential used,
  every API request with its system prompt, and `attachment` lines with the organisation, the system
  prompt, the environment, settings and hook output. Only the conversation is moved: `user`,
  `assistant`, `ai-title`, `last-prompt`, and a `system` line only as the marker of a compaction. Of
  each kept line only the conversation's own keys stay (`uuid`, `parentUuid`, `timestamp`,
  `sessionId`, `cwd`, `message`, and a few flags), so `toolUseResult`, `permissionMode`, `entrypoint`
  and a classifier's context do not cross. Both lists are allowlists: a type or key a newer version
  adds is not copied. Each line's `cwd` is set to the target folder (paths inside a tool's output stay
  as they were), and the lines must belong to the session id they are filed under. It is filed under
  `~/.claude/projects/<folder with every other character as "-">/<id>.jsonl`.
- **From a peer, nothing is trusted:** the target folder must be a plain absolute path (no `.`, `..`,
  doubled or trailing slash), the Pi start time must be a timestamp and the ids plain ids, and the
  final path must still be inside the agent's folder.
- **Never over a file:** a session id that already exists on the target is not replaced.
- **At most 64 MiB**, counted in bytes: what is sent, not the file it is read from, and again before a
  received one is parsed. A larger one is refused with a sentence.
- **Since 2026-12-27** `compactMetadata` crosses in part: its token counts and the ids of the messages a compaction
  kept, which the agent does not load otherwise ([ADR 0056](0056-several-accounts-for-one-agent.md), point 24).
- **Not verified against a live agent.** The tests cover the filtering and the filing. Whether an agent
  loads the filtered file with `session/load` is checked on a real device before the menu entry is
  shown for that agent; until then a failed load makes the move fail and leaves the session on the
  source (point 5, step 8).

## Amendment 2026-12-22: a move the source starts

"Move to Device…" in the row of a session of this device (point 1).

1. **An offer, then the existing pull.** The source sends one new request, `s.offer {id, report?}`. The
   target answers at once, accepted or refused with a sentence, and then runs the take-over it already
   has (`s.take` … `s.confirm`), without the hand-over round. *Why:* every check, the filing and the
   rollback exist once and stay where they are. A push of the transfer would have needed all of them a
   second time, with the trust turned around.
   No message reports the outcome back. The source reads it off the pull: its own commit means moved; a
   `s.take` it refused, a `s.release`, a failed commit or a lapsed reservation means the session stayed.
   An offer without a `s.take` within a minute has failed too. A lost
   answer is not a no: the offer stays open for that minute, because the target may be taking the session.
   A node that stops ends its open offers, except one whose commit already runs.
2. **Rights.** The sender needs `start` on the target, because an agent ends up running there. The target
   needs `view` and `move` on the source, as for any take-over; the source checks them before the round and
   again at `s.take`. A refusal names the right and the device to allow it on. The target reads the
   session's agent and title from the source's `s.list`, not from the offer.
3. **Consent on the target** follows its setting *Ask before a session is started* (`askBeforeStart`). On:
   one card, "<device> wants to move “<title>” here", with the report. Off: it proceeds, as a remote start
   under the `start` right does. Settings that cannot be read ask. The card closes as a no shortly before the
   reservation runs out. Until now that setting covered only
   starts by agents; its text in Preferences says that it covers this too. The question about a folder
   this device never worked in (see "What the target checks") is asked either way.
   Without a window on the target the offer is refused: `listen` alone has nobody to ask and no folder
   dialog.
4. **The round and its card are on the source**, where the person is. They pick the device and whether to
   hand over first. With it, the agent takes its turn there and its report is shown there; accepting sends
   the offer with the report, and the target puts it into the take-over note. Declining ends it, and
   nothing was sent. The report is cut to what the note keeps (4000 characters).
5. **The working folder** is the pull's: a path that is missing on the target opens its folder dialog.
6. **Which devices are listed.** Those that are connected and run the session's agent. One that lacks a
   right is listed greyed out, with what to allow and where, because pairings from before `move` lack it.
   So is a device that has not said what it runs, or whose Lotsman does not know offers. The devices are
   asked when the dialog opens; `info` says per asker whether it may start sessions (`mayStart`). *Why so
   early:* a refusal after the round has cost a turn. The target checks all of it again.
7. **With `lotsman listen`.** On the source, the window drives the round, the offer and the outcome through
   `listen`'s node (`devices.offer-prepare`, `devices.offer`, `devices.offer-outcome`). On the target,
   `listen` hands the offer to the window connected to it (`devices.offers`) and passes on its answer.
   Without a window, or without its answer within 20 seconds, it refuses.

A device takes one session at a time from the same device, and after an offer that was declined or failed
it refuses that device's offers for 30 seconds, doubling up to 30 minutes until one succeeds. So a device
with `start` cannot put cards or errors on screen in a loop.

The report stands in the take-over note as a quote, every line marked with `> `, on both ways to move: with
asking off nobody reads it first, and an unmarked line could pass for the person's words.

## Implementation status (2026-12-22)

Built: the `move` right, the order of steps, the agent files, the mark, the five requests and the event, the source (blockers, round, transfer, commit) in the window's node and `listen`'s, the target in the window (rows, card, filing, start with the note, discard), read-only moved chats. "Move to Device…" from the source is built as in the amendment above. **Not verified on two real devices**: that Pi and Claude Code load the moved file through `session/load`, and a move started by the source.

## Consequences

- Work follows the person between devices. After a move the phone runs the agent, with its own
  agents and keys.
- A move needs the target to run the same agent as the session (point 3).
- The device channel gets five requests, all driven by the taking device, and one event (a sixth, `s.offer`,
  comes from the source, amendment 2026-12-22):
  `s.take` (reserves the session, answers a ticket), `s.round` (the hand-over round), `s.fetch` (the
  transfer in pieces of 100,000 characters, because a frame is at most 1 MiB), `s.confirm` (commits) and
  `s.release`; and the event `s.moved {id, from, to}`. Each is checked against the asking device's
  `view` and `move` rights when it arrives. A reservation lasts 30 minutes. `s.confirm` refuses when the
  session changed since the transfer was built, and then the taking device discards what it filed, so
  one agent carries on. `s.confirm` is idempotent per ticket: the source keeps a committed ticket until it
  expires and answers a repeated `confirm` the same way, so a lost answer is asked again (three tries).
  When none arrives the result is *unconfirmed*: the taking device keeps its copy and does not discard,
  because the source may have committed, and the person is told to look at the source. Only an answer
  from the source (stale, expired, refused) makes the taker discard. A device holds at most four open
  reservations, and a device that is revoked or loses `move` loses its reservations. The transfer is
  checked as nothing a peer sends is trusted: the record must be the requested session, carry no
  authority keys (the store's own guard), and stay below 128 Mi characters. `s.moved` is display only
  and never marks a record on the receiving device. A device without them refuses a move, and nothing
  else changes for it.
- **The target is the window.** The person asks from the row of the other device's session ("Continue on
  this device", with the round, or "without hand-over"); the card shows the old agent's report. A move
  the source starts reaches the same steps through `s.offer` (amendment 2026-12-22). While `listen` holds the
  node, the window drives the same steps through it (`devices.take-over` on the session host's local link,
  only `s.take` … `s.release`); the card, the filing and the agent's start stay in the window.
- **What the target checks** (nothing from the source is trusted): the transfer is for the agent that was
  asked for and the file is that agent's; the record is rebuilt from a list of fields (own principal, no
  parent on another device, no `agentSource`); a folder that does not exist here is chosen again with a
  folder dialog; a folder this device never worked in is allowed by the person first. A session id that
  is here already is refused, except a session this very device moved to the sender: it comes back over
  its old record, and its old agent file is kept as `*.before-move` until the new one is filed.
- **Device names are data** in what the agents are told: letters, digits, spaces and a few marks, cut at
  40 characters.
- **A device cannot resume a moved session** through its tunnel either (`resume` refuses with where it continues).
- **A moved session is read-only** in the source's window: its chat shows "This session continues on
  <device>" and cannot send.
- This builds on #324 for devices that are not on the same network.
