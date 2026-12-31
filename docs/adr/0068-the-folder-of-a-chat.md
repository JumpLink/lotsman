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
- Open: changing the folder of a chat on a paired device.
