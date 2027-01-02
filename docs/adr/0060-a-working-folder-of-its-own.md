# 60. A working folder of its own for a chat

- Status: **Accepted**
- Date: 2026-12-25
- Deciders: Pascal Garber
- Related: [ADR 0057](0057-disk-space-and-what-agents-leave.md) (worktrees nobody owns, temporary folders; amended
  here), [ADR 0055](0055-archiving-and-deleting-sessions.md) (archive and delete),
  [ADR 0045](0045-interrupted-sessions-go-on.md) (a folder that is gone; amended here),
  [ADR 0023](0023-session-tools-in-every-session.md) (session tools),
  [ADR 0029](0029-starting-a-session-over.md), [ADR 0040](0040-continuing-a-session-on-another-device.md)

## Context

Two chats in one folder get in each other's way, so agents make git worktrees by hand and leave them behind. ADR 0057
finds those, but can only guess whose they are and whether they are still wanted. If Lotsman makes the worktree, it
knows both, and can tidy it up without losing anything.

Others do this already. Zed and Codex save the state before they remove a worktree and can bring it back. Cursor
removes by number without looking, and people lost work. Zed had to fix twice that it removed worktrees people had made.

Agreed with the person before this record: the option in New Chat and for sub-sessions, tidying up with the archive,
`.worktreeinclude` and a setup command. No fixed number of worktrees, and no ignored file that cannot be made again is
deleted without asking.

## Decision

A chat can start in **a worktree that Lotsman makes for it**. When the chat ends, Lotsman saves what is in the worktree
to a file and removes the folder. When the chat comes back, so do folder, branch and changes. **What cannot be saved or
told keeps the folder, and Lotsman says why.** Worktrees Lotsman did not make stay under ADR 0057.

### Making it

1. **New Chat has a switch, *Own Working Folder*,** under the folder, only where the folder is in a git repository with
   at least one commit. Off by default; the last choice is remembered per repository. Under it: the branch it starts
   from, and an optional name.
2. **It is made with the first message**, not with the switch, so an abandoned New Chat leaves nothing. If it fails, the
   message goes back into the entry with the reason. The chat never starts in the shared folder instead.
3. **Where:** `~/.local/share/lotsman/worktrees/<six letters or digits>/<repository>`, in a Flatpak too, apart for the
   development build. One place per device, outside every repository, about 55 bytes long. Not in the cache, which other
   programs empty. It is hidden, so the chat has a way to open it. The last part is the repository's name because many
   tools show or use it. If the chosen folder was a subfolder, the chat works in the same subfolder.
4. **The branch** is the name given, for example `feat/search`, else `lotsman/<the six>`. Never words from the chat: branch
   names get pushed. A name that exists is refused. The agent may rename the branch or switch; what Lotsman owns is the
   folder, not the branch.
5. **It starts from the remote's default branch**, else (no remote) from the local one, or from any branch or commit
   chosen. Lotsman fetches that one branch first, for 10 seconds at most and without asking for a password. If that
   fails, it takes what is there and says how old it is. Changes not committed in the chosen folder do not come along,
   and the row says so.
   - The fetch runs none of the repository's hooks, takes no tags and leaves the person's `FETCH_HEAD` alone. Git's own
     question, askpass and SSH's questions are off. The person's credential helper is still asked, or a private
     repository could not be fetched; one that opens a window of its own is stopped after the 10 seconds (assumed).
6. **Hooks do not run, filters do.** A `post-checkout` hook can be a file of the branch itself, and what has to run has
   its place in point 17. Filters are needed, or Git LFS would leave pointers instead of files.
7. **The agent is told** in one sentence: that this is a worktree, its branch, and where the main checkout is. That
   matters for a repository inside another one (a submodule): rules and neighbours in the folders above are not above
   the worktree.

### Whose it is

8. **A small file per worktree**, `~/.local/share/lotsman/worktrees.d/<the six>.json` (`0600`), says which sessions it
   belongs to, the repository, the start commit, what was copied into it, and how far a removal or a return got. It is
   not in the session's record, for the reason of ADR 0057 point 18: the folder is there before the session has an id.
9. **A mark in git's own folder for the worktree**, `<repository>/.git/worktrees/<name>/lotsman`, holds a random number that
   is also in the file. Right before a removal all of this must hold: the path is the one written down, its `.git` leads
   to that folder, that folder leads back, and the number is the same. A worktree somebody made again at the same path,
   or moved elsewhere, fails this and is not touched from then on.
10. **It is locked** (`git worktree lock`, reason "made by Lotsman"). Then `git worktree remove --force` by an agent or
    another tool refuses and names the reason. By hand, `git worktree unlock` ends that. For *Disk Use* this lock is no
    reason to keep one.

### When the folder goes

11. **An hour after the session is archived**, or a day after the session that started it ended it
    (`lotsman_session_stop` with `end`), because that one may still look at the files. Undoing the archive in that hour
    costs nothing. A chat that went into the archive by itself waits 14 days, and is looked at once a day after that
    ([ADR 0067](0067-favourites-and-the-archive-by-itself.md)). A session that moved to another device counts as archived here. The process that hosts the sessions
    looks, as for temporary folders; the archive itself never waits and never fails because of the folder.
    - **The time is counted, never read off a clock.** The host looks every five minutes and adds up what passed between two
      looks, at most ten minutes at a time. So a computer that slept, a clock that was set and an archive time that makes no
      sense are never "long ago". While Lotsman or the computer is off nothing is counted; the hour or the day then takes
      longer. `<state dir>/archived-folders.json` (`0600`) keeps the count over a restart.
    - Another archive, a message or a new end begins it anew.
    - **Over is only who is found.** Every session that has the folder or works in it must be in the store and over. One that
      is missing there, a store that cannot be read and an empty one keep the folder.
    - One folder after the other, the programs at the lowest priority, the first look ten minutes after the start.
    - *Remove working folders of archived chats* in Preferences turns it off (`keepArchivedFolders`). *Remove Now* stays.
12. **It stays while** one of these holds, and is looked at again an hour later:
    - another session that goes on works in it, a child for example. One that was replaced by starting over does not
      count until somebody writes to it;
    - a program works in it or was started from it, or that cannot be told;
    - anything in it changed within the last hour;
    - a merge, rebase, cherry-pick or bisect is not finished. Its state is private to git, and half of it is no use;
    - a submodule is checked out in it, another repository or worktree is inside, or its branch has no commit yet;
    - what has to be saved is over 200 MB, or the disk has no room for it;
    - it holds **ignored files that cannot be made again**. Not counted: the folders builds fill (the list of ADR 0057
      point 10), and copies from point 16 that are unchanged.
13. **What the person sees.** The switch in New Chat says that the folder goes with the archive. An archived chat says
    under its banner "Folder saved and removed", or why it stays. For ignored files that is the question: it names them,
    with *Remove Anyway* and *Keep Folder*. Nothing is asked in a dialog at archiving, because *Tidy Up…* archives many at
    once and a phone may be the one that does it. No answer keeps the folder. *Keep Folder* holds for exactly these files:
    it is asked again only when they are others. *Remove Anyway* does not wait for the quiet hour of point 12, because the
    person is there. *Disk Use* lists Lotsman's own worktrees
    with their chat, the same reason and the same buttons, and *Remove Now* for those that only wait.

### How the state is saved

14. **One file, a git bundle, outside the repository**: `worktrees.d/<the six>.bundle`, `0600`. It holds
    - the commits of the branch that the default branch (point 5) does not have,
    - what was staged, apart from what was only changed, and the untracked files,

    in the shape of a `git stash`. Changed and untracked files are saved byte for byte.
    - **Nothing is added to the person's repository, not even a ref.** `git push --mirror` pushes every ref (measured), so
      a ref with an untracked `.env` behind it could be pushed. A file cannot, `git gc` does not collect it, and
      deleting it really deletes it.
    - **None of the repository's programs run.** Lotsman builds the bundle in an empty repository of its own that only
      borrows the objects, without the person's git settings. So there is no hook, signing, filter or monitor that could
      run or fail.
    - LFS files that were changed are saved whole, and so is one whose content the repository's own LFS store does not
      have. The unchanged ones are in that store.
    - **A file git calls unchanged is saved whole too when a checkout would write other bytes**: line ends that do not fit
      `.gitattributes`, `$Id$`, another encoding, a filter that never ran. If its bytes are the ones in git, the commit's
      message names it instead, or it could not be told from the others.
    - A detached HEAD is saved as such.
    - Not saved: modification times, empty folders, permissions other than the executable bit, extended attributes, the
      history of the worktree's own HEAD, its `git config --worktree`, and the marks `assume-unchanged` and
      `skip-worktree`. The files behind those marks are saved. A sparse checkout comes back complete.
    - **It is read before it counts.** What cannot be read, belongs to another user or is mounted in it keeps the folder:
      git passes over an unreadable folder without a word (measured).
15. **The order:** save, check the bundle, write it to disk, note it down. Rename the folder, then look again: if a program
    has it or anything changed since, it gets its name back. Then delete it, and let git forget it. Cut off at any point,
    the next look goes on from the note. The branch stays; only one named by Lotsman that never got a commit goes too.
    - **Checked** means fetched into an empty repository that knows only what the person's has, with every object there.
    - **Look again** is exact: the saved commit has a fixed date, so the same state always gives the same commit. A change
      of the same length with the old time shows too.
    - The folder waits as `<the six>.old/<repository>` until it is deleted, and comes back through `<the six>.new/`.
      Up to that last look the folder counts and gets its name back after a crash; from then on the bundle does, and the
      rest of the folder goes. The process that hosts the sessions looks at its start, and once more eleven minutes later:
      after a restart of the computer it cannot tell at once that the one before is gone.
    - **The bundle goes only when the folder is proven to be there**, by its mark and both ways (point 9). If something else is
      at its place, the folder waits beside it and *Disk Use* says so. What cannot be told, for example because the
      repository is away, stays as it is.
    - What would not be deleted of an earlier folder never gets the name back. As long as it is there, the folder that came
      back is not removed.
    - One lock per worktree (`<the six>.lock`), because *Disk Use* runs in the window and the way back in the host.
    - A program of the person's that cannot be looked into keeps every folder, except the known ones of ADR 0057.
    - **By hand, without Lotsman** (measured), in the repository:

      ```bash
      git fetch <the six>.bundle refs/lotsman/saved && git stash store -m lotsman FETCH_HEAD
      git worktree add -b <branch> <folder> 'stash@{0}^1' && git -C <folder> stash pop --index
      ```

      The test runs these very lines. Git by itself refuses names such as `git~1`, and gives files named in the commit's
      message the line ends it would write.

    - **It stays as long as the session.** After a return it is kept until the next save replaces it. Deleting the session
      deletes folder and bundle; the question before it says how many files and commits exist only there. A folder that a
      program still uses then goes later.
    - A delete cannot be undone (ADR 0055), so a bundle goes at once. **Only what the question said goes**: a folder in which
      more came up since stays, and so does all of it when an older window or device deletes without that sentence. It also
      stays with ignored files that cannot be made again. *Disk Use* then lists it without a chat, with *Delete…*.
    - When another session has the folder or works in it, it belongs to that one from then on.

### Ready to work

16. **`.worktreeinclude`**, as Claude Code and Codex read it: patterns as in `.gitignore`, and only files that match **and** are
    ignored are copied, from the checkout chosen in New Chat to the same place in the new one. Regular files only: a link
    is not followed and not copied, and nothing is overwritten. At most 1000 files and 100 MB; what was left out is
    said. The note keeps a checksum of each, to tell later whether it was changed.
    - The branch the worktree is on may ignore less than the checkout does. A file it does not ignore is not copied, or it
      would be one `git add` away from a commit.
    - The chat names the files, never what is in them.
17. **A setup command per repository**, for example `gjsify install`, is typed by the person in New Chat or Preferences and
    kept in `settings.json`. **Lotsman takes no command from the repository**: that is a stranger's code, and can be another one
    on every branch. If that is wanted later, it needs a yes for the exact text, per repository, and again after every
    change. No agent and no paired device can set the command.
    - It runs in the new folder after the copying, on the host, within the session's memory limit, and again when a
      folder comes back.
    - The chat shows it as one line with its output behind it. **The first message waits for it**, so an agent never needs to
      ask whether it is done. *Start Now* does not wait.
    - After a failure or 15 minutes the message goes out all the same, and the agent is told the exit code and where the
      output is: `worktrees.d/<the six>.log`, `0600`, which goes with the note.
    - **It ends whole.** After 15 minutes, with Stop, and when it is over by itself, everything it started ends too, so a
      server left in the background does not stay. Stop ends it also after *Start Now*. Then the message is back in the
      entry if no chat has begun.
    - After *Start Now* the agent is told that it still runs, and with a later message how it ended.
    - What is typed in New Chat is kept when the first message is sent, not before. If it cannot be kept, nothing is sent.
      The process that hosts the sessions reads it from its own settings. The link between the two has no field for it, and
      a paired device is not told what it is.
    - A sub-session an agent starts in a worktree gets the same command, as the person set it.

### Coming back

18. **When the person brings the session back or writes to it.** Opening and reading change nothing (ADR 0055). The message
    waits until the folder is there, and no agent is started before. If it does not come back, the message stays as one that was
    not delivered, with the reason and the buttons of point 20. It is the same path, because agents file their history
    under it.
19. **The branch is never moved.**

    | The branch now | What happens |
    |---|---|
    | is where it was | checked out again |
    | was deleted | made again at the saved commit |
    | moved on, or is checked out elsewhere | the saved state comes back on a new branch, `<branch>-restored` |

    What was changed comes back byte for byte, and is read back to be sure. Unchanged files are checked out last, as git
    always does, with the person's filters; if one fails, the others come all the same and the chat names it. The agent is told with the next message what is different, and that
    ignored files and builds are gone.
20. **When it cannot come back**, because the repository is gone or lacks the commit the bundle builds on, or something else is
    at the path, the chat says which. The bundle stays. The person can name the place where the repository is now, for
    example a fresh clone, or go on without the files as in ADR 0045. A paired device can only go on without them.
    - **After going on without the files** what was saved is still there, and *Disk Use* says so. When the person has moved
      the folder that is at the path now, the chat offers the way back again. Open: a button that does this, or that
      brings the saved state back beside it.
    - The copies of point 16 are made again. The setup command runs with the first message after it.

### Agents and devices

21. **An agent can ask for one for a session it starts**: `worktree` in the settings of `lotsman_session_start`, `true` or with
    a `branch` and a `from`; `cwd` says which repository. The rules of a start stay (ADR 0021, 0023): folders that need the
    person's yes are judged by that `cwd`. The answer names the path and the branch.
    - Judged with it are the whole checkout and the repository's git folder. A folder can be a small part of a checkout, and
      its `.git` can lead anywhere. The worktree is made only from the repository that was judged; on a card that waits for a
      yes, one outside the folder is named. As with every start, this asks only where *Ask before a session is started* is on
      (ADR 0021).
    - `from` is `HEAD` of that folder, a branch, a remote's branch, a tag or a commit, and none of git's expressions. Without
      it: the default branch as last fetched. Without `cwd` it is refused, so that nobody guesses the repository.
    - A taken name, an unknown `from` and a nearly full disk are answers to the agent before anything is made.
    - When the start waits for the person, or takes long, the answer comes before the worktree is there. Then
      `lotsman_sessions_list` names path and branch.
    - The checkout runs the filters the repository's own configuration names, as `git worktree add` does.
22. **It cannot remove or restore one.** Ending its own sub-session leads to the removal a day later. An ended session takes no
    more messages from the agent that ended it, so only the person's brings the folder back. One archived without being ended
    is brought back by a message of the agent that started it, since that is its own. A message from an agent to somebody else's session whose folder was put away
    is refused. No tool answers the question about ignored files.
23. **Agents are told to prefer this** to `git worktree add` when a sub-session changes files. It is advice: a repository's own
    rules win, and worktrees agents make by themselves stay possible and stay under ADR 0057.
24. **On another device**, the device that runs the session makes, saves and restores. A paired device that may archive or
    delete there (the right `start`) sees the same words and may answer the question, as it may delete.
    - New Chat there has the same switch, with what that device answers: the default branch, its last fetch, whether a setup
      command runs, and whether the folder goes with the archive. What cannot be made is said in the same words, and folder,
      branch and message are kept.
    - **A device only asks.** What it sends names a session, or for a start the folder and a branch. No operation takes a
      path to remove or to save. The rights each needs:

      | Asked over the link | Right |
      |---|---|
      | what the switch would do for a folder (`worktree.look`) | `view` and `start` |
      | a start with a worktree | `view` and `start`; the person's one-time yes to a start without the right does not cover it |
      | bring back, make again, go on without the files | `start`, as for a message |
      | what became of an archived chat's folder, the answer about ignored files, a delete and its question | `start`, as for the archive |

    - **An older Lotsman there** does not answer the question, so there is no switch. A start says back that it knows about the
      worktree; if it does not, the chat is given up before a message is sent, and never runs in the folder itself.
    - The other device does not hear where the repository's git folder is, nor which setup command runs, and cannot skip it.
      What each device writes to its log names no folder, repository or branch of the other.
    - Open: an agent cannot ask for a worktree on another device (`worktree` with `device` is refused), and the choice made
      from another device is not remembered.
25. **A folder that somebody removed**, by hand or with git, is not one that was put away. The chat and *Disk Use* say that it
    was removed, not by Lotsman, and that nothing was saved. Nothing else is removed because of it, and a message does not bring
    it back by itself: changes may be lost, and the person should read that first.
    - It is noticed within seconds, also while the chat's agent rests in the folder. An agent at work is left alone until its turn
      is over. No message goes to an agent whose folder is gone, and that agent ends before the folder is made again.
    - ***Make the Folder Again*** makes the same path on its branch, with what was committed. Where git still has its record of
      the worktree, what was staged comes back too. It is made beside the path and moved there when it is whole.
    - It never makes or moves a branch. When the branch is gone or checked out elsewhere, the repository is not where it was, or
      something else is at the path, the chat says so and nothing is made. Going on without the files stays possible.
    - A folder moved with `git worktree move` is left where it is, and the chat says that.
    - **One that is only half gone is left as it is**, and says that it cannot be told apart from somebody else's.
    - Open: naming the place of a repository that was moved, as point 20 has it for a saved folder. Moving it back works.

### With the rest of Lotsman

- **Temporary folder** (ADR 0057 point 18): separate, by its own rule, a day after the end.
- **Disk space**: when it is very low, an agent's start with a worktree is refused with that reason, and the person is warned.
- **After a restart** the folder is there and the session goes on in it. If somebody removed it meanwhile, the first button
  of ADR 0045 makes the worktree again from its branch instead of an empty folder (point 25).
- **Another account, a rewind**: nothing changes. **Starting over**: the fresh session takes the folder over.
- **Moving to another device**: the folder does not travel, git does that (ADR 0040). Here it is put away as in point 11.
- **Another Lotsman** on the device has its own notes. A folder without a note here is never touched.
- **Submodules**: a worktree *of* one works like any other (measured). A worktree *with* submodules checked out stays.
- **Flatpak**: git and the setup command run on the host. **macOS and Windows**: making, saving and restoring need only git.
  Removing by itself needs `/proc` to see programs, so there the person presses *Remove Now*. All three are assumed, not
  tested.

### What this changes in other records

- **ADR 0057 and the guardrail** say that a worktree goes only after a yes in a dialog, and never by force. That stays true for
  every worktree Lotsman did not make. For its own, the archive is the yes, and what is not committed is in the
  bundle first.
- **ADR 0045** says that Lotsman runs no git and makes no worktree again. For its own it now does.
- **ADR 0055**: the note and the bundle are among what a delete takes.

## Order of work

Each is useful by itself; nothing is removed by itself before slice 5.

1. **The switch in New Chat**: folder, branch, note, mark and lock, from the default branch as last fetched. *Disk Use* shows
   whose they are and removes them after a yes under the rules it has.
2. **For sub-sessions**: `worktree` in `lotsman_session_start`, and the advice.
3. **Ready to work**: fetching, `.worktreeinclude`, the setup command.
4. **Save and restore by hand**: *Remove Now* in *Disk Use*, and the way back with a button in the chat.
5. **With the archive**, a message that brings the folder back by itself, the end of a sub-session, a move and a delete; the
   question about ignored files; a setting to turn it off.
6. **On paired devices**, and a folder that somebody removed.

All six are built.

## Consequences

- Archiving frees the space of a worktree with its dependencies. Coming back costs the checkout and the setup command.
- What a session never committed is now in a file beside the transcripts, and in the same backup. It can hold a secret
  from an untracked file. Repository and remote never see it.
- A bundle builds on the default branch. If that is rewritten and collected, the bundle can only be used with a
  repository that still has the commit.
- A long-lived branch far away from the default branch makes a large bundle, and can reach the limit.
- **What agents keep by the folder's path**, measured by what reached the model in a session in the repository and in one in
  a worktree of it elsewhere (`scripts/probes/acp-worktree.mjs`; Claude Code through its adapter 0.119.2, opencode 2.6.7,
  Pi through pi-acp 0.0.36):

  | In the worktree | Claude Code | opencode | Pi |
  |---|---|---|---|
  | rules in git (`CLAUDE.md`, `AGENTS.md`) | yes | yes | yes |
  | rules in the folders above the repository | **no** | **no** | **no** |
  | MCP servers from the project's file in git | yes | yes | **no** |
  | `CLAUDE.local.md`, ignored by git | **no** | | |
  | `.claude/settings.local.json` of the main checkout | yes | | |
  | the agent's memory of the project | yes | | |
  | MCP servers a person added for this path only | yes | | |
  | `.pi/` in git, trusted for the main checkout | | | **no** |

  - Claude Code looks up the main checkout by itself. By its documentation an "always allow" given in a worktree is kept there
    too and holds for all worktrees.
  - Pi keeps trust by path, and the closest folder above counts. Nothing trusts the new folder, so its project settings and
    servers stay out until the person trusts it there. Lotsman does not do that for them.
  - The rules above the repository are what point 7 tells the agent about. `CLAUDE.local.md` is one for `.worktreeinclude`
    (point 16).
  - Lotsman's list of an agent's own servers goes by the path, so in a worktree it lacks the ones Claude Code has for the main
    checkout only. What is switched off stays off: that goes by name.
- A new branch per chat: they add up, since only unused ones are removed.
- A program that names a file in the folder only when it needs it is not seen (as in ADR 0057). Its next access fails.
- **Measured** with a prototype, git 2.56, ext4, through Lotsman's own runner on GJS. The computer was busy (load about 33 on
  20 cores), so an idle one is faster. Synthetic repository: 80,000 files, 1.1 GB, one run each.

  | | Time | Main loop waited at most |
  |---|---|---|
  | make the worktree | 8.5 s | 38 ms |
  | save, nothing changed | 1.4 s | 16 ms |
  | save, 500 files changed and 200 untracked | 2.2 s | 27 ms |
  | save, with a 300 MB random file as well | 30 s | 24 ms |
  | delete the folder | 2.4 s | 35 ms |
  | restore, without the large file | 10.4 s | 15 ms |

  With the code of slice 4, on a repository of the same number and size of files (load about 12): saving and removing took
  5.5 s with nothing changed and 9.3 s with 700 files, bringing back 3.5 s. The main loop waited 12 ms at most, and in one
  run 1.3 s; why is not known. Where a repository converts line ends, every file is read twice, which took 4 s more per
  look.
- **Checked** with the prototype in repositories made for it: every file but the ignored one came back byte for byte, and the
  index was the same, after the branch was deleted and all loose objects were collected. That covered staged and later
  changed files, deletions, links, the executable bit, CRLF, odd and non-UTF-8 names, hidden marks, a file turned into a
  folder, a detached HEAD, a split index, SHA-256 and LFS without a server. Hooks, signing, a file system monitor and a
  required filter on a changed file, all made to fail, were set, and none of them ran. One mark differs: a file added with `git add -N` comes back
  as an empty staged file with its content as a change.
- **Not measured**: a real large project, a slow disk, a phone, a remote that asks for a password, and the look for programs in this place.
  The limits (an hour, 200 MB, 15 minutes, 1000 files) are chosen, not measured.
