# 54. Updating the agents, not only their adapters

- Status: **Proposed**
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

## Consequences

- Nothing runs without a yes yet. A setting that lets Lotsman update by itself is the next step and gets its
  own section here.
- Three more addresses are asked, at most once a day and only for an agent installed that way. If one of
  them changes, that agent loses its offer and nothing else.
- Claude Code updates itself, unless the person turned that off; Lotsman says so and does not read that
  setting. The offer stays, for whoever wants it now.
- Running chats keep the process they started with. After an update an idle chat gets the *Restart agent*
  notice of ADR 0038, now for the agent's own program too.
- Closing the window does not end a running installer: cut off half-way it could leave no agent at all.
- **Not measured:** Pi's own installer, pnpm and Volta with a real agent, and all of it inside a Flatpak.
