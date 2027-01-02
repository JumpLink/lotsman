# 57. Disk space, and what agents leave behind

- Status: **Accepted** for part 1 (points 1 to 14) and, since 2026-12-25, for points 17 and 18. Points 15 and 16:
  **Proposed**
- Date: 2026-12-24, points 17 and 18 on 2026-12-25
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
17. **Old temporary files, after a yes.** At the end of this section.
18. **A session has a temporary folder of its own, and it goes with the session.** Next.

### The temporary folder of a session (point 18)

On one computer `/tmp`, which is memory there, held 24 GB in 15,900 entries, and nobody could say whose they were. So
every agent Lotsman starts gets a `TMPDIR` that belongs to its session.

- **Where.** `<cache>/lotsman/tmp/<six letters or digits>`, `0700`: on disk, and apart for the development build. In a
  Flatpak it is `~/.cache` all the same, which is one folder for the sandbox and for the agents on the host.
- **Short.** Programs put sockets into `TMPDIR`, and a socket's path ends at 107 bytes. The folder's path may have 76, so
  that `ssh-agent`'s 31 fit below it. With a user name of 32 letters, the longest Linux allows, it has 70. The cache
  folder of a Flatpak would have made it over 80.
- **Whose it is** is a small file per folder in the state directory (`session-tmp/`), not in the session's record: the
  folder is there before the session has an id, and after its record is gone. Sessions that share an agent process share
  the folder. A later start of the agent, on another account too, finds it again.
- **A `TMPDIR` somebody set stays**: in Lotsman's own environment, in the agent's settings, or on the host of a Flatpak.
  If the folder cannot be made, the agent starts as before, and the log says so. `LOTSMAN_SESSION_TMP=0` turns it off.
- **opencode's own libraries stay in `/tmp`** (`BUN_TMPDIR`): it unpacks 22 MB with fixed names, and one copy is enough.
- **The agent is told** in one sentence, in the instructions of Lotsman's own MCP server and in Pi's system prompt.

**When it goes.** Lotsman removes it by itself when all of this holds:

- every session it belonged to has ended, a day ago or more; two weeks for one that went into the archive by itself
  ([ADR 0067](0067-favourites-and-the-archive-by-itself.md)). A session ends when it is archived or deleted, or when the
  session that started it ends it (`lotsman_session_stop` with `end`), whichever came first: most leftovers were of such
  sub-sessions, and nobody archives those. The desk writes that end into the folder's note once the agent is gone.
  Whoever opens the session, writes to it or starts it takes it back. A stop alone is no end, and a session that only
  rests has not ended. Each session ends for itself: the children of an ended one go on and keep their folders;
- no session that goes on works in it, as a child does that its parent gave a worktree in there;
- what never became a session (a question for the list of models) belongs to nobody and has ended; a task's run has when
  no question of it is open;
- nothing in it changed for a day. That is the kernel's time (`ctime`), because unpacking an archive sets the other one back;
- no program has it: in its environment, command line, working directory, open files or mapped libraries, or by still
  running in the scope its agent had;
- it holds no other file system and no file of another user;
- every git checkout in it is safe to lose. A worktree of a repository elsewhere follows point 9 and is taken away by
  that repository. A clone needs a remote outside temporary folders that has every commit of every branch, and no
  stash, tag or ignored file of its own. A bare repository stays, and so does one whose settings could start a program:
  an unpacked archive can bring those, and nobody is there to say yes.

What cannot be told keeps it, and the reason is in the log and in `session-tmp-kept.json`. An empty folder goes earlier,
whatever its session does: the next start makes a new one.

**How.** The process that hosts the sessions looks once an hour, in processes of the lowest priority; one that has to
stay is looked at again a day later. The folder is renamed first and then checked once more, so nothing can come into
it by its name between the last look and the end. If its session came back meanwhile, it gets the old name again. No
link is followed, and only folders that are written down are touched, because another Lotsman may keep its own in the
same place.

**Why this one without a question, when point 15 stays off.** A worktree was made by an agent, somewhere in the
person's folders, and whether it is still wanted is a guess from its state. Here nothing is guessed about the owner:
Lotsman made the folder, wrote down for which session, and told the agent that it goes. The end is an act of its own,
by the person or by the session that started this one, and a day lies between that and the removal. So an agent can
bring about that the folder of a sub-session of its own goes a day later, as it can end that session; nothing else. No
tool and no paired device can start a removal or change its rule, and there is no setting for it.

### Old temporary files (point 17)

*Disk Use* has one line, *Old Temporary Files*, with the number and the size of what programs left in `/tmp` and
`/var/tmp`. Behind it is a page to decide on.

- **Offered** is what is the person's own, has not changed for a day (the newest thing in it, by `ctime`), and has none of
  the reasons to stay: a program uses it; a session works in it; a socket, a pipe or a lock; a git folder; another file
  system; or a name that programs look for again, as `claude-<uid>`, `.X11-unix`, `systemd-private-*` or `ssh-*`.
  Everything that stays is counted by its first reason, with the size.
- **What a program uses** is read from its environment, command line, mapped and open files, working directory and
  sockets, and from the mounts of every program, which name what a container was given. Of other users' programs only
  the command line and the mounts can be read.
- **A program of the person's own that lets nobody look keeps everything**, and the page names it. Eight are known not to
  matter, because every desktop runs them and what they keep there has a name of its own: `systemd`, `(sd-pam)`, `ssh-agent`,
  `gpg-agent`, the GNOME keyring, `fusermount` in both versions and KWin. Without that list nothing would ever be offered.
  Any other is looked at again for a second, because a program that is just ending cannot be read either.
- **What one program made is one row**, by the name without its made-up part: 4000 folders of one test are one decision.
- **What may be written by hand stands apart and is not ticked**: whatever holds a script, a note, a patch, a drawing or a
  document outside of folders that builds fill. This errs on the careful side, so test data with a `notes.md` is there too.
- **The folders of sessions that rest** (point 18) can be chosen as well, by the session's title, and are not ticked
  either. Only one whose agent does not run and that was not used for a day; the other rules of point 18 hold.
- **One question** with the number, the size, how much of it is memory, the largest kinds, and the names of what may be
  written by hand. Then at most 200 at a time are looked at again, the programs included, and each once more right
  before it goes. What has a reason to stay by then stays, and is listed with it.
- **No agent and no paired device reaches it**: it is a page of the window and nothing else, and it never runs by itself. Other
  than with a session's own folder nobody wrote down whose these are.
- **The look is cheap**: when the page is opened, in processes of the lowest priority, 400 names at a time, a minute at
  most. What was not reached is not offered, and the page says that there is more.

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
- **A session nobody ends keeps its folder.** *Tidy Up…* (ADR 0055) is what ends old ones.
- **Nothing happens to a session that runs when this version starts.** Its agent has no `TMPDIR` of Lotsman's and goes
  on in `/tmp` until its next start; from then on it has a folder. What it left in `/tmp` before stays there, for
  point 17.
- **The folder is below the home.** A program that looks upwards from its temporary folder for a `package.json` or a
  `.git` finds what lies in the home, which it did not from `/tmp`.
- A test repository without a remote keeps a folder for good: nothing says that its commits do not matter.
- **Programs that wait for the disk get slower.** `/tmp` is often memory, where an `fsync` costs nothing. On ext4 over
  LUKS, replacing a file with an `fsync` took 8 to 14 ms instead of 0.02 to 0.04, and a commit in SQLite 22 ms instead of
  0.06; a new file without one costs the same in both. It shows where a program does this very often: Lotsman's own
  tests on GJS went from 35 s past their limit of 120 s, because the test runner replaced a small file twice per test.
- Whoever needs the memory for that sets `TMPDIR` themselves, in Lotsman's environment or in the agent's settings, to
  `/tmp` for example. It wins, and Lotsman then removes nothing there. For one command, `TMPDIR=/tmp` before it is enough.
- **A program that only names a file when it needs it is not seen**: a job that reads an old file in `/tmp` once a day,
  or another user's service that has it open. It is why a person decides, and why a day must have passed.
- While `sudo` or another program with more rights runs in a terminal, nothing in `/tmp` is offered.
- Measured on 183,000 files in 33,000 entries, on disk: a look takes 3 s, and the main loop waits 25 ms at most, 100 ms when the
  page is drawn. Removing takes about 2 ms per entry, so 16,000 of them take 40 s, and several times
  that on a busy computer, because it runs at the lowest priority; the page can be closed meanwhile.
- What the agent still writes to `/tmp` by name is nobody's. opencode puts the sockets of its terminals there whatever
  `TMPDIR` says.
- Measured with the real agents, without a login (`scripts/probes/acp-tmpdir.mjs`; claude-agent-acp, opencode and pi-acp):
  the shell and the MCP servers of all three inherit `TMPDIR`. Claude Code moves its whole `claude-<uid>` folder there,
  and its socket too when there is no `XDG_RUNTIME_DIR`: with a path of 76 bytes, but not of 84, where it goes back to
  `/tmp`. A `TMPDIR` in its `settings.json` wins. Pi leaves about 3 MB per session, a cache of Node's.
- Measured: a pass over a folder of 200,000 files takes 3 to 6 s beside the window. With 1000 sessions the main loop waited
  65 ms at most, and an agent's start looks up its folder in as long, once.
- Checked with Lotsman's own work: its tests on Node and on GJS pass with such a `TMPDIR` on disk, with the
  longest path of 70 bytes, and so do two probes of its window.
- Checked in a sandbox of the GNOME runtime: a folder in `~/.cache` made inside is there on the host, and `flatpak-spawn`
  hands the variable over. The packaged Lotsman was not started.
