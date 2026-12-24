# 57. Disk space, and what agents leave behind

- Status: **Accepted** for part 1 (points 1 to 14). Part 2 (points 15 to 18): **Proposed**
- Date: 2026-12-24
- Deciders: Pascal Garber
- Related: [ADR 0053](0053-finding-what-uses-the-memory.md) (the same for memory),
  [ADR 0045](0045-interrupted-sessions-go-on.md) (a session whose folder is gone),
  [ADR 0055](0055-archiving-and-deleting-sessions.md) (archive and delete), issue #493

## Context

Agents work in git worktrees and leave them behind, each with its dependencies and builds. On one device the system
disk was 97 % full; dozens of worktrees of finished work and old caches held about 30 GB, and nobody had noticed.
A full disk shows as something else: a build that fails, a file that is not saved.

## Decision, part 1: Lotsman watches, shows, and removes after a yes

### The free space

1. **Three places: the person's files, the system, temporary files.** Each file system counts once, whatever lies on
   it. Read-only ones and those under 1 GB are left out: an immutable system starts from an image that is always full,
   so `/var` is looked at as well as `/`.
2. **Absolute and relative together.** Low is less than a tenth of the disk, but never more than 10 GB; very low less
   than 3 %, but never more than 3 GB. So 120 GB free of 4 TB is no alarm, and neither is 6 GB free of 8 GB.
3. **Seldom and cheap.** One `df` every five minutes, in a process of its own, and never a walk through folders. A
   first low look is checked again after 45 s, because a build's temporary files are gone by then. Very low counts at once.
   A stage ends only when half as much again as its mark is free.
4. **One banner per time.** It says which space and how much is left, and *Details* opens *Disk Use*. After that it
   stays away until there was room again or it got worse, also after a restart (`disk-told.json`, `0600`, mount
   points and stages only).
5. **The window looks, not whoever hosts the sessions.** This differs from ADR 0050: the memory watchdog acts, this only
   tells, and a headless `lotsman listen` has nobody to tell. `LOTSMAN_DISK_WATCH=0` turns it off.

### What takes the space

6. **The worktrees of the repositories that sessions' folders are in**, when somebody opens the page. The main checkout
   is not listed: it is not a leftover. At most 500 folders and 200 worktrees, two minutes, three at a time.
7. **Sizes come after the list**, one by one with `du` at the lowest priority, a minute each at most. Closing the
   page ends the look and what it started. Rows do not move while sizes arrive, because there are ticks beside them.
8. **A look changes nothing.** No lock file, no refreshed index, no download, no `git fetch`. "Merged" is as of the last fetch.

### Removing

9. **Every reason to keep a worktree is named, and only one without any may go.** It must be merged into a remote's default
   branch (the local one if there is no remote) and have nothing changed, untracked, unpushed or half finished. No
   session that goes on, no program working in it or started from it, no lock, no other worktree inside. It must be on a
   branch, and not on the default one. What cannot be told keeps it.
10. **Git's own check is not enough.** `git worktree remove` without `--force` deletes ignored files and edits hidden by
    `assume-unchanged` without a word (measured). So ignored files count as something it holds, except folders with a known
    name that a build makes again (`node_modules`, `dist`, …). The list is short on purpose: a missing name keeps a
    worktree, a wrong one loses a file.
11. **A day of quiet.** A new worktree has no commit of its own, so its branch counts as merged, and the agent in it may
    belong to a session with another folder, or to another Lotsman. So nothing goes that git touched within 24 hours,
    and a session used within 24 hours goes on. A session at rest for longer does not: ADR 0045 covers its lost folder, and
    the question says so.
12. **One question that names each, then one after the other.** Right before each removal everything is looked at again,
    and a commit or branch other than the one shown keeps it. Then `git worktree remove`, never with `--force`. The
    branch stays. A removal is never cut off halfway. If git refuses one, that one says so and the others go on.
13. **Submodules.** Git does not remove a worktree with initialised submodules; it is shown with that reason. A
    worktree *of* a submodule is removed through the submodule's own git folder. If git answers for another folder than
    the worktree's (a `core.worktree` of its own), its "clean" is about another tree, and it stays.

### Agents

14. **`lotsman_disk`, read-only: free space and whether that is enough**, also for the folder the agent works in. It is there so
    that nobody starts a large build on a full disk. Other than `lotsman_memory` it does not say what takes the space:
    names of worktrees tell of other sessions' work, and what an agent may know of those is decided by its token
    (ADR 0023). It removes nothing and points the person to *Disk Use*.

## Decision, part 2: later slices

15. **Removing by itself**, off until the person switches it on, under exactly the rules of point 9, with a line about
    what went. No agent and no paired device can switch it on.
16. **An agent for the rest**: a supervised session as in ADR 0053, points 13 to 16, with the list and the rule to ask.
    It proposes; Lotsman removes.
17. **Caches and leftovers in temporary folders**, each kind with its own proof that it is made again or belongs to nobody.
18. **A session hands its worktree back** when it is done, so that less is left over in the first place.

## Consequences

- **A branch merged by squash or rebase counts as not merged**: its commits are not in the default branch. It is shown
  and kept. Telling it by content would have to write objects into the repository.
- In a shallow clone, or where only a tag names the commit, "not merged" and "not pushed" prove nothing. Such a worktree
  reads "not everything could be checked", not as unsaved work, and is kept as well.
- A worktree that no session's repository knows is not found, and neither is anything else agents leave.
- Programs of other users, in containers, or with a file open but their folder elsewhere are not seen. The day of quiet and git's
  own check stand behind that.
- A folder with a build's name is trusted to be one: what somebody put into an ignored `build` by hand goes with it.
- What is removed can free less than its size: files shared with a package store stay there.
- Linux only, as it needs `/proc`. On other systems there is no banner and no page.
- Measured with 60 synthetic worktrees of 1000 files: 0.7 s for the look, 11 ms for the free space, and the window's
  main loop never waited longer than 11 ms.
- In a Flatpak all of it runs on the host. **Not tested in a real Flatpak or on a phone.**
