# 55. Archiving and deleting sessions

- Status: **Accepted**
- Date: 2026-12-23
- Issue: [#490](https://github.com/JumpLink/lotsman/issues/490)
- Builds on: [0030](0030-devices.md), [0040](0040-continuing-a-session-on-another-device.md),
  [0042](0042-one-file-per-session.md), [0044](0044-rewind-the-transcript.md), [0051](0051-subagents-of-every-agent.md)

## Context

The list only grows. The person wants to tidy it without losing anything, and wants to be able to delete a
session so that it is found nowhere. Chats run in `lotsman listen`, or in a window that hosts itself; other
windows and paired devices only show them. A record may be written by any of these processes, and lines may
be written late.

## Decision

**Archive is a mark on the record.** `archivedAt` says when; it is display only and no permission (guardrail
1), and `updatedAt` stays. Only the session that was archived gets the mark. What it started is archived with
it by inheritance (`archivedIds`), so undo is one mark less, and a child archived earlier on its own stays
archived. Inheritance ends at the device: a child that runs on another device has its own mark there.

**A message brings it back.** The store takes the mark off when a prompt line is written, on the session and on
everything it hangs under. That is the one place every path goes through: a window, a phone, a session tool,
a task. Opening and reading change nothing.

**Not while it works.** The process that holds the sessions refuses to archive one while anything in its tree
runs a turn, has background work or a question open. An idle agent process is ended.

**Deleting is final, and asked about.** The question names what goes. Sessions it started are kept unless the
person ticks them; they move up in the list, and stay in the archive if they were there. A session that works
is stopped first, and the question says so.

**The order**: end the agent, delete at the agent, remove the record, then everything else by the same id. Cut
off at any point, the session is still listed or it is gone; never gone from the list with a copy nobody knows of.

**The agent's own copy** goes over `session/delete`, only where the agent advertises it. The call is made on a
connection of its own that does not say Lotsman is an AIR client: Claude's adapter (0.119) only *archives* for an
AIR client that keeps no session index, and deletes for every other. Whether an agent can delete is asked before
the question is shown, and the question says that the agent keeps its copy where it cannot. If the call fails,
the person is told; the session is deleted from Lotsman all the same.

**A session that moved** (ADR 0040) left a copy on the device it came from. Archive and delete take that copy
along, or a deleted session would come back into the list as it. Only a copy whose own record says that it went
to that very device: ids are each device's own to choose, so the same id proves nothing.

**In the window.** The list leaves archived sessions out. A row above it leads to them, with their number, and
only while there are any; the main menu has the same entry always. Swiping a row towards the start archives it, as
in messengers, with an undo; rename, which was there, stays in the menu. The row goes at once and comes back if its
device says no. An archived session opens as it was, under a banner that brings it back. *Tidy Up…* lists what
nobody touched for two weeks (or one, or a month, or three), all ticked, and archives it in one go. Since
[ADR 0067](0067-favourites-and-the-archive-by-itself.md) (2026-12-31) chats nobody touched for a while also go into the
archive by themselves, unless the person switched that off or marked them as favourites. This record said until then that
suggesting is the app's part and deciding the person's.

**Search** goes over the list and the archive alike, by title, folder and agent, and through what was written in
this device's sessions. Transcripts are read between frames and nothing is kept of them: an index would be a second
copy of every conversation, to be cleaned on every delete. What tools printed is not searched. Another device's
sessions are found by title only, because their messages are not here.

**A window learns of a change** it did not make from `shelf.changes`, a number the holding process counts up with
every archive, delete and message that brings one back. The window asks for it on its two-second look, and compares
the records only when it is another one.

**Who may. A person; a paired device with the right to start sessions here. No agent, neither here nor on
another device: the session tools have no way to delete or archive, and `lotsman_sessions_list` leaves archived
sessions out unless it is asked for them.

## What a delete takes, and what stays

| Goes | |
|---|---|
| record, transcript, lines a rewind dropped, pages the agent showed ([0066](0066-a-page-in-a-process-of-its-own.md)), the agent's subagents with theirs | `sessions.d/` |
| the same session in copies from the move to one file per session | `sessions.v1-backup*.json`, `sessions.d.before-*` |
| unsent words, the turn to be continued, last open, the main session's pin | `unsent.json`, `interrupted.json`, `hosted-turns.json`, `restart-resume.json`, `last-open.json`, `main-session.json` |
| questions it asked, with their answers | `questions.json` |
| its id in the last run of a task and in the memory reports | `runs.json`, `memory-*.json` |
| its lines in the debug log of the agents' traffic | `acp-trace*.jsonl` |
| pictures a device sent ahead for it | `devices/inbox/` |
| its name on its temporary folder; the folder itself a day later ([0057](0057-disk-space-and-what-agents-leave.md)) | `session-tmp/` |
| the worktree Lotsman made for it and what was saved of it, when no other session has it and the question said so ([0060](0060-a-working-folder-of-its-own.md)) | `worktrees/`, `worktrees.d/` |
| the agent's transcript, where the agent can delete, on every account in the settings that has one, and a copy that was set aside ([0056](0056-several-accounts-for-one-agent.md)) | the agent's own store |

| Stays | Why |
|---|---|
| files the agent wrote or the person saved, received files | they are the person's, not the session's |
| its id in `listen.log` | a log line without text |
| what other sessions said about it | their transcripts are theirs |
| a copy on a device that is not reachable now | the question names the devices |
| a copy on an account that is no longer in the settings | nothing says where its folder is |
| what the provider stored | not ours to reach |

A late write cannot bring it back: the store creates no record for an id it does not know, and the turn writer
drops such lines. A window drops what it holds of a session once its record is gone, so a delete from a phone
or from `listen` reaches it too.

## Consequences

- An older Lotsman shows archived sessions in the list, and drops the mark on none of its writes.
- Archives and searches with more than 60 rows build the next ones on request.
- An older device does not know the mark: its list stays complete, and it is not offered archive or delete.
- Cleaning the copies of the old store reads a file as large as the store was, so several sessions are deleted
  in one go.
