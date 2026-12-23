# 54. Updating the agents, not only their adapters

- Status: **Accepted**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0006](0006-per-user-agent-install.md), [ADR 0038](0038-the-persons-own-agents-first.md)
  (the adapter update this replaces), [#433](https://github.com/JumpLink/lotsman/issues/433),
  [#388](https://github.com/JumpLink/lotsman/issues/388)

## Context

ADR 0038 offers an update for the two npm adapters. The agents themselves (Claude Code, OpenCode, Pi) were
left to the person. Offering those too is harder than one more `npm install`:

- **One program, several installers.** Each agent has its own installer and is also on npm, in Homebrew and
  in distribution packages. Which command is right depends on who put it there.
- **npm's `latest` is not the truth for a program npm did not install.** OpenCode 2 comes from its own
  installer or as `@opencode/cli`; the older package `opencode-ai` still answers 1.19.6. Compared with that,
  an installed 2.6.1 would be "updated" to a downgrade, or never be offered anything.
- **`claude` on PATH is not what a chat runs.** The adapter carries its own Claude Code inside its SDK.
- **No updater can only look.** `claude update`, `opencode upgrade` and `pi update` all install at once.

## Decision

1. **Agent and adapter are one list** (`KNOWN_PROGRAMS`), and each entry is judged by how it was installed
   (`classifyInstall`, from the path, what the path resolves to, and the package behind it):

   | Installed by | Newest version asked of | Update | Way back |
   | --- | --- | --- | --- |
   | Claude Code's installer | `downloads.claude.ai`, channel `latest` | `claude update` | `claude install <old>` |
   | OpenCode's installer | `opencode.ai/update/api` | `opencode upgrade <new>` | `opencode upgrade <old>` |
   | Pi's installer | `pi.dev/api/latest-version` | `pi update --self` | none |
   | npm | the installed package, in the person's registry | the agent's own updater, else `npm install --global --prefix <its prefix>` | npm, pinned |
   | pnpm, Volta | the same | `pnpm add --global`, `volta install`, pinned | the same, pinned |
   | distribution, Homebrew, Nix, Flatpak, bundled, unknown | nobody | none; the row says who updates it | – |

   The agent's own updater comes first because it knows its own layout and channel. npm gets the prefix the
   program lies in, so a second Node cannot catch the update.
2. **Never a downgrade.** There is an offer only when both versions can be read and the new one is higher by
   semver. The command is pinned to the version shown wherever the updater takes one.
3. **An update is believed when the program answers**, not when the installer exits with 0. The version is
   read again, then a throwaway process does `initialize`. For Pi it also asks for an empty session, because
   `pi-acp` answers `initialize` without ever starting `pi`. `claude` alone is only asked for its version:
   no chat starts it. No prompt is sent.
4. **A new version that does not answer is said so, with the way back** where the installer has one. The way
   back is checked the same way and is never taken without its own yes, not even with `--yes`. (Measured:
   the old `claude` running `install <old>` exits 0 and leaves the new version active; the new one does it.)
5. **Claude is told apart plainly.** The page, the question and the CLI say that chats in Lotsman run the
   copy inside the adapter, with its version, and that updating Claude Code changes only the terminal. The
   new chat card offers only what a chat would notice, so it never offers `claude`.
6. **One place to look, one dialog.** *Agents and updates* is a page behind a row on the Agent page of
   Preferences, not a tab: the switcher is full at 360 px. The card, the page and `lotsman agents` read the
   same list, and the window runs one update at a time.
7. **The command runs behind `CommandRunner`**, one method. An installer that needs no npm
   (`@gjsify/install`, #433 stage 2) takes that place later.

Only package names, and the request itself, leave the machine: the three services are asked for their newest
version without naming the one installed. The answers are kept for a day in the same cache file as before.
How the last update of each program went is kept in `agent-updates.json` in the state directory: time,
outcome, two versions.

## Decision, part 2: by itself

8. **Three choices, and *Tell me* is the default** (`agentUpdates` in the settings: `off`, `tell`, `auto`;
   the page, or `lotsman agents --updates <choice>`). Looking costs one question a day and changes nothing.
   Replacing somebody's programs is for them to turn on. *Off* asks nobody until *Check now*.
9. **Choosing *By itself* is the standing yes** that ADR 0038 asks for before anything is installed. It
   covers the programs in `KNOWN_PROGRAMS`, each from the source of its own installation (the table above),
   and nothing else: no agent is installed that was not there, none changes its installer, and Lotsman
    gives agents no tool that turns it on.
10. **Only where an exact version can be installed and taken back.** Reported and left to the button or to
    whoever installed it: Claude Code (it updates itself), Pi's own installer (always the newest, no way
    back), Volta (no age limit), pnpm (it ignores one before 10.16), and everything somebody else installed (distribution, Homebrew, Nix,
    Flatpak, bundled).
11. **A release has to be 24 hours old.** Broken and hijacked releases are usually noticed and withdrawn
    within hours. A longer wait would hold back the fixes that follow a release: OpenCode and the Claude
    adapter release every day or two, sometimes twice a day. So the *newest release that is old enough* is
    taken, not the newest one if it happens to be. The times come from the npm registry, for OpenCode's own
    installer from the package its service names (`@opencode/cli`). The list is asked for again right before
    installing: what it no longer holds is not installed, and neither is anything when it does not answer.
    The age counts for the whole dependency tree (`npm --before`), and packages run no install script, except
    those that need one to fetch their program. Where the person's npm settings have an age rule of their
    own (`before`, `min-release-age`), Lotsman's would replace it, so those updates stay with the button.
12. **One Lotsman at a time.** The window and `lotsman listen` run the same loop. A lock in
    `~/.local/state/lotsman/agent-updates/` holds for every update, those with the button too. The directory
    is in the home and not in the profile's state, because a development copy and a Flatpak have a state of
    their own and the same agents. A holder that died is recognised by its process number and start time.
13. **Only while the agent rests.** Every Lotsman writes there which agents work in it: a turn, a start, a
    probe. An update waits until nobody used the agent for five minutes, and looks again once it has the
    lock. An agent that starts while its program is being replaced waits for the end. Idle chats keep their
    process and get the *Restart agent* notice.
14. **At a quiet moment:** not on a metered connection or without one, not below 30 % battery, not while
    memory is short (`roomForSession`); one program after the other, each at most once a day.
15. **The agent has to work before and after.** One that does not answer *before* is left alone, since a
    missing `pi`, for example, would look like the fault of `pi-acp`'s update. One that does not answer
    *after* goes back to the version before, at once and without a question: that is part of the yes.
16. **A version is tried once**, however it ended and whoever tried it (`tried.json`, written before the
    installer starts). Only a later release is a new try. That also keeps a version away that the person
    went back from. If Lotsman ended in the middle of an update, the next look checks what is there, and
    takes it back if it does not work and point 10 allows it; otherwise it says so.
17. **One quiet line** says what was updated, with versions, on a banner in the window until it is read.
    When something went wrong, `lotsman listen` also sends it as a notification. Each is told once.

## Consequences

- Nothing runs without a yes: the button's, or the standing one of *By itself*.
- An agent that runs in a terminal, outside Lotsman, is not seen, and neither is one in a Lotsman older than
  this. Its program may be replaced under it, as its own updater would do.
- A failure that has nothing to do with the version, such as a full disk, uses up the try for that version.
  The button still installs it.
- A version that answers and works badly is not noticed. The button installs the next one, and the page
  offers the way back only for one that does not answer.
- Three more addresses are asked, at most once a day and only for an agent installed that way. If one of
  them changes, that agent loses its offer and nothing else.
- Claude Code updates itself, unless the person turned that off; Lotsman says so and does not read that
  setting. The offer stays, for whoever wants it now.
- Running chats keep the process they started with. After an update an idle chat gets the *Restart agent*
  notice of ADR 0038, now for the agent's own program too.
- Closing the window does not end a running installer: cut off half-way it could leave no agent at all.
- **Measured for part 2**, in throwaway homes: OpenCode's installer and the Claude adapter updated and
  checked, a broken `pi-acp` from a local registry taken back, npm 11 refusing what is too young.
- **Not measured:** Pi's own installer, pnpm and Volta with a real agent, and all of it inside a Flatpak.
