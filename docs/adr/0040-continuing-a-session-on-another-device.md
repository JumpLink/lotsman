# 40. Continuing a session on another device

- Status: **Proposed** (the person's idea, 2026-12-19). Point 3 is decided (2026-12-20): the same agent on both sides. Points 6 and 8 are still *open*.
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
   2. the source checks the right (point 6) and that the session is idle (point 2), then sends the
      transfer;
   3. the target files the record, sets it running and starts the agent;
   4. only when the target confirms, the source ends its agent and marks its record
      `movedTo: {device, at}`;
   5. if anything fails before step 4, the session stays on the source, unchanged.

   The session id stays the same across the move.
6. **Rights.** *Open:* a new right `move` (to take sessions away from this device), on for a new
   pairing like the others (ADR 0030 amendment), or the existing `start` right. Proposed: a new right
   `move`, because taking a session away is not the same as starting one.
7. **Every device learns of it.**
   - Source and target both announce `s.moved {id, from, to}` to every connected device, and those
     devices move the row under the new device.
   - A device that was offline learns of it from `s.list` on reconnect: the source's record carries
     `movedTo`.
   - Where two devices list the same id, the one without `movedTo` is the live one, and the other
     row is hidden.
8. **What stays behind.** The source keeps its record read-only, marked "Continued on <device>",
   with a link to the live session. *Open:* keep it (proposed, so history does not vanish when the
   phone is lost), or delete it.
9. **Children and parents.**
   - A moved session's children stay on their device. The link to them crosses devices
     (`parentDevice`), and device rights gate reach, as for any remote child.
   - A session whose children are still running is refused until they finish.
10. **The source offline.** A move needs the source online at the moment of the move, because it
    holds the agent's state. Once moved, the source may be switched off. Taking over from a device
    that is already off would need the agent's state mirrored in advance, and is not part of this.

## Consequences

- Work follows the person between devices. After a move the phone runs the agent, with its own
  agents and keys.
- A move needs the target to run the same agent as the session (point 3).
- The device channel gets four frames: `s.take`, `s.transfer`, `s.confirm` and `s.moved`. A device
  without them refuses a move, and nothing else changes for it.
- This builds on #324 for devices that are not on the same network.
