# 58. Interrupted turns on a server ask the person's devices

- Status: **Accepted**
- Date: 2026-12-24
- Deciders: Pascal Garber
- Related: [ADR 0045](0045-interrupted-sessions-go-on.md) (interrupted sessions go on, *`lotsman listen`*),
  [ADR 0014](0014-agent-control-of-lotsman.md) (the default profile asks before a turn goes on),
  [ADR 0030](0030-devices.md) (questions on every device), [the server guide](../server.md)

## Context

When `lotsman listen` is restarted, the turns it cut off wait for a window, up to a day. In the default profile `listen`
does not go on alone, because the person has to be asked and `listen` had nobody to ask (ADR 0045).

A server never has a window. Measured with two containers: after a restart in a running turn the log says `1 cut off;
they wait for a window`, the session shows as resting on the PC, and nothing happens. A message from the PC continues
it. An update or a reboot of the server therefore stops the work without telling anyone.

## Decision

1. When the turns have waited 30 s for a window and at least one paired device has `view` and `grant`, `listen` asks
   **one question** for all of them: *"3 sessions on <server> were cut off by a restart. Go on with them, in Manual?"*,
   with their titles. It goes the way of every question: devices, `lotsman questions`, `lotsman answer`. While no
   device can answer, it looks again every second.
2. A yes continues exactly the sessions it named, as ADR 0045 does alone in the development profile: each in Manual, its
   cards published as questions. With *Always* (`autoAfterRestart`, the person's choice on that machine) those that
   ran in Auto go on in Auto, and the question says so.
3. A no leaves them for good, for a window and the next restart too; a message continues each one as before.
4. It needs `grant`, as a yes to a permission does. No answer is a no: the question expires after 12 hours, and until
   the turns are a day old a window may still take them. Another restart asks again. Nothing of the answer is stored,
   and no right is widened.
5. A window that connects meanwhile takes the turns as today, and the question closes. It also closes when the person
   went on with all of them. **A session somebody went on with is not gone on with a second time**, whoever asks.
6. A session Lotsman kept dying with, or one cut off more than a day ago, is not named
   ([ADR 0045](0045-interrupted-sessions-go-on.md), amended 2026-12-25).

## Rejected

- **Going on alone when there is no display.** It would drop the question the default profile exists for, on the one
  machine nobody watches.
- **A setting for it.** One more thing to know before the first restart; the question explains itself.

## Consequences

- It holds for a PC in the default profile as well: with no window open, its paired phone is asked.
- `listen` closes the questions an earlier one left open when it starts to host. They stayed for up to 12 hours after a
  crash, and three of them kept a new one from being asked.
- The question store gets a question that belongs to no session, so it has no card to go to (ADR 0034) and keeps its
  answer buttons.
