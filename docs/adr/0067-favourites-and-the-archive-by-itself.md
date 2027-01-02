# 67. Favourites, and an archive that fills by itself

- Status: **Accepted**
- Date: 2026-12-31
- Builds on: [0055](0055-archiving-and-deleting-sessions.md) (the archive, whose sentence "nothing is archived by
  itself" this record takes back), [0060](0060-a-working-folder-of-its-own.md), [0057](0057-disk-space-and-what-agents-leave.md)

## Context

The list only stays short if the person tidies it, and nobody does that every week. The person wants a few chats always
in sight and the rest to leave after a while, without losing anything.

## Decision

### Favourites

1. **A favourite is a mark on the record**, `favouriteAt`, display only and no permission (guardrail 1). `updatedAt` stays.
   It goes the way of the archive: through the shelf of the process that holds the session, so a star set in one window
   or from a paired device shows everywhere. The right is that of archiving. No agent can set it; `lotsman_sessions_list` marks it and lists the newest
   favourites first, and the main session gives fitting work to a favourite instead of starting a new session.
2. **Only what nobody started.** A session another one started stands below that one, so it has no star. The main session has
   none either: its place is above.
3. **In the list** they are a group of their own, below the main session and above the days, the newest activity first,
   with what they started below them. Each session is in one place. A small star at the row says it too, in a search and
   to a screen reader. The row's menu and the menu of the open chat set and take it; there is no swipe, both sides are taken.
4. **Archiving takes the star.** Undo brings both back; whatever else comes out of the archive is no favourite.
5. *Start Over* and a move to another device (ADR 0040) take the star along: it marks what goes on, not the record.
6. A device that shows its sessions says which are favourites and whether this one may change that. An older one says
   neither, so nothing is offered. Favourites are sent first, so the limit on that list never drops one.

### The archive by itself

7. **When.** A session at the top goes, with everything below it, once nothing in that tree was touched for the time in the
   setting (*Archive chats by themselves*: never, 3 days, 1 week, 2 weeks, 1 month; `autoArchiveDays`, a week when absent).
   Touched is the newest of: the last activity of any session in it, the last time a person had one open, and the last time
   one was brought back. The last two are `touchedAt`, written at most once an hour. A window, also of a paired device,
   tells the host what it has open; an agent that reads a session does not count.
8. **What never goes**, and keeps its tree: a favourite; the main session of any profile; what works, waits for an answer or
   has background work (the shelf's own check, as by hand); what a window has open now; words not sent; a turn to be
   continued, a question that went with its agent, a notice still owed; an agent with a reminder of its own; and a time
   nobody can read. If the settings or one of those files cannot be read, nothing is archived.
9. **Who.** The process that holds the sessions, 15 minutes after its start and then every three hours, a few at a time. No
   tool and no message over a link starts it. Each device does it for its own sessions, by its own setting.
10. **Time counts only while somebody looks.** Of a gap between two looks longer than a day, one day counts
    (`<state dir>/auto-archive.json`, `0600`, which names no session). So neither a computer that was off for weeks nor a
    clock that jumps makes everything old at once. The same rule covers the first look ever: **the time begins there**, so an
    update archives nothing for the length of the setting, and the person can mark favourites first.
11. **Told once.** The first time, a card over the list says how many went, that nothing is deleted and where they are, with
    *Undo* for all of them in one go and *OK*. It stays until one is pressed, on this device only. After that it happens
    without a word: the row *Archived* has the number.
12. *Tidy Up…* stays and leaves favourites out.

### Its files

13. **Nobody decided about the files**, so the mark says so: `archivedBy: 'age'`. The worktree (ADR 0060, point 11) and the
    temporary folder (ADR 0057, point 18) wait **14 days** instead of an hour and a day. A message or *Unarchive* in that time
    costs nothing. An end somebody did decide (a move, `lotsman_session_stop` with `end`, an archive by hand) keeps its own wait.
14. **No heap of questions.** The question about files git ignores was never pushed at anybody: it stands under the banner of
    the archived chat and in *Disk Use*, and no answer keeps the folder. That stays. For a chat that went by itself it is
    there only after the 14 days, and such a folder is looked at again once a day, not once an hour.

## Consequences

- **Whether the person has seen the last answer is not known.** There is no unread state in Lotsman. Such an answer is at
  least as old as the setting says, and the chat is in the archive with its text. A failure nobody has looked at keeps its chat.
- Words typed on a paired device for a session here are known only while that chat is open there.
- The 14 days of a worktree are counted while Lotsman runs; those of a temporary folder are days of the calendar, as before.
- An older Lotsman ignores the marks. As the host it archives nothing by itself, and a folder waits its hour there.
- A computer on which Lotsman never runs for 15 minutes at a stretch archives nothing.
- *Archive chats by themselves* does not reach what is archived already.
