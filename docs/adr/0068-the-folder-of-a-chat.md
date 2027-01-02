# 68. The folder of a chat: where it starts, and changing it later

- Status: **Accepted**
- Date: 2026-12-31
- Builds on: [0045](0045-interrupted-sessions-go-on.md) (a folder that is gone), [0056](0056-several-accounts-for-one-agent.md)
  (the order of a move), [0060](0060-a-working-folder-of-its-own.md) (worktrees of Lotsman's own)

## Context

A new chat started in the folder used last. That is easily overlooked: bookkeeping ran in the folder of a game, once
even in a worktree somebody's tool had made in a cache. A chat in the wrong folder could not leave it, unless the folder was gone.

## Decision

### Where a new chat starts

1. **One folder for all new chats, if the person wants that**: `startFolder` in `settings.json`. *Always Start Here* on the New
   Chat card sets it to the folder shown there, and *New chats start in* in Preferences names it or goes back to the folder used
   last, which stays the default. With one set, another folder for a single chat changes nothing for the next one.
   `LOTSMAN_CWD` and the dev hook still win; then the card has no such switch. While the folder is gone the older rule counts,
   and the setting stays.
2. **A linked git worktree is never the folder used last**, whoever made it: it belongs to one piece of work. The one before it
   stays, and one that an older version remembered is passed over. As the fixed folder a worktree is allowed, because
   somebody said so.
3. **The folder is the first thing on the card**, by its name with the path under it. It was the last row, under model, effort
   and permissions. There is no colour and no question.

### Changing it later

4. **"Change Folder…" in the menu of the open chat** offers the folders used before, no worktrees among them, and *Other Folder…*.
   The conversation stays. Nothing is sent; the agent hears of it with the next message (`folderNews`, `changed`): the new folder,
   the old one, and that nothing is lost.
5. **The order is that of an account change** (`AgentSession.changeFolder`): the agent ends, an agent in the new folder loads the
   session, and only then does the record change. Whatever fails, a crash included, leaves the chat where it was. A message
   sent meanwhile waits.
6. **Nothing is interrupted.** While a turn runs or a question is open the dialog says so and offers no folder. For work in the
   background it asks whether that may end, as an account change does.
7. **Where it cannot be, the same dialog says why.** That is an agent that does not load a session elsewhere (`loadsElsewhere`), and
   **a chat in a worktree of its own**: its work would stay behind where the chat no longer shows it. The main session works where
   it is and has no such entry, nor has a subagent.
8. **An "always" given in the chat ends with the move.** It was given for what a command does in the old folder.
9. **Only at this machine.** A paired device cannot move a chat, as it cannot pick another folder for one whose folder is gone.

### The agent may propose, the person decides

10. **`lotsman_ask_person` takes a `folder`**, with the reason as the question. A tool of its own would be a second text in
    every chat. The agent is told to use it when the task clearly belongs to another project, and that reading files
    elsewhere by absolute path needs no move.
11. **The card is in Lotsman's words**: the whole path, the agent's reason below it as the agent's, *Change Folder* and *Stay
    Here*. A link is shown as the folder it leads to, and a path with marks nobody sees is refused, also behind a link. **MCP servers
    that files in that folder start and the chat does not have are named**: a chat gets no server without the person's yes (ADR 0052).
    After the yes all of it is looked at again, because an answer may take hours; if the folder or those servers changed, the chat stays.
12. **Only *Change Folder* itself moves the chat.** Words typed instead are a no, and the agent gets them. A folder decides which
    rules and rights an agent reads, so this is no permission question: Auto, the agent's own mode and stored grants never see
    it. The person may answer on a paired device, as every question of ADR 0032.
13. **It is answered at once** ("asked"), as a request for a server is (ADR 0052), because a yes ends the agent that asked. After the
    yes a turn that still runs has five seconds to end and is then stopped. The decision goes to the chat as a message, and the
    agent goes on with the task without the person typing again; after a no it goes on where it is.
14. **Once per chat**, until its folder has changed. A stopped question counts too. Only a yes that could not be done may be
    asked again. Work in the background is ended only if the person says so in the dialog; answered from another device, the chat stays.
15. **Nobody is asked where it cannot be**: a folder that does not exist, an agent that cannot go on elsewhere, the main session, a
    chat in a worktree of its own, a folder inside another chat's worktree, or a chat no window shows. The agent is told why.

## Measured

`scripts/probes/acp-load-other-folder.mjs <agent> change`, with the old folder still there, against a local stand-in for the model:

| Agent | In the other folder |
| --- | --- |
| Claude Code (claude-agent-acp 0.120.1) | whole history; commands run in the new folder and its `CLAUDE.md` is read; the same after a new start, and back in the first folder |
| opencode 2.7.0 | refused: the session "does not belong to cwd" |
| Pi (pi-acp 0.0.36) | **no error, but it goes on in the old folder** |

- Pi shows why an answer without an error is not enough to call an agent able.
- Claude Code keeps one file per session, under the first folder it ran in, and finds it by the id. So there is nothing to copy, a
  restart finds it, and a move to another account ([ADR 0056](0056-several-accounts-for-one-agent.md)) looks in every folder already.

## Consequences

- What Claude Code keeps by folder (its memory of the project, servers added for one path, an "always allow" in
  `.claude/settings.local.json`) is that of the new folder.
- Relative paths from before the move mean the old folder. The agent is told.
- A Lotsman from before this refuses a settings file with `startFolder`, as with every new key.
- An older host does not know the call. The dialog says that Lotsman has to be restarted first.
- The card says which servers the files name when the person decides. Files that change afterwards count from the next start of the
  agent, as in every folder a chat is in: whoever can write them there needs no move for it.
- That a chat was asked is kept in memory only: after a restart of Lotsman its agent may propose once more.
- Open: changing the folder of a chat on a paired device.
