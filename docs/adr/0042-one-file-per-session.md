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
  JSON entry per line.
- **An append adds lines.** Appending turns writes the new lines to the end of `<id>.jsonl`, calls `fsync`
  and then rewrites the small `<id>.json` (`updatedAt`, the agent's title). It does not read the
  transcript. Any other change to the turns rewrites `<id>.jsonl` atomically, through a temp file and
  `rename`. A change to the record alone rewrites `<id>.json` the same way.
- **A torn last line is dropped on read.** A crash in the middle of an append can leave the last line
  incomplete. The reader drops a line it cannot parse, and the next append starts on a new line.
  Every other rule for reading a damaged file stays: a field that is not the right shape is dropped,
  and the line stays.
- **`sessions.json` becomes a marker:** `{"version": 2, "layout": "sessions.d"}`. Older Lotsman reads
  version 2 as "not a lotsman session file" and fails loudly instead of starting with an empty file
  beside the new layout. Running old and new code together, on the same data directory, fails visibly
  and loses nothing.
- **The move is made once, by the first process that opens a version 1 file**, under the store's lock:
  it writes `sessions.d.tmp/`, renames it to `sessions.d/`, renames the old file to
  `sessions.v1-backup.json` and writes the marker. A crash before the marker leaves the version 1 file in
  place, and the next start makes the move again from it. The backup is not deleted; the person may
  delete it.
- **One lock for the store**, `<file>.lock`, as before. A write locks the whole store, not one session,
  because it writes for a few milliseconds where it used to take a second.

## Consequences

- An append costs the new lines plus a small record file. That cost does not depend on the size of the
  session or of the store.
- `all()` still reads every transcript, as before. A list without turns for the sidebar is the next step,
  in its own change.
- A downgrade means restoring `sessions.v1-backup.json` by hand. Sessions started after the move are not
  in it.
- The 6T and the desktop each make the move on their first start with the new code.
- All processes on one data directory have to be restarted together after the update: the window,
  `lotsman listen` and every `lotsman mcp`. Until then, the old ones fail when they write.
