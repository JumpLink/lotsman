# 56. Several accounts for one agent

- Status: **Accepted** ([#491](https://github.com/JumpLink/lotsman/issues/491))
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0038](0038-the-persons-own-agents-first.md) (the person's own agents),
  [ADR 0040](0040-continuing-a-session-on-another-device.md) (moving a session),
  [ADR 0046](0046-asking-for-the-allowance.md) (allowances)

## Context

A person can have two subscriptions for the same agent, a private one and one from work. Claude Code keeps
everything of a login in one folder and finds it through `CLAUDE_CONFIG_DIR`, so two logins live side by side
in two folders. Lotsman knew an agent by its id and its copy (`host` or `bundled`), and always started it on
the one folder.

## Decision

1. **An account is a third part of the agent reference**, beside the id and the copy: `{ id, source, account }`.
   The launcher id stays `claude`, so everything that asks "is this Claude Code" stays true. A made-up
   launcher per account (`claude-work`) would have needed every such place to learn about it.
2. **The settings hold a name and a folder, never a credential**:

   ```json
   "agentAccounts": { "claude": [{ "id": "work", "name": "Work", "folder": "~/.claude-work" }] }
   ```

   The folder is absolute or starts with `~/`. Lotsman does not look into it for a login. Only an agent whose
   folder can be moved by one variable can have accounts (`FOLDER_ENV`), today Claude Code.
3. **The first account is the agent as it is**: no entry, no variable, no field in the record. `default` is
   its reserved name where a start has to say it.
4. **A record stores the account's id** (`agentAccount`), and the folder is looked up in the settings at each
   start. A record comes from other devices and from older files; it must not bring a folder of its own.
5. **Fail closed.** When the account is not in the settings, or its folder is gone, nothing starts and a
   sentence says which. Falling back to the first account would send the conversation, and its cost, to
   another subscription. The same goes for a session taken over from a device: without that account here, the
   move is refused.
6. **Each account is an entry of its own in the agent list**: `Claude Code`, `Claude Code · Work`. The new
   chat card needs no second row, and a person with one account sees no difference.
   `lotsman_session_start` takes `account` beside `agent`. A start that names none, on the same agent, stays
   on the account of the session that asks. A start without a session behind it uses the first.
7. **What is remembered per login is kept per account**: rate limits, reported allowances and the options
   an agent last offered, under `claude@work` (`agentKey`). The new chat card may show the first account's
   options until the new one has answered. The session tools never do: the agent's own permission mode is
   one of these options and decides whether the person is asked about a start.
8. **What Lotsman runs by itself stays on the first account**: the memory assistant, tasks and the probe of an
   agent's options. Naming a session runs on the account of that session.

## Consequences

- The list of accounts and the folder of each are read when they are needed (point 22).
- A Lotsman from before this field refuses a settings file that has it. The window and `lotsman listen` have
  to be updated together.
- A device with an older Lotsman does not know `agentAccount` and starts a session moved there on its first
  account.
- Two accounts share no settings, skills or servers of the agent unless the person links them.

## Amendment, 2026-12-23: a session goes on with another account

A weekly allowance ends in the middle of work. The conversation is in the folder of the account that is used
up, so the other account could only start from nothing.

9. **Only a choice moves a session, never a rule.** A person makes it in the chat, beside model and effort, or
   with one press in the banner of the used-up limit. The place of the choice says what happens: the
   conversation is copied to that account's folder and goes to the provider under that account. The banner
   offers an account seen with some allowance left, then one nobody knows about and says so, never one known to be used up.
   After the banner's press the agent is told to go on. The refused message is in its own conversation already
   and is not sent twice. The menu moves and sends nothing.
10. **Nothing is interrupted without a word.** While a turn runs or a question is open, the move is refused. While a
    script or a subagent runs in the background, the chat names it and asks whether it may end; without a person
    to ask, the move is refused. A watcher may never end, and a used-up account cannot be left while one waits. The
    agent hears with its next message what ended. A message sent during the move waits for it and goes to the account the session ends up on.
11. **The order is what keeps it safe** (`AgentSession.changeAccount`): the agent ends, because it writes to the
    file until it has, and so do the programs it started (Claude Code is a child of its adapter), so the move
    waits for those too; the file is copied; an agent on the new account loads it; only then does the record
    change. When any step fails, the new agent ends first, both folders are put back, and the session is on its
    old account. After a crash in between the record still names the old one. `hosted-turns.json` and
    `interrupted.json` hold session ids only, and the account comes from the record, so they need no change.
12. **The file is filtered as for another device** ([ADR 0040](0040-continuing-a-session-on-another-device.md)):
    Claude Code writes the account and organisation of the login into it. Turns a reset dropped stay behind. What
    Claude Code wrote about the refusal stays behind too, because the key that hides it from the model does.
    How large a chat may be is said in points 23 and 24.
    A file that changes while it is read is read again once it was left alone for a moment, five times at most;
    only then is the move refused.
13. **The old file stays.** It is the unfiltered original and the way back when loading fails, Claude Code clears
    old files by itself, and tool results the conversation points at lie beside it. On a later move back it is an
    older copy like any other. Deleting the session deletes it on every account
    ([ADR 0055](0055-archiving-and-deleting-sessions.md)).
14. **A copy that is there already is set aside, never written over.** One that only holds what the session has
    had is removed once the session is loaded. One with messages of its own (a script that copies between the
    folders, a session gone on with outside Lotsman) is kept under a name Claude Code does not read, and the chat
    says where. So is one that begins earlier than the file that is moved: after a cut (point 24) it is the only
    file with the older part. Accounts whose `projects` folder is one by a link need no copy.
15. **Several at once.** After a move off a used-up account, a dialog names the other chats that stopped at the
    same limit and offers to take them along. They start a few at a time, as after a restart
    ([ADR 0045](0045-interrupted-sessions-go-on.md)); the ones that could not move are counted.
16. **`lotsman_session_account {id, account}`** moves a session below the caller, checked as a start on that
    account in the same folder. Where a start would ask the person first, it refuses and leaves the move to them.
    It sends nothing. A paired device cannot move a session: a folder of this machine is chosen at this machine.

**A gap this uncovered.** The filter of ADR 0040 left out lines in the middle of the chain of messages and did not
join the ends. Claude Code got over it, but a reset after one move and then a second move lost everything before
the first. The chain is now joined, and a file moved by an older Lotsman is mended when it is read.

**Not carried along:** the transcripts of the agent's own subagents. The result each one returned is in the
conversation; writing to one of them again needs the account it ran on.

## Amendment, 2026-12-24: what is left on each account

17. **The usage sheet lists every account of the agent**, the chat's own first. The line above the composer keeps
    showing what the chat's agent said live (ADR 0017). A window may have heard nothing of the other account, so
    with more than one account the sheet draws the remembered figures (ADR 0046) and says from when they are when
    that is more than five minutes ago. A window that has reset since is left out. With one account nothing
    changes. The accounts in the chat options name the limit nearest its end.

18. **Preferences → Accounts lists, adds, renames and removes them** (`core/account-edit.ts`). It writes the same
    name and folder a person can write into `settings.json`. A new folder is made for its owner only (`0700`). One
    that is another account's, a parent of the home folder, or holds files that are not Claude Code's is refused.
19. **Signing in is the agent's own login** ([ADR 0031](0031-sign-in-through-the-agents-own-login.md)):
    `claude auth login` on that folder, with no input or output of Lotsman's. Whether somebody is signed in is what
    `claude auth status` answers with its exit code; its output has the address in it and is not read. It is asked
    when the page opens. After a login the remembered allowance of the account is dropped, and chats on it that do
    nothing load their agent again.
20. **Removing takes an account off the list and touches nothing else.** The folder stays with the login and the
    conversations. The question before it says how many chats are on the account: they can be read, and point 5
    holds for them. An agent that still runs on it gets no more messages either, because the account is looked up
    for every turn. Such a chat goes on when the folder is added again.
21. **An id never comes to another login.** Sessions name an account by its id. A new account of the same name in
    another folder gets another id (`work-2`), as long as a session has the old one. A folder that holds a
    conversation of such a session is the same login, so it gets its old id back and the sessions go on.
22. **The list is read when it is needed.** The window looks it up for each new chat, and a change in Preferences
    reaches the chats that are open. `lotsman listen` has always read the settings at each start, so a paired device
    and a session tool see a new account at once.

## Amendment, 2026-12-27: very large chats

A chat of 806 MB could not be moved: the cap of 256 MB was compared with the size of the file. Most of such a file is
not the conversation (second copies of tool results, API requests, attachments). About 268 MB of it was, and only a
small part of that came after the last compactions.

23. **What counts is what is copied.** The file is read line by line, in two passes (`ClaudeFile`): the first keeps of
    each line its ids and its size, the second writes the lines that go. The size of the file does not matter, and
    memory holds the index and one line at a time.
24. **Above 64 MB the oldest parts stay behind**, cut at a compaction. The newest sections that fit go, and always
    everything from the last compaction on; that last part alone may be 256 MB, and above that the sentence says to
    send `/compact` first. Only a compaction the conversation goes through counts, found by walking up from the
    message the agent goes on from: after a reset to before a compaction, that one is on a dropped branch. The
    messages a compaction kept word for word stand before its marker, and they come along.
    - *The agent loses nothing.* What was before a compaction reaches the model as the summary only. The chain ends at
      the marker, whose `logicalParentUuid` is set to `null`, as in a chat that began there.
    - *The person loses nothing from view.* The chat shows Lotsman's own transcript, not what the agent replays. A
      reset to a message before the last compaction was not possible before the move either. The chat says in one
      sentence that the agent's copy begins at an earlier summary.
25. **The main loop keeps its turn.** The process that copies hosts all sessions and draws the window, so the work runs
    in slices of 8 ms with a timer between them. A child process would have kept the memory apart, but it would have
    needed a program of its own in every package, and a way to end it with the window. Closing the chat or opening
    another in it calls the copy off. The order of point 11 is the same.
26. **A copy has its name only when it is whole.** It is written as `<id>.jsonl.moving`, which no agent reads, and
    renamed at the end. A crash leaves that name; the next move writes over it, and deleting the session removes it.
    Before writing, the free space of the disk is asked, and 64 MB more than the copy needs has to be free.

Measured on GJS with a made-up file of 758 MB, 95,000 lines and 75 compactions, in the disk cache:

| | time | longest wait of the main loop | peak memory | copied |
| --- | --- | --- | --- | --- |
| before, without its cap | 6.5 s | 6.5 s | 3.0 GB | 338 MB |
| now | 6.3 s | 33 ms | 420 MB | 61 MB |

**A gap this uncovered.** The filter dropped `compactMetadata`, the only place that says which messages a compaction
kept word for word. After every move, to an account or a device, the agent had the summary without them. The part
of it that names messages now crosses, limited to messages that cross too: Claude Code ignores the whole list when one
is missing.

**Another device gets no cut.** It uses the same reading, and its 64 MiB count what is sent. A cut would leave the
older part only on the device the chat left, and the transfer has no field to say so. Such a chat is refused with a
sentence.

Checked with the reader of the Claude Agent SDK 0.3.355 and the replay of `claude-agent-acp` 0.119.2 on synthetic files:
whole and cut files give the same messages. Not checked with a running Claude Code.
