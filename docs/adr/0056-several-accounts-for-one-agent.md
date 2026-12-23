# 56. Several accounts for one agent

- Status: **Accepted** (slice 1 of [#491](https://github.com/JumpLink/lotsman/issues/491))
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

- The settings are read when the window opens, so a new account appears in the list after a restart. The folder
  of an account is read at each start.
- A Lotsman from before this field refuses a settings file that has it. The window and `lotsman listen` have
  to be updated together.
- A device with an older Lotsman does not know `agentAccount` and starts a session moved there on its first
  account.
- Two accounts share no settings, skills or servers of the agent unless the person links them.

## Later

Going on with a session on the other account; the allowance per account in the usage line, and the limit
banner offering the other account; adding an account in Preferences with the agent's own login.
