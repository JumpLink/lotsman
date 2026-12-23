# 45. Every interrupted session goes on

- Status: **Proposed**
- Date: 2026-12-22
- Deciders: Pascal Garber
- Related: [ADR 0014](0014-agent-control-of-lotsman.md) (restart and interrupted turns, amended here),
  [ADR 0015](0015-parallel-conversations.md) (only one turn survived, amended here),
  [ADR 0013](0013-permission-mode-per-chat.md) (the mode per chat),
  [ADR 0023](0023-session-tools-in-every-session.md) (parents, children and notices),
  [ADR 0040](0040-continuing-a-session-on-another-device.md), [guardrails](../guardrails.md)

## Context

Many sessions run at once, most of them out of sight: children, and chats behind the open one. A restart
continued one of them. The rest stood still, and nothing said so. A parent whose turn had ended waited for
a notice from a child that no longer ran.

ADR 0014 also said that a person who quits mid-turn ended the turn. With one chat that was fair. With ten
sessions, quitting is how one updates or shuts down, not a decision about each of them.

## Decision

### What counts as unfinished

The window keeps `interrupted.json` in the state directory (`0600`, ids and times), in step with its chats
on the control poll. A session is in it while

- its turn runs,
- its agent has background work running, or
- messages of other sessions wait in its queue.

It also names the sub-sessions somebody waits for and the notices nobody has taken yet. A message with the
person's own words in it is not recorded: it goes back into the entry and is never sent by itself.

### What goes on when

| The last copy ended by | The next start |
| --- | --- |
| a restart (`lotsman_restart`, *Restart now*, an update from the window) | continues every session |
| a crash, a kill, a reboot | continues every session |
| quitting (Ctrl+Q, the menu, closing the window for good) | offers it: *5 sessions were interrupted*, *Continue All* |

A restart or a crash is not a decision to stop, so nothing asks. Quitting may be one, so one tap decides,
for all of them. A no is final and is not offered again.

This drops the card the default profile showed after a crash. It guarded against an agent going on
unasked with more than the person would allow, and the permission rule below does that better: it holds
for every session and in both profiles.

The window does not catch SIGTERM, so a reboot, a logout and an out-of-memory kill all count as a crash.
They may end the agents first. A session whose agent dies at work, even if only a background script ran, is
therefore not over for 30 seconds: it stays on record, its chat stays, and the session that started it is
not told that it finished.

An agent stopped because memory ran out ([ADR 0050](0050-reacting-when-memory-runs-low.md)) is the exception:
its session leaves the record at once and is not continued by itself, or it would fill the memory again. The
watchdog ends idle agents too. That takes nothing from the line: a session waiting in it has no agent yet, and
one whose agent was ended keeps its mode.

**Limits.** Older than a day: not continued. The day counts from the interruption, not from the last start.
A session that [moved to another device](0040-continuing-a-session-on-another-device.md) is left alone.
**At most once:** the record says `continued` before the prompt goes out, so a session that crashes the app
is not prompted again on every start. After a restart somebody asked for it does go on again, because
nothing suggests that the session was the cause. A reboot is no exception: a session can be what took the
machine down.

### What the agents are told

That Lotsman ended, that the turn did not finish, that commands and background scripts are gone, and to
check the state before repeating anything. A parent is told which of its sub-sessions go on, by name and
id, and not to start their work again. A child is told that its parent goes on too. Waiting messages and
notices come in the same prompt. The end of a child still reaches a parent that was at rest.

### One after the other

The session that was on screen is first. Two agents start at a time; the next one starts when one of them
has said something, or after 45 s. While the device is short of memory
([ADR 0050](0050-reacting-when-memory-runs-low.md), the rule `lotsman_session_start` has) the
line waits and looks again. A session that cannot go on says why in its chat, has a mark in the list until
it is opened, and its parent is told. The others are not held up. *Stop All* ends the line and stops what
it started.

### Permissions

Before this change, a stored session that was opened took the default mode of new chats. If that was Auto,
the open session was continued in Auto, unasked, even if it had been in Manual itself. Doing the same for
every hidden session would be the pre-authorized session guardrail 1 forbids.

- **Every session Lotsman continues starts in Manual**, whatever the default is. The mode is set and
  confirmed by whoever runs the session before the prompt goes out; if it is not, nothing is sent. The same
  holds for a parent at rest that a child's notice wakes.
- **Another agent's message is not the person's word.** One for a session that still waits is kept with its
  notices and goes along when its turn comes. One for a session that was not continued, or whose chat was
  closed since, wakes it in Manual. Only the person going on themselves, or a yes, ends this.
- **One question for all of them:** *5 sessions ran in Auto. Continue them in Auto?*, with their names. No
  answer, or *Stay in Manual*, leaves them in Manual. A yes covers the named sessions, in memory, for as
  long as their chats live. The next restart asks again.
- `interrupted.json` holds `ranAuto`. That is an observation, not a grant: the only thing it can do is make
  the window ask. Someone who edits the file gains a question.
- The question is made of plain buttons. It is not a window action, because those are on the session bus,
  where an agent could activate them. No button is suggested and none takes the focus.
- A yes does not answer a card that is already open, as switching the mode never has.
- **The development profile** restarts without asking. That covers the restart and nothing else: the
  question about Auto is the same there.

### `lotsman listen`

`listen` writes down the turns it runs (`hosted-turns.json`). When it was restarted, **a window that starts as
well goes on with them**, not `listen`: only the window can ask about Auto, show the progress and stop them,
and hand the agents their tools with a token it knows. The chats still run in `listen`.

- `listen` keeps the turns for 30 s and starts none. A window asks for them over the local link (`turns`),
  writes them on its own record and says so (`turns.taken`). If it goes away before that, `listen` has them
  back. A turn is with one of the two, never with both. A paired device cannot ask for them.
- **Without a window `listen` goes on alone**, in the same line and with the same words. Each session is in
  Manual, whatever `settings.json` says, and a card is published as a question. Its agent has the person's
  MCP servers and Lotsman's own; one that needs the keyring or a sign-in is left out. A window opened later
  does not ask about Auto for these: the person switches a chat themselves.
- The default profile still does not go on alone. The turns wait there for a window, up to a day.
- A window that hosts its chats itself takes the turns out of that file, under its lock.
- If only the window restarts, the turns were never cut off, and nothing is continued.

### The first restart

A copy older than this one writes no such record. Name its sessions once from outside, right before it is
quit or restarted:

```bash
node scripts/continue-after-restart.mjs --name lotsman <session-id> [<session-id> …]
```

`--name lotsman-devel` is the development build's data, `--ran-auto` says that they ran in Auto, `--dry-run`
only checks. It refuses an id that is not a session here or that moved away, and then writes nothing. The
sessions themselves are only read. The next start treats the record as a restart.

## Consequences

- `turn-running.json` is gone. One that an older copy left is read once.
- After a start with many sessions there may be many permission cards, because all begin in Manual. The
  question about Auto is above them.
- An agent that sends a message (`lotsman_session_send`) to a stored session the restart did not cut off
  still opens it in the default mode, as before. That is not a continuation and is not changed here.
- Commands an agent had running are gone. Only the agent can tell whether to run them again.
- The check with the real window: `scripts/probes/continue-sessions.mjs`
  ([dev-fixtures](../dev-fixtures.md)).
