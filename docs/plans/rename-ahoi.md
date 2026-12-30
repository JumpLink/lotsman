# Plan: Lotsman becomes Ahoi

Decision and reasons: [ADR 0064](../adr/0064-lotsman-becomes-ahoi.md). Nothing here has started. Line numbers are those of
`6bef8578`. **How** says what happens to the name:

- **new**: replaced, nothing reads the old one
- **both**: Ahoi writes the new one and still reads the old one
- **stays**: kept on purpose

998 files have the name in 8121 lines. Most of it is text; the tables list what something depends on.

## What carries the name

### App, desktop, system

| What | Where | How | What comes along, what breaks |
|---|---|---|---|
| App id, also the D-Bus name | `app/src/core/build-profile.ts:16`, `gjsify.flatpak` in `package.json`, `gjsify.ship` in `app/package.json` | new | Two apps for the desktop: portals ask again, notification settings and shortcuts start anew |
| D-Bus actions `hold`, `hold-cancel` | [power-key-hold.md](../voice/power-key-hold.md) | new | A key handler outside this repository names the id |
| Desktop entry, metainfo, icons, manifest | `data/`, `eu.jumplink.Lotsman.json`, `scripts/install-packaging.sh` | new | `<provides>` and `<replaces>` get **three** old ids; `scripts/check-metainfo.mjs` knows one, and Lotse is missing today |
| systemd user unit | `data/lotsman-listen.service`, [server.md](../server.md) | new | Written by the person, so replaced by the person. Ahoi touches no unit |
| Agents' scopes and slice | `packages/core/src/agents/scope.ts:49`, `app/src/core/session-scopes.ts:14` | both | Memory limits are computed at each start, nothing to move. Readers must know old scopes: `processor/use.ts:115`, `disk/session-folders.ts:111`, `disk/old-files.ts:305` |
| What counts as a leftover process | `packages/core/src/memory/leftovers.ts:43` | both | Protects processes called `lotsman*`. With only the new name a Lotsman still running could be offered for ending |
| Runtime folder: host address, memory claims | `app/src/core/session-host.ts:131`, `memory-watch.ts:114` | new | Gone with the process |
| Own GSettings schema, URL scheme | none | – | Pairing codes are `gjsify-peer:`, a scheme of gjsify's |

### Files

Names from the code. Nobody has to open them to move them.

| What | Where | How | What comes along |
|---|---|---|---|
| Config: `settings.json` (accounts, servers, memory choices), `users.json`, `profiles.json`, `tasks/` | `app/src/core/paths.ts:56` | moved whole | A task's text may name the old folder. The move lists such files, by name only |
| Data: `sessions.d/` with the archive, `sessions.json`, `notices.json`, `agents/`, `agent-binaries/` | `paths.ts:37`, `packages/core/src/agents/isolation.ts:47`, `install.ts:39` | moved one by one | Sessions, archive, the bundled agent's logins |
| `worktrees/`, `worktrees.d/`, `main/` in data | `paths.ts:106`, `app/src/core/main-session.ts:167` | **stays** | Absolute paths in git, in records and at the agents. New ones under `ahoi` |
| State: `devices/`, `unsent.json`, `questions.json`, `interrupted.json`, `hosted-turns.json`, inboxes, logs | `paths.ts:155`, `devices-state.ts:49`, `unsent-store.ts:17` | moved whole | Paired devices, relay key, drafts, unfinished work. **The present migration leaves all of this behind** |
| `agent-updates/` in the default profile's state, shared by all copies | `app/src/core/update-lock.ts:30` | both | Two locks while one profile is still Lotsman: Ahoi updates no agent by itself until then |
| Cache: offered options, versions | `paths.ts:78` | new | Made again |
| Session temp folders | `paths.ts:92`, notes in state `session-tmp/` | both | Old ones run out a day after the session, as today |
| Voice models | gjsify's shared model cache ([packaging.md](../packaging.md)) | – | Does not carry the name |
| `-devel` folders | `build-profile.ts:38` | the same | `migrate.ts:89` skips this profile; the new move must not |
| In a Flatpak | `~/.var/app/<app id>/` | moved | The new app can see the old one's folder with `--filesystem=host` (looked at with Flatpak 1.18.6; writing not tried) |
| System servers `/etc/xdg/lotsman/mcp-servers.json` | `app/src/core/global-mcp.ts:417` | both | Belongs to a distribution |
| An embedder's look at the person's accounts | `packages/widget/src/embedded-chat.ts:87` | both | Reads `~/.config/lotsman/settings.json` of **this** app; without the new path it finds no accounts |

### Sign-ins

| What | Where | How | What comes along |
|---|---|---|---|
| Keyring schemas `…McpSecret`, `…SpeechKey` | `app/src/frontends/gui/mcp-keyring.ts:14`, `speech-keyring.ts:22` | both | A miss looks under the old schema and stores what it finds under the new one. Attributes stay. The old entry stays for the way back, but *remove* clears both |
| OAuth client id `https://jumplink.github.io/lotsman/oauth/client.json` | `app/src/core/mcp-oauth.ts:20`, `data/oauth-client.json` | both | A token remembers the client it was issued to (`:341`), so old ones renew as long as the old document is there. New sign-ins use the new address |
| Redirect addresses `127.0.0.1:47831` to `47835` | `mcp-oauth.ts:23` | – | No name in them |
| Agents' own logins | the agents' folders | – | Untouched |

### Agents, tools, protocols

| What | Where | How | Note |
|---|---|---|---|
| MCP server `lotsman` | `app/src/core/own-mcp.ts:26`, `cli/mcp.ts:31`, `packages/core/src/composer-menu.ts:27`, `global-mcp.ts:86`, `pi-extension/extension.ts:212` | new | Both names stay reserved |
| **A session's list of servers**, `SessionRecord.mcp` | `packages/session/src/model.ts:373`, `cleanMcp` | both | It names what is **on**. Read without translating `lotsman`, every chat with such a list loses the session tools, without a word. Also for records from another device |
| Tools `lotsman_*` | `app/src/frontends/cli/tools.ts:37` | new | An alias would not help, agents call what is listed. The first message after the change names the new ones. "Always" rules of an agent for `mcp__lotsman__…` no longer match, so it asks |
| ACP client name, MCP client names | `packages/acp/src/gate.ts:33`, `packages/core/src/mcp/client.ts:196`, `connect-server.ts:26`, `mcp-oauth.ts:116` | new | |
| `_meta.lotsman` | `packages/acp/src/steering.ts:71`, `packages/core/src/agents/claude-background.ts:63` | new | Written and read by the same copy |
| Pi extension: `lotsman-pi`, `LOTSMAN_MCP_SERVERS` | `packages/core/src/agents/pi.ts:26`, `own-mcp-files.ts:229` | both | Installed by the person, so it can be older than the app: set both variables, know both names |
| Id between devices | `packages/core/src/devices.ts:20` | **stays** | `@gjsify/peer` puts it into the path `/gjsify-peer/1/<app>`, both pairing MACs and the beacon's signature. An old and a new version go on talking, on the LAN and through the relay. The relay itself knows no app; calls have neutral names |
| Variables `LOTSMAN_*` | `packages/core/src/env.ts:14` | both | About ten are read past `envKnob`, among them `LOTSMAN_PROFILE` (`build-profile.ts:57`), `LOTSMAN_CWD` (`gui/main.ts:424`), `LOTSMAN_PRIEL` (`priel-prefix.ts:35`), `LOTSMAN_DEVICE_GRANTS` (`device-mcp/src/main.ts:57`). Tokens and relay variables live in one process tree: new |

### Git

There are no git hooks of Lotsman's; worktrees are made with hooks off (ADR 0060, point 6).

| What | Where | How | Note |
|---|---|---|---|
| Mark `lotsman` in git's folder of a worktree | `app/src/core/own-folders.ts:194`, `:243`, `:264`, `folder-keeper.ts:682`, `packages/core/src/disk/lost-folder.ts:41`, `saved-folder.ts:55` | both | Unknown mark: the worktree is nobody's and stays for ever |
| `refs/lotsman/saved` in a bundle | `packages/core/src/disk/saved-folder.ts:19` | both | Unknown ref: a saved chat's folder does not come back. Read as long as bundles exist |
| Branch `lotsman/<id>` | `packages/core/src/disk/own-folder.ts:103`, compared in `own-folders.ts:655`, `folder-keeper.ts:817` | both | Existing branches keep their name, they may be pushed |

### Code, packages, web

| What | Where | How | Note |
|---|---|---|---|
| Scope `@lotsman/*`, workspace `lotsman-cli`, lock file, Flatpak sources | every `package.json` | new | `@lotsman/device-mcp` was never published |
| Exported names (`LotsmanChat`, `lotsmanPathsUnder`, `LotsmanPaths`), GTypes, CSS classes `lotsman-*` | `packages/*/src`, `packages/widget/src/css.ts` | new | Breaking for embedders, once, with the new package |
| Gettext domains `eu.jumplink.Lotsman`, `lotsman`, `lotsman-device-mcp` | `app/src/i18n.ts:12`, `packages/core/src/i18n.ts:28`, `packages/device-mcp/src/i18n.ts:10`, two `.blp`, `dev/i18n.sh` | new | Embedders name the `.mo` file after it (`examples/embed/package.json`) |
| Programs `lotsman`, `lotsman-app` | `app/package.json`, `app/src/core/own-mcp.ts:52`, `answer-dialog.ts:47` | new | The CLI is found by its name beside the window's |
| Packages: `.deb`, `.rpm`, AppImage, macOS, Windows, Flatpak | `.github/workflows/release.yml:541` | new | `gjsify ship` derives the Windows upgrade code from the app id, and no field for "replaces" was found in it |
| GitHub repository | `JumpLink/lotsman` | new | Web, git and API addresses redirect, **the project site does not** ([GitHub](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository)). Never create a new `lotsman` there: that ends the redirects |
| Website `jumplink.eu/lotsman` | `gjsify.site`, [deploy-site.yml](../../.github/workflows/deploy-site.yml) | new | The user site's repository can serve `/lotsman/`: a page pointing to `/ahoi/`, and the old OAuth document byte for byte. It must be the file itself, not a redirect: the server compares the address it fetched with the client id ([draft, section 4.1](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document)) |
| Trusted Publishing | npmjs.com, [releasing.md](../releasing.md) | new | npm wants the repository in `package.json` to match exactly ([npm](https://docs.npmjs.com/trusted-publishers)) |

## How an install changes over

1. The person ends Lotsman and, where there is one, `lotsman-listen`. Running turns are on record as after any quit.
2. Ahoi starts (window, `ahoi listen` or any command that needs the data) and looks at the old folders of its profile. If a
   Lotsman holds `host/host.lock` or `devices/node.lock`, or its app id is on the bus, it says what to end, and ends.
3. It writes a journal, moves each folder or entry with one `rename(2)`, and leaves `moved-to-ahoi.json` in the old state
   folder. If one step fails it takes the earlier ones back and says why. After a crash the next start goes on from the
   journal or takes it back.
4. If a folder `ahoi` with data exists already, nothing is moved and nothing is started: a person decides.
5. *Continue All* is offered for the sessions that were cut off, for a day (ADR 0045). Their worktrees are where they were.

A folder pinned by `LOTSMAN_DATA_DIR` or its relatives is used where it is.

**Not to use for it: `lotsman_restart` and *Restart now*.** They start the program that is running (`self-control.ts`), so
an old development bundle would come back. The first start of Ahoi is always made by the person.

**The way back**: end Ahoi, `ahoi move --back`, start the last Lotsman. That works because Ahoi's first release changes no
format, and because the last Lotsman reads the new marks, refs and server name. What was written in between comes along.
This holds until a later release changes a format, and that release has to say so.

**An old Lotsman started by mistake** finds `moved-to-ahoi.json` and ends with one sentence. Versions before the last one do
not know the file and would begin empty beside it. They do no harm to the moved data.

## Embedders

Known: the tax app. A search on GitHub found no other public `package.json` that uses the packages.

- It depends on `@lotsman/{core,session,widget}` `^0.7.0`, which for a 0.x version means 0.7 only. Four minor versions lie
  between that and today, and it pins another gjsify. **First the update to the last Lotsman packages, then the rename**: two
  changes in that repository, each tested alone.
- The name is in 28 files there. Besides imports: the rule that finds AI code (`app/dev/check-ai-boundary.js:34`) matches
  `^@lotsman\/` and **would silently match nothing**, so it must know the new scope in the same change; also
  `licenses.acknowledged.json` and `ai-boundary.allow.json`.
- Its setting `aiEngine: 'lotsman'` (`user-settings.ts:85`) is stored on people's computers. Read it, write `ahoi`.
- Its data is under a folder of its own (`assistant-agent`), so nothing moves.
- **Deprecation notes** on every version: "Renamed to @jumplink/ahoi-core". Installing still works.
- **Packages that only pass on the new ones are not worth it.** `^0.7.0` would not even take them, GTypes and CSS classes
  change anyway, and they would have to be published for years.

## Is the name free

Looked up on 2026-12-30, reading only.

| Where | Result |
|---|---|
| npm package [`ahoi`](https://registry.npmjs.org/ahoi) | not there. [`ahoy`](https://www.npmjs.com/package/ahoy) is taken; whether npm refuses `ahoi` as too similar shows only when publishing. Not needed |
| npm scope `@ahoi` | **taken**: the registry knows it and lists no public package. For free names it answers "Scope not found", as for `@ahoi-app`. **Proposal: `@jumplink/ahoi-*`**, second choice `@ahoi-app/*` |
| Flathub | no app of that name. `eu.jumplink.Lotsman` is not there either |
| GitHub | `JumpLink/ahoi` is free. The user `ahoi` exists. About 180 repositories have it in their name, all small, for example [acheul/ahoi](https://github.com/acheul/ahoi) (Rust) |
| The command | no snap, no AUR or Homebrew package, nothing on Repology. [PyPI](https://pypi.org/project/ahoi/) and [crates.io](https://crates.io/crates/ahoi) have libraries. [`ahoy`](https://github.com/ahoy-cli/ahoy), a command runner, is one letter away |
| Apps | [AHOI by Adlershorst](https://apps.apple.com/app/id1459604442) (housing), [WFS Ahoi](https://apps.apple.com/de/app/wfs-ahoi/id1618949272) (boat tours). No AI assistant found |
| Software company | **AHOI was the open banking API of a Star Finanz company** in Germany, [merged into "wallis" in 2021](https://www.it-finanzmagazin.de/sparkassen-buendeln-api-entwicklung-in-sf-tochter-wallis-126608/). The closest case for classes 9 and 42: a mark may still be registered |
| Trade marks by web search | [editionAhoi](https://tmdb.eu/en/trademark/DPMA-3020230160578::editionahoi) (Germany, classes 14, 16, 20). [AHOY](https://trademarks.justia.com/977/88/ahoy-97788510.html) (USA, class 9, maritime software; status not looked up) |

**Not checked:** the registers themselves. TMview refused the automated request; DPMAregister, EUIPO eSearch, USPTO and the WIPO
database were not asked, nor company names, domains, Google Play or the Microsoft Store. No hit in a web search says little.
The person should search "AHOI" and "AHOY" in classes 9 and 42 in [DPMAregister](https://register.dpma.de/),
[TMview](https://www.tmdn.org/tmview/) and [EUIPO eSearch](https://euipo.europa.eu/eSearch/) before step 5. This is no legal advice.

## Order of work

Each step is one pull request. `main` builds and passes after each. "Usual checks" are type check, format, both test
runs, schema and `packaging:validate`.

**Everything unreleased goes out as the last Lotsman release (0.12.0) first**, for three reasons: there is a good version to go
back to, that version can carry steps 1 to 4, and a fault after the rename is then a fault of the rename.

### Before the last Lotsman release

| # | Step | Checked by |
|---|---|---|
| 0 | **Person:** name, scope and the three names that stay (ADR 0064, points 2 and 6) are agreed; trade marks are searched | ADR 0064 is Accepted |
| 1 | The names in one place per package (app id, folder, programs, server, tool prefix, scope prefix, mark, ref), values unchanged. A script lists literals outside it, with an allow list | usual checks; the script in CI; bundles behave the same |
| 2 | Read both names: `envKnob` for **every** variable, server name in records and settings, marks, refs, scopes, leftover processes, Pi's variables. Writes stay old | a test per row that says "both", with synthetic files of both names; a bundle with the new ref is restored |
| 3 | Lotsman ends with a sentence when it finds `moved-to-ahoi.json`: window, `listen`, every command, `lotsman mcp` | a test per entry; a headless start |
| 4 | Lotse as a third old id in the metainfo; the notes of 0.3.0 say again what they said; the notes of 0.12.0 announce the name and say how the change goes | `packaging:validate`, `site:build` |
| 5 | **Release Lotsman 0.12.0** as in [releasing.md](../releasing.md). **Person:** the tag, and Lotsman restarted on every device. A few days of use. Fixes from here on come from a branch `lotsman-0.12` | the release run; every device reports 0.12.0 |

### The rename

From step 8 to 13 `main` is not released.

| # | Step | Checked by |
|---|---|---|
| 6 | The move and its way back, as `app/src/core/move-in.ts` and a command, not called by any start. `adoptLegacyDir` is not used: it moves two of three folders and starts empty when one is taken | synthetic homes, both profiles and a Flatpak layout: nothing lost, modes kept, there and back is identical; stopped after each single step; a held lock; an `ahoi` that exists; a pinned folder; another file system |
| 7 | Worktrees, `main` and temp folders under two roots | own-folder and folder-keeper tests with one of each; `scripts/probes/own-folder-listen.mjs` |
| 8 | Packages to the new scope: a script, and a commit that is only its output | running the script on the parent gives the same tree; `examples/embed` from packed packages |
| 9 | Exported names, GTypes, CSS classes, gettext domains, file names, by the same script | the same; `check:blueprint`, `check:i18n`; screenshots before and after are equal |
| 10 | Text in the interface, `.po`, living documents, `AGENTS.md`. History stays (ADR 0064, point 7) | the script of step 1, whose allow list now is the list of old names; a person reads the German |
| 11 | **The switch**: the constants of step 1, manifest, desktop entry, icons, unit, workflows. The start calls the move. Agents are told the new tool names once | usual checks; `scripts/check-flatpak.sh`; 0.12.0 with synthetic sessions, a worktree, a draft and a paired stand-in, then Ahoi on it, then back; **0.12.0 and Ahoi paired: a question and a session across, on the LAN and through a relay** |
| 12 | **Person:** the user site serves `/lotsman/` with the page and the OAuth document (the project site covers it until then). Then the repository is renamed on GitHub, and right after it the change of addresses, site base and OAuth id is merged | the old document's address answers 200 with the same bytes and no redirect; `site:build`; an MCP sign-in from before is renewed, a new one works |
| 13 | **Person:** `npm login`, first publish of the five packages by hand, then a Trusted Publisher for each, as in [releasing.md](../releasing.md). `device-mcp` only if it is to be published at all | the Release workflow with `npm` = `check` |

### Release and after

| # | Step | Checked by |
|---|---|---|
| 14 | **Ahoi on the person's devices**, the development copy first, then a desktop, the phone, a server last. **Person** ends Lotsman, installs, starts, replaces the unit, key handlers and launchers, and removes the old package | sessions, archive, drafts, devices and MCP sign-ins are there; one worktree chat goes on; `ahoi move --back` tried once with the development copy |
| 15 | **Release Ahoi 0.13.0**, nothing but the rename. **Person:** the tag | the release run; installed from the published files beside a Lotsman |
| 16 | The tax app: update to 0.12, then the rename | its own checks, `check:ai` with a wrong import on purpose |
| 17 | **Person:** `npm deprecate` for all `@lotsman/*` versions, after step 16 | `npm view @lotsman/core deprecated` |
| 18 | The workspace around this repository: address of the submodule, documents, tasks and timers that call `lotsman` | a fresh clone |
| 19 | Not before two more minor releases: drop reading `LOTSMAN_*` and the keyring fallback. Marks, refs, the server name in records and the device id stay | release notes |

**The folder of the main checkout keeps its name for now.** Agents file their sessions by path, git's worktrees point into the
submodule's git folder, and Pi's extension is installed by path. Rename it when no session or worktree hangs on it, or never.

## Risks

1. **The state folder.** Paired devices, drafts and unfinished work are lost if somebody takes the old migration as a model,
   or if an old `listen` is still running and writes its folder anew. Hence the locks, the marker and all or nothing.
2. **Losses nobody notices.** The server list, the worktree marks and the bundles fail without an error. Hence step 2 comes
   first and has a test per row.
3. **What lies outside the code.** The site, the OAuth document and npm's trust hang on the repository's name and change in
   one evening. A name that has to be given up for a trade mark after that costs a fifth rename.
