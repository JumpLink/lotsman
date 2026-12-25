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

The window keeps `interrupted.json` in the state directory (`0600`: ids, times and the one line of an open question), in step with its chats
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

### A question nobody answered

A session may be waiting for the person when Lotsman ends: a permission, a question of
`lotsman_ask_person`, a confirmation. The agent that asked is gone, and its question with it. That is right
and stays so: **the old question is never shown again as if it could be answered, never answered and never
taken for a yes** (guardrail 2). What was missing is that anybody says so.

- **It is on record.** `asked` holds the question in one line of at most 200 characters, beside the session,
  in `interrupted.json` and in `hosted-turns.json`, for as long as the question is open. Like `ranAuto` it is
  an observation. It is text of a session, in a `0600` file in the state directory, and in no log.
- **A session that goes on is told.** The continuation names the question, says that it was not answered,
  that this is not a yes, and that it may ask again.
- **A session that does not go on leaves a card**, above the list and, on a narrow window, above the chat:
  which session, what it had asked and why it stands still, with *Open* and *Dismiss*. That covers a start
  that failed, one too old, one cut off twice, and one the person stopped or declined. The card stays, over
  further restarts too, until the session is opened, the card is dismissed or the session works again. Only
  one shows at a time, with the number of the others.
- **Its parent is told** that a question was open and must not be taken for a yes. Not which question: no
  text of a sub-session goes into a notice.

### A folder that is gone

A session's folder may be gone by the next start, most often a git worktree that was removed. The agent then
refused the session in its own words after it had been started, and the parent read `failed: start`.

Lotsman now looks before it starts an agent for a session, whether for a continuation, a message of the
person or one of another agent. If the folder is not there, no agent starts, and the chat, the card and the
parent all say which folder it is and what helps. It is a failure of its own kind (`folder`). *Send* stays
usable, because the next message looks again. An attempt that never began does not count as one, so
nothing is marked `continued`. `listen` on its own leaves such a turn for a window. Only a plain "not there"
counts: a disk that does not answer is not a deleted folder, and in a Flatpak nothing is claimed outside the
home folder.

*Amended 2026-12-23: a chat must be able to go on.* This section first left two shortcuts out on purpose: to
create the folder again, because an empty folder is not the worktree, and to load the session from another
folder, because nobody had tried that with a real agent. The result was a chat that had no way on inside
Lotsman: two messages stayed unanswered, and many stored chats had a folder that was gone. Both
reasons still hold, so the first shortcut now says so to the person **and** to the agent, and the second one
is offered only where it was measured.

`scripts/probes/acp-load-other-folder.mjs` asks the real agents in a throwaway home. What counts is what
reaches the model after the load, because an agent may start empty without a word:

| Agent | The folder made again, empty | `session/load` in another folder |
| --- | --- | --- |
| Claude (claude-agent-acp 0.119.2) | whole history | whole history, also in a new process afterwards; the model is told the new folder |
| opencode 2.6.1 | whole history | refused: the session "does not belong to cwd" |
| Pi (pi-acp 0.0.36) | whole history | refused: "Stored session working directory does not exist" |

`session/resume` behaves the same where an agent has it.

- **"Create the Folder and Go On" is the first button, for every agent.** It works everywhere, needs no
  second decision and keeps the paths the conversation is full of. "Choose Another Folder…" stands under it
  for Claude only (`loadsElsewhere`). The card is over the entry as soon as such a chat is opened, before
  anybody writes; the card about an unanswered question has the first button too.
- **Only the person's tap makes the folder.** Opening the chat, a message, a continuation, a restart and
  `listen` never do. No tool and no window action can press the button. A paired device that may drive
  sessions can, for the session's own folder only; an agent on another device cannot.
- **The tap goes on.** What the person wrote and got no answer to goes out with it. Without such a message a
  turn that was cut off is continued, in Manual like everything that could not go on; one that waited for an
  answer is told that it got none, and that this is not a yes. With neither, nothing is sent.
- **The agent is told with the next message, whoever writes it** (`folderNote`): that the folder was gone and
  is empty or another one now, that uncommitted files are gone with it, and to look (`git worktree list`,
  branches, log) before it writes anything. `folderNews` on the session record holds that until it was said,
  so a restart in between does not lose it. It is an observation, not a permission. A slash command goes
  without it, and the message after it brings it.
- **Another folder is stored only once the agent has loaded the session there.** Another version of the agent
  may refuse; then the record is as it was.
- **Lotsman runs no git and creates no worktree again.** The `.git` file that would say that it was one went
  with the folder, so the note says "if it was a git worktree". The exception is a worktree Lotsman made and put away
  itself: the next message brings it back ([ADR 0060](0060-a-working-folder-of-its-own.md)).
- **A parent agent has no button.** Its notice says what it can do itself: create the folder, as a worktree if
  it was one, and send a message that says what is in it.

Known limits: a folder on a drive that is not connected looks like a deleted one, if the place it is mounted
at is gone too. If the folder is made again outside Lotsman, nobody tells the agent.

### One after the other

The session that was on screen is first. Two agents start at a time; the next one starts when one of them
has said something, or after 45 s. While the device is short of memory
([ADR 0050](0050-reacting-when-memory-runs-low.md), the rule `lotsman_session_start` has) the
line waits and looks again. A session that cannot go on says why in its chat, has a mark in the list until
it is opened, and its parent is told. A session whose folder is gone is sorted out before the first one starts,
so no parent is told that it goes on. The others are not held up. *Stop All* ends the line and stops what
it started. *Amended 2026-12-23:* it asks first and says how many sessions stop, with Cancel as the default. The
card comes up by itself seconds after a start, and one tap on it had ended seven working turns by mistake.

### Permissions

Before this change, a stored session that was opened took the default mode of new chats. If that was Auto,
the open session was continued in Auto, unasked, even if it had been in Manual itself. Doing the same for
every hidden session would be the pre-authorized session guardrail 1 forbids.

- **Every session Lotsman continues starts in Manual**, whatever the default is, unless it ran in Auto and the
  person chose *Always* (below). The mode is set and
  confirmed by whoever runs the session before the prompt goes out; if it is not, nothing is sent. The same
  holds for a parent at rest that a child's notice wakes.
- **Another agent's message is not the person's word.** One for a session that still waits is kept with its
  notices and goes along when its turn comes. One for a session that was not continued, or whose chat was
  closed since, wakes it in Manual. Only the person going on themselves, or a yes, ends this.
- **One question for all of them:** *5 sessions ran in Auto. Continue them in Auto?*, with their names. No
  answer, or *Stay in Manual*, leaves them in Manual. A yes covers the named sessions, in memory, for as
  long as their chats live. The next restart asks again, unless the answer was *Always*.
- **Amended 2026-12-23: the question can be answered once and for all.** Someone who restarts often gave the
  same yes every time. *Always* on the card says yes now and sets `autoAfterRestart` in `settings.json`; the
  same switch is in Preferences, under *Sessions*. It is off by default.
  - It covers exactly the sessions with `ranAuto`, and a parent at rest that ran in Auto (`autoHolders`) when a
    sub-session's notice wakes it. One that was in Manual stays in Manual, whatever the default of new chats
    is. Choosing Manual in a chat ends it for that session, and one that could not go on is woken in Manual. The card about the progress names those that go on in Auto, beside *Stop All*.
  - What it does not change: a supervised session never goes to Auto; one cut off twice or too old is not
    continued; after a quit the tap is still needed, and the card says that it includes Auto; a message from
    another agent puts no session into Auto that was not in it; an open card or an old question is not answered;
    what Auto never answers is asked.
  - Only the person makes this choice, on the card or in Preferences. No tool, no window action on the session
    bus and no paired device can.
- `interrupted.json` holds `ranAuto`. With the choice off that is an observation: the only thing it can do is
  make the window ask, and someone who edits the file gains a question. **With the choice on it is more than
  that.** Whoever can write this file or `hosted-turns.json` as the person's user could put a session into Auto
  at the next start. The files are `0600`, and whoever can write them could write `settings.json` as well. No
  session record holds any of it.
- The question is made of plain buttons. It is not a window action, because those are on the session bus,
  where an agent could activate them. No button is suggested and none takes the focus.
- A yes does not answer a card that is already open, as switching the mode never has.
- **The development profile** restarts without asking. That covers the restart and nothing else: the
  question about Auto is the same there.

### `lotsman listen`

`listen` writes down the turns it runs, and the sessions at rest whose agent has background work running
(`hosted-turns.json`). *Amended 2026-12-23:* it kept only the turns. The window's record left the others to
`listen`, so a session that had ended its turn to wait for a script stood still after `listen` was restarted:
the script was gone and nothing woke it. When it was restarted, **a window that starts as
well goes on with them**, not `listen`: only the window can ask about Auto, show the progress and stop them,
and hand the agents their tools with a token it knows. The chats still run in `listen`.

- `listen` keeps the turns for 30 s and starts none. A window asks for them over the local link (`turns`),
  writes them on its own record and says so (`turns.taken`). If it goes away before that, `listen` has them
  back. A turn is with one of the two, never with both. A paired device cannot ask for them.
- **Without a window `listen` goes on alone**, in the same line and with the same words. Each session is in
  Manual, whatever the default mode is, and a card is published as a question. With *Always* those that ran in
  Auto go on in Auto here too, and only those. Its agent has the person's
  MCP servers and Lotsman's own; one that needs the keyring or a sign-in is left out. A window opened later
  does not ask about Auto for these: the person switches a chat themselves.
- The default profile still does not go on alone. The turns wait there for a window, up to a day. *Amended 2026-12-24:*
  with no window, `listen` asks once on the person's paired devices ([ADR 0058](0058-interrupted-turns-on-a-server.md)).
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
