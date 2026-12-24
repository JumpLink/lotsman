# 42. One file per session, the transcript appended

- Status: **Proposed**
- Date: 2026-12-21
- Deciders: Pascal Garber
- Related: [ADR 0019](0019-session-rename-is-local.md), [ADR 0040](0040-continuing-a-session-on-another-device.md)

## Context

Every session lived in one file, `sessions.json`. Each write read it, changed one record and wrote all of
it again, atomically, while holding a lock. A streaming turn writes at most once a second
(`turn-writer.ts`). On the desktop the file has grown to 66 MB across 109 sessions, and to 21 MB on the
phone. An older measurement on the phone put one write of a 4.5 MB file at 125 ms on the main loop. A
write at 21 MB takes several times that, once a second, while an agent streams. One session's growth
slows every other session's writes.

## Decision

The store keeps its interface (`SessionStore`) and the path it is given. What is on disk changes:

- **`sessions.d/` beside the file** holds two files per session, named by its id, URL-encoded with `.`
  encoded as well: `<id>.json` holds the record without its turns, and `<id>.jsonl` holds the turns, one
  JSON entry per line. An id too long for a file name keeps its start plus a hash; the record file holds
  the real id, and a read checks it.
- **An append adds lines.** Appending turns writes the new lines to the end of `<id>.jsonl`, calls `fsync`
  and then rewrites the small `<id>.json` (`updatedAt`, the agent's title). It does not read the
  transcript. Any other change to the turns rewrites `<id>.jsonl` atomically, through a temp file and
  `rename`. A change to the record alone rewrites `<id>.json` the same way.
- **A torn last line is dropped on read.** A crash in the middle of an append can leave the last line
  incomplete. The reader drops a line it cannot parse, and the next append starts on a new line. A
  reader that finds the last line open reads again under the lock first: it is most likely another
  process's append in progress, and a record read mid-append and written back later would lose it.
  Every other rule for reading a damaged file stays: a field that is not the right shape is dropped,
  and the line stays.
- **`sessions.json` becomes a marker:** `{"version": 2, "layout": "sessions.d"}`. Older Lotsman reads
  version 2 as "not a lotsman session file" and fails loudly instead of starting with an empty file
  beside the new layout. Old and new code running together on one data directory fails visibly. The old
  process loses only the lines it had queued when its write failed.
- **The move is made once, by the first process that opens a version 1 file**, under the store's lock:
  it writes `sessions.d.tmp/`, renames it to `sessions.d/`, copies the old file to
  `sessions.v1-backup.json` (`fsync`ed) and then replaces it with the marker. A crash before the marker
  leaves the version 1 file in place, and the next start makes the move again from it. The backup is not
  deleted; the person may delete it.
- **A `sessions.d/` that is already there is put aside, never deleted**, as `sessions.d.before-<time>/`.
  It is what a move cut short left, or the sessions written since a backup was put back by hand, and it
  may hold lines the old file does not.
- **One lock for the store**, `<file>.lock`, as before. A write locks the whole store, not one session,
  because it writes for a few milliseconds where it used to take a second.

## Consequences

- An append costs the new lines plus a small record file. That cost does not depend on the size of the
  session or of the store.
- `all()` reads every transcript. It is for what runs once: the window's start, `lotsman sessions`. What is
  asked again and again reads `heads()`, `head(id)` or `tail(id)` (amendment below).
- A downgrade means restoring `sessions.v1-backup.json` by hand. Lines written after the move are not in
  it; the next upgrade keeps them aside in `sessions.d.before-<time>/`.
- The 6T and the desktop each make the move on their first start with the new code.
- All processes on one data directory have to be restarted together after the update: the window,
  `lotsman listen` and every `lotsman mcp`. Until then, the old ones fail when they write.

## Amendment: lists and polls read no transcript (2026-12-24)

Paired devices ask for the session list and for the open transcript every few seconds, and an agent's
session tools read the list on every call. Each of these read the whole store: with 200 sessions and 90 MB,
about 330 ms on the main loop per request, for ever.

- **`heads()`** returns every record without its turns, with its label, newest first. The type has no
  `turns`, so a port that hands out heads cannot be used to read a conversation. A session without a title
  takes its label from its first answer, so for such a record the start of the transcript is read, once, until
  the label is settled.
- **What is kept is trusted by the directory's time.** Every write of a record is a `rename` into
  `sessions.d/`, so an unchanged directory (inode and time) means unchanged records, whichever process
  writes. A directory changed less than 2 s before the look is not trusted, because file systems count time
  in steps. When it changed, the record files are read again and only those with another text are parsed.
  Not one `stat` per file: on GJS that costs more than reading the file
  ([toolchain traps](../toolchain-traps.md#statsync-reads-the-file-on-gjs)). A record edited in place by hand
  shows within 10 s.
- **`tail(id, window)`** returns the newest entries, or those after a position. It keeps the line positions of
  at most 16 transcripts, never their text. An unchanged file is not read again except for the lines asked
  for, and of a grown one only the new bytes are. Another inode, another `revision` or other bytes before
  the known end mean a new count. The rule for an open last line holds: it is judged under the lock.
