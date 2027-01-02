# 64. Lotsman becomes Leinenlos

- Status: **Proposed**
- Date: 2026-12-30, rewritten 2027-01-02 for the name Leinenlos
- Deciders: Pascal Garber
- Related: [plan](../plans/rename-leinenlos.md) (inventory, steps, name check), [ADR 0030](0030-devices.md) and
  [ADR 0059](0059-devices-over-the-internet.md) (devices), [ADR 0045](0045-interrupted-sessions-go-on.md) (sessions go on),
  [ADR 0060](0060-a-working-folder-of-its-own.md) (worktrees), [ADR 0027](0027-global-mcp-servers.md) (OAuth),
  [ADR 0012](0012-wake-word-and-hands-free-turns.md) (wake word)

## Context

"Lotsman" contains "man". The person wants another name and chose **Leinenlos** on 2 January 2027.
The first version of this record, never merged, had "Ahoi". **The name is chosen, the plan is not approved.** The app was called Kurier,
Lotse and Lotsman before. This is the last rename, so it has to be complete.

The rename to Lotsman (`0c18c22b`) replaced one word by the other everywhere. What it left behind:

- **Lotse was forgotten.** 0.3.0 to 0.5.0 were released as Lotse, with `eu.jumplink.Lotse`, folders `lotse` and
  `LOTSE_*`. `migrate.ts` moves only `kurier`, `envKnob` reads only `KURIER_*`, and the metainfo replaces only
  `eu.jumplink.Kurier`.
- **History was rewritten.** The notes of 0.3.0 now say "Kurier is now Lotsman". They said "lotse".
- **The state folder never moved.** `migratedPaths()` covers data and config. Paired devices, questions, unsent text and
  interrupted sessions are in the state folder. In November that was little; today it is what hurts most to lose.
- **The development profile is left out** of the move on purpose. It has sessions of its own that must come along now.

Since then the name has also got into places a search and replace breaks: git's folder of a worktree, saved bundles, the
pairing of devices, the address that identifies Lotsman to OAuth servers, and the list of servers in a session's record.

## Decision

1. **Leinenlos** is the name in the interface, in every language, in one word, never "Leinen los". `leinenlos` is the command, `leinenlos-app` the
   window's program, `eu.jumplink.Leinenlos` (and `.Devel`) the app id, `leinenlos` and `leinenlos-devel` the folders, `LEINENLOS_*` the
   variables, `leinenlos` the MCP server with tools `leinenlos_*`.
2. **The packages become `@leinenlos/acp`, `session`, `core`, `widget`, `page` and `device-mcp`.** For "Ahoi" the scope was
   taken; `@leinenlos` is not known to npm. It is better than `@jumplink/leinenlos-*`: only the scope changes, so a script can do it and an
   embedder's rule for `@lotsman/` stays one rule, and the names are shorter. It costs a free organisation, as `@lotsman` did.
   `@jumplink` would not save a later rename either, since the app's name would be in it too. It is the second choice, if the scope is gone by then.
3. **A last Lotsman release goes out first** (0.13.0 or later; 0.12.0 came out before any of this), with everything on `main` and with what makes the change reversible: it reads
   what Leinenlos writes, and it refuses to start on data that has moved. Leinenlos's first release then changes the name and
   nothing else, and no file format.
4. **The first start of Leinenlos moves the data, once, all of it or nothing.** It covers config, data and state, in both
   profiles. It does so only while no window and no `listen` of Lotsman runs on them; otherwise it says so and ends. It
   never starts empty beside data it did not move. `leinenlos move --back` undoes it without a window.
5. **Folders that agents work in stay where they are**: `worktrees`, `worktrees.d` and `main`. Their paths are in git, in
   the sessions and in the agents' own files. opencode and Pi refuse a session whose folder moved (ADR 0045). New ones are
   made under `leinenlos`. The old folder goes when the last of them is gone. A link from the old name to the new one is
   no way out: the proof of ownership (ADR 0060, point 9) compares real paths and would fail.
6. **Three old names stay on purpose**, each behind a constant that says why:
   - `eu.jumplink.Lotsman` as the **id between devices** (`DEVICES_APP_ID`). It is in the address of the channel, in the
     pairing proof and in the signed beacon. With another one an old and a new version do not find each other at all,
     and a device that is away could not be updated from here. Nobody sees it, except in the text of a pairing code.
   - **The old OAuth address** keeps answering, because tokens were issued to it. New sign-ins use a new one.
   - **What was written under the old name stays readable**: marks and bundles of worktrees, `lotsman` in a session's list
     of servers, the keyring entries, the `[Lotsman]` lines in chats, `LOTSMAN_*`.
7. **History is not rewritten.** Changelog, release notes, accepted ADRs, plans' logs and reviews keep the name of their
   time. The metainfo replaces Kurier, Lotse and Lotsman.
8. **No packages under the old scope that pass on the new ones.** The old ones get a deprecation note, as `@lotse/*` did.

## Consequences

- An open session does not run through the change. It ends as when quitting, is on record, and Leinenlos offers *Continue
  All* (ADR 0045). A server asks the paired devices (ADR 0058). An agent is told that its tools have new names.
- Agents ask again where the person had said "always" to a Lotsman tool. Those rules are the agent's; nothing
  carries them over.
- **The command gets longer**: `leinenlos` has nine letters, `lotsman` seven. Nothing else has that name. Who types it often makes an
  alias; a second, short command would be one more name to keep. Tool names stay below the 64 characters that model APIs allow
  (`mcp__leinenlos__leinenlos_session_account` has 41). Only the sessions' temp folders are near a limit, see the plan.
- The desktop sees a new app. Microphone and camera are asked for again, and shortcuts that name the app id must be changed.
- The packages do not replace each other: `.deb`, `.rpm`, `.msi` and the Flatpak file install beside the old app. Lotsman is
  on no store that could move people over (checked for Flathub). Until the old one is removed, point 3 keeps it off the data.
- In a Flatpak the keyring entries probably cannot be read under a new app id, so those sign-ins are made again (not
  measured).
- `KURIER_*` and the folder `kurier` are no longer read. Whoever has them starts the last Lotsman once.

## Rejected

- **Only the interface.** Cheap, but it leaves the old name in every folder, command and tool, and the next rename open.
- **Rename and new functions in one release.** Nobody could tell which of the two broke something.
- **Copying the data instead of moving it.** Two copies that both go on being written, and twice the space.
- **A device id that changes with a transition.** `@gjsify/peer` takes one id. Accepting two would be new code in the part that
  decides who gets in, for a name nobody sees. It can still be done once every device runs Leinenlos.

## Open

- **Another app has the name.** "Leinenlos.APP" plans trips for boats and was there first. Four German marks with the
  word are alive, none for software. See the [plan](../plans/rename-leinenlos.md#is-the-name-free). The person decides about this before step 1, perhaps with a lawyer.
- **"Leinenlos" as the wake word** instead of "Hey Computer" (ADR 0012). Three syllables and rare in talk, so it should start
  by mistake less often than "Ahoi". Against it: dog owners and sailors do say it, a recogniser may write "Leinen los", and English speakers will say it in several ways. To be
  measured with the bench of ADR 0012 and an hour of talk, also as "Hey Leinenlos". Nothing in this record depends on it.
