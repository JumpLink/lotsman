# Plan: Lotsman becomes Leinenlos

Decision and reasons: [ADR 0064](../adr/0064-lotsman-becomes-leinenlos.md). Nothing here has started, and the plan is not
approved; only the name is chosen (2 January 2027, before it was "Ahoi"). Line numbers are those of `82c67fc9`. **How** says what happens to the name:

- **new**: replaced, nothing reads the old one
- **both**: Leinenlos writes the new one and still reads the old one
- **stays**: kept on purpose

1121 files have the name in 8809 lines (998 and 8121 on 30 December). Most of it is text; the tables list what something depends on.

## What carries the name

### App, desktop, system

| What | Where | How | What comes along, what breaks |
|---|---|---|---|
| App id, also the D-Bus name | `app/src/core/build-profile.ts:16`, `gjsify.flatpak` in `package.json`, `gjsify.ship` in `app/package.json` | new | Two apps for the desktop: portals ask again, notification settings and shortcuts start anew |
| D-Bus actions `hold`, `hold-cancel` | [power-key-hold.md](../voice/power-key-hold.md) | new | A key handler outside this repository names the id |
| Desktop entry, metainfo, icons, manifest | `data/`, `eu.jumplink.Lotsman.json`, `scripts/install-packaging.sh` | new | `<provides>` and `<replaces>` get **three** old ids; `scripts/check-metainfo.mjs` knows one, and Lotse is missing today |
| systemd user unit | `data/lotsman-listen.service`, [server.md](../server.md) | new | Written by the person, so replaced by the person. Leinenlos touches no unit |
| Agents' scopes and slice | `packages/core/src/agents/scope.ts:49`, `app/src/core/session-scopes.ts:14` | both | Memory limits are computed at each start, nothing to move. Readers must know old scopes: `processor/use.ts:115`, `disk/session-folders.ts:111`, `disk/old-files.ts:305` |
| What counts as a leftover process | `packages/core/src/memory/leftovers.ts:43` | both | Protects processes called `lotsman*`. With only the new name a Lotsman still running could be offered for ending |
| Runtime folder: host address, memory claims | `app/src/core/session-host.ts:134`, `memory-watch.ts:114` | new | Gone with the process |
| Scopes of pages: `lotsman-page-…`, `lotsman-page-guard-…` | `packages/page/src/page-process.ts:118`, in the slice above | new | Nothing looks for them by name; a page ends with its window |
| The app's tools for an agent outside the Flatpak | `packages/core/src/agents/flatpak-self.ts` | new | `flatpak run` with the id from `/.flatpak-info`, so it follows the manifest. `scripts/check-flatpak.sh` names the id and the command |
| Own GSettings schema, URL scheme | none | – | Pairing codes are `gjsify-peer:`, a scheme of gjsify's |

### Files

Names from the code. Nobody has to open them to move them.

| What | Where | How | What comes along |
|---|---|---|---|
| Config: `settings.json` (accounts, servers, memory choices), `users.json`, `profiles.json`, `tasks/` | `app/src/core/paths.ts:56` | moved whole | Also where new chats start (`startFolder`, ADR 0068) and who listens and speaks (ADR 0069): values without the name. A task's text may name the old folder. The move lists such files, by name only |
| Data: `sessions.d/` with the archive, `sessions.json`, `notices.json`, `agents/`, `agent-binaries/` | `paths.ts:37`, `packages/core/src/agents/isolation.ts:47`, `install.ts:39` | moved one by one | Sessions with the pages agents made, archive, favourites (`favouriteAt` in the record, ADR 0067), the bundled agent's logins |
| `worktrees/`, `worktrees.d/`, `main/` in data | `paths.ts:106`, `app/src/core/main-session.ts:167` | **stays** | Absolute paths in git, in records and at the agents. New ones under `leinenlos` |
| State: `devices/`, `unsent.json`, `questions.json`, `interrupted.json`, `hosted-turns.json`, `auto-archive.json` (when each chat was last wanted, ADR 0067), `settings-copy.json` (the way back after copied settings, ADR 0070), inboxes, logs | `paths.ts:155`, `devices-state.ts:49`, `unsent-store.ts:17` | moved whole | Paired devices, relay key, drafts, unfinished work, seven days of *Undo*. **The present migration leaves all of this behind** |
| `agent-updates/` in the default profile's state, shared by all copies | `app/src/core/update-lock.ts:30` | both | Two locks while one profile is still Lotsman: Leinenlos updates no agent by itself until then |
| Cache: offered options, versions | `paths.ts:78` | new | Made again |
| Session temp folders | `paths.ts:92`, notes in state `session-tmp/` | both | Old ones run out a day after the session, as today. **The name counts here**: a program puts sockets below, and the folder's path may have 76 bytes ([ADR 0057](../adr/0057-disk-space-and-what-agents-leave.md)). "leinenlos" takes two more than "lotsman". The longest possible one goes from 70 to 72, so it still fits |
| Voice models | gjsify's shared model cache ([packaging.md](../packaging.md)) | – | Does not carry the name |
| `-devel` folders | `build-profile.ts:38` | the same | `migrate.ts:89` skips this profile; the new move must not |
| In a Flatpak | `~/.var/app/<app id>/` | moved | The new app can see the old one's folder with `--filesystem=host` (looked at with Flatpak 1.18.6; writing not tried) |
| System servers `/etc/xdg/lotsman/mcp-servers.json` | `app/src/core/global-mcp.ts:417` | both | Belongs to a distribution |
| An embedder's look at the person's accounts | `packages/widget/src/embedded-chat.ts:88` | both | Reads `~/.config/lotsman/settings.json` of **this** app; without the new path it finds no accounts |

### Sign-ins

| What | Where | How | What comes along |
|---|---|---|---|
| Keyring schemas `…McpSecret`, `…SpeechKey` | `app/src/frontends/gui/mcp-keyring.ts:14`, `speech-keyring.ts:29` | both | The second holds the keys of elbic, Mistral and ElevenLabs (ADR 0069) and, for seven days after a copy, the replaced ones in slots `undo:<service>` (ADR 0070); the first does the same with headers, `undo:<header>`. **Every** slot needs the fallback. A miss looks under the old schema and stores what it finds under the new one. Attributes stay. The old entry stays for the way back, but *remove* clears both |
| OAuth client id `https://jumplink.github.io/lotsman/oauth/client.json` | `app/src/core/mcp-oauth.ts:20`, `data/oauth-client.json` | both | A token remembers the client it was issued to (`:341`), so old ones renew as long as the old document is there. New sign-ins use the new address. `scripts/check-site.mjs` and `deploy-site.yml` compare the one document with the published one; they must then check both |
| Redirect addresses `127.0.0.1:47831` to `47835` | `mcp-oauth.ts:23` | – | No name in them |
| Agents' own logins | the agents' folders | – | Untouched |

### Agents, tools, protocols

| What | Where | How | Note |
|---|---|---|---|
| MCP server `lotsman` | `app/src/core/own-mcp.ts:28`, `cli/mcp.ts:31`, `packages/core/src/composer-menu.ts:27`, `global-mcp.ts:86`, `pi-extension/extension.ts:220` | new | Both names stay reserved |
| **A session's list of servers**, `SessionRecord.mcp` | `packages/session/src/model.ts:402`, `cleanMcp` | both | It names what is **on**. Read without translating `lotsman`, every chat with such a list loses the session tools, without a word. Also for records from another device |
| Tools `lotsman_*` | `app/src/frontends/cli/tools.ts:39` | new | An alias would not help, agents call what is listed. The first message after the change names the new ones. "Always" rules of an agent for `mcp__lotsman__…` no longer match, so it asks |
| ACP client name, MCP client names | `packages/acp/src/gate.ts:33`, `packages/core/src/mcp/client.ts:196`, `connect-server.ts:26`, `mcp-oauth.ts:116` | new | |
| The names of the lines Lotsman writes into a chat: `[Lotsman] …` | written in `mcp-reach.ts:88`, `folder-proposal.ts:104`, recognised in `session-desk.ts:541` | both | Transcripts keep the old ones. With only the new name they would be shown as the person's own words. `[Note from Lotsman, …]` is only written |
| Copying settings between devices, `copy.offer` and its relatives | `packages/core/src/questions/copy-link.ts` | – | Neutral names, and it goes over the channel below. The MCP servers that travel are the person's own. Which of them an agent starts with (`agentMcp`) does not travel yet; when it does, the receiver has to translate `lotsman` |
| `_meta.lotsman` | `packages/acp/src/steering.ts:71`, `packages/core/src/agents/claude-background.ts:63` | new | Written and read by the same copy |
| Pi extension: `lotsman-pi`, `LOTSMAN_MCP_SERVERS` | `packages/core/src/agents/pi.ts:27`, `own-mcp-files.ts:229` | both | Installed by the person, so it can be older than the app: set both variables, know both names |
| Id between devices | `packages/core/src/devices.ts:20` | **stays** | `@gjsify/peer` puts it into the path `/gjsify-peer/1/<app>`, both pairing MACs and the beacon's signature. An old and a new version go on talking, on the LAN and through the relay. The relay itself knows no app; calls have neutral names |
| Variables `LOTSMAN_*` | `packages/core/src/env.ts:14` | both | About ten are read past `envKnob`, among them `LOTSMAN_PROFILE` (`build-profile.ts:57`), `LOTSMAN_CWD` (`gui/main.ts:444`), `LOTSMAN_PRIEL` (`priel-prefix.ts:35`), `LOTSMAN_DEVICE_GRANTS` (`device-mcp/src/main.ts:57`). Tokens and relay variables live in one process tree: new |

### Git

There are no git hooks of Lotsman's; worktrees are made with hooks off (ADR 0060, point 6).

| What | Where | How | Note |
|---|---|---|---|
| Mark `lotsman` in git's folder of a worktree | `app/src/core/own-folders.ts:195`, `:244`, `:265`, `folder-keeper.ts:682`, `packages/core/src/disk/lost-folder.ts:41`, `saved-folder.ts:55` | both | Unknown mark: the worktree is nobody's and stays for ever |
| `refs/lotsman/saved` in a bundle | `packages/core/src/disk/saved-folder.ts:19` | both | Unknown ref: a saved chat's folder does not come back. Read as long as bundles exist |
| Branch `lotsman/<id>` | `packages/core/src/disk/own-folder.ts:103`, compared in `own-folders.ts:662`, `folder-keeper.ts:817` | both | Existing branches keep their name, they may be pushed |

### Code, packages, web

| What | Where | How | Note |
|---|---|---|---|
| Scope `@lotsman/*`, workspace `lotsman-cli`, lock file, Flatpak sources | every `package.json` | new | `@lotsman/device-mcp` and `@lotsman/page` (new since 0.12.0) were never published, both are `private` |
| Exported names (`LotsmanChat`, `lotsmanPathsUnder`, `LotsmanPaths`), GTypes, CSS classes `lotsman-*` | `packages/*/src`, `packages/widget/src/css.ts` | new | Breaking for embedders, once, with the new package |
| Gettext domains `eu.jumplink.Lotsman`, `lotsman`, `lotsman-device-mcp` | `app/src/i18n.ts:12`, `packages/core/src/i18n.ts:28`, `packages/device-mcp/src/i18n.ts:10`, two `.blp`, `dev/i18n.sh` | new | Embedders name the `.mo` file after it (`examples/embed/package.json`) |
| Programs `lotsman`, `lotsman-app`, and the page viewer `lotsman-page-viewer.gjs.mjs` | `app/package.json`, `app/src/core/own-mcp.ts:54`, `answer-dialog.ts:47`, `gui/pages.ts:37`, the Flatpak block in `package.json` | new | The CLI and the viewer are found by name beside the window's program. A viewer under the old name: every page says that the program is missing |
| Packages: `.deb`, `.rpm`, AppImage, macOS, Windows, Flatpak | `.github/workflows/release.yml:547` | new | `gjsify ship` derives the Windows upgrade code from the app id, and no field for "replaces" was found in it |
| GitHub repository | `JumpLink/lotsman` | new | Web, git and API addresses redirect, **the project site does not** ([GitHub](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository)). Never create a new `lotsman` there: that ends the redirects |
| Website `jumplink.eu/lotsman` | `gjsify.site`, [deploy-site.yml](../../.github/workflows/deploy-site.yml) | new | The user site's repository can serve `/lotsman/`: a page pointing to `/leinenlos/`, and the old OAuth document byte for byte. It must be the file itself, not a redirect: the server compares the address it fetched with the client id ([draft, section 4.1](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-client-id-metadata-document)) |
| Trusted Publishing | npmjs.com, [releasing.md](../releasing.md) | new | npm wants the repository in `package.json` to match exactly ([npm](https://docs.npmjs.com/trusted-publishers)) |

## How an install changes over

1. The person ends Lotsman and, where there is one, `lotsman-listen`. Running turns are on record as after any quit.
2. Leinenlos starts (window, `leinenlos listen` or any command that needs the data) and looks at the old folders of its profile. If a
   Lotsman holds `host/host.lock` or `devices/node.lock`, or its app id is on the bus, it says what to end, and ends.
3. It writes a journal, moves each folder or entry with one `rename(2)`, and leaves `moved-to-leinenlos.json` in the old state
   folder. If one step fails it takes the earlier ones back and says why. After a crash the next start goes on from the
   journal or takes it back.
4. If a folder `leinenlos` with data exists already, nothing is moved and nothing is started: a person decides.
5. *Continue All* is offered for the sessions that were cut off, for a day (ADR 0045). Their worktrees are where they were.

A folder pinned by `LOTSMAN_DATA_DIR` or its relatives is used where it is.

**Not to use for it: `lotsman_restart` and *Restart now*.** They start the program that is running (`self-control.ts`), so
an old development bundle would come back. The first start of Leinenlos is always made by the person.

**The way back**: end Leinenlos, `leinenlos move --back`, start the last Lotsman. That works because Leinenlos's first release changes no
format, and because the last Lotsman reads the new marks, refs and server name. What was written in between comes along.
This holds until a later release changes a format, and that release has to say so.

**An old Lotsman started by mistake** finds `moved-to-leinenlos.json` and ends with one sentence. Versions before the last one do
not know the file and would begin empty beside it. They do no harm to the moved data.

## Embedders

Known: the tax app (as looked at on 30 December). A search on GitHub found no other public `package.json` that uses the packages.

- It depends on `@lotsman/{core,session,widget}` `^0.7.0`, which for a 0.x version means 0.7 only. Five minor versions lie
  between that and 0.12, and it pins another gjsify. **First the update to the last Lotsman packages, then the rename**: two
  changes in that repository, each tested alone.
- The name is in 28 files there. Besides imports: the rule that finds AI code (`app/dev/check-ai-boundary.js:34`) matches
  `^@lotsman\/` and **would silently match nothing**, so it must know the new scope in the same change; also
  `licenses.acknowledged.json` and `ai-boundary.allow.json`.
- Its setting `aiEngine: 'lotsman'` (`user-settings.ts:85`) is stored on people's computers. Read it, write `leinenlos`.
- Its data is under a folder of its own (`assistant-agent`), so nothing moves.
- **Deprecation notes** on every version: "Renamed to @leinenlos/core". Installing still works.
- **Packages that only pass on the new ones are not worth it.** `^0.7.0` would not even take them, GTypes and CSS classes
  change anyway, and they would have to be published for years.

## Is the name free

**No registered mark was found for software, but a piece of software has the name already.** Everything here was looked up on
2027-01-02, reading only. It replaces the earlier short look, which said that there were no marks: there are. **This is no legal advice.**

### What speaks against it, the riskiest first

1. **[leinenlos.app](https://leinenlos.app/) is an app called "Leinenlos.APP"**: a route planner for sailing and motor boats with live
   map, log book, community, several plans and a support address. The domain is registered since 2026-08-03; its website says that the first test phase
   is being prepared. Same word, same kind of goods (classes 9 and 42), same country, and older than our use. No mark of it was
   found in the registers searched, but in Germany a name can be protected by use alone (§ 5 MarkenG). Whether that is so here, and
   whether a boat planner and an assistant are too close, is a question for a lawyer. Without a lawyer: people will mix the two
   up in search engines and app stores, and `leinenlos.app` will never be ours.
2. **The mark ["Leinen los"](https://register.dpma.de/DPMAregister/marke/register/3020171089728/DE)**, classes 16, 18 and 41, among them electronic
   publications and online videos that cannot be downloaded. Registered, a word with a picture, protected until 30 September 2027. Not software, but the nearest of the marks.
3. **Apps next to it**: "[Leinen los: SBF See & Binnen](https://apps.apple.com/de/app/id6825727292)" (boat licence, November 2026) and
   "[Leinelos](https://apps.apple.com/de/app/id6816214601)" (dog camera, October 2026).
4. **It is an everyday phrase.** Many dog schools, dog sitters, boat hirers, a cruise agency, an excursion boat company in Linz and a PR agency in Vienna use it. Nobody will
   find us by the word alone, and a mark of our own would protect little beyond software.

### Registers of marks

| Where | What was really searched | Result |
|---|---|---|
| [DPMAregister](https://register.dpma.de/), with its data of **Union marks and international marks** | The register's own simple search: `leinenlos`, `*leinenlos*`, `leinenlos?`, `leinen los`, `leinen-los`, `leinen*`, `leinelos`, `leine los`, `lienenlos`, `leinnenlos`, `lainenlos`. Control: `ahoi` gives 187 | 10 entries, all German, below. None in class 9 or 42. `leinen*` has 82 hits, mostly cloth and dog goods; no living German one of them is in class 9 or 42, and no Union or international mark has both words. Nothing for the misspellings |
| USPTO, [trademark search](https://tmsearch.uspto.gov/) | The address its page asks: `leinenlos`, `leinen los`, close spellings, `leinen*`. Control: `ahoy` gives 138 | None. `leinen*` has 45, all but two are the beer Leinenkugel; the others are for textiles and clothing |
| [EUIPO eSearch](https://euipo.europa.eu/eSearch/) | **Not searched**: it cuts the connection | Union marks only through DPMAregister |
| [TMview](https://www.tmdn.org/tmview/) | **Not searched**: "Request Rejected". So no national marks of Austria, Switzerland and the others | – |
| [WIPO Global Brand Database](https://branddb.wipo.int/) | **Not searched**: a test against robots stands before it. International marks only as far as DPMAregister has them | – |

The Beifahrer browser is not allowed on these sites, so they were not opened there. Before anything is filed a person should search "Leinenlos"
and "Leinen los" in TMview, classes 9 and 42; it takes five minutes.

| German mark | For | Classes | Status | Owner |
|---|---|---|---|---|
| [302017108972.8](https://register.dpma.de/DPMAregister/marke/register/3020171089728/DE) "Leinen los" | print, bags, publishing | 16, 18, 41 | **registered**, until 2027-09-30 | a partnership (GbR) |
| [302018237783.5](https://register.dpma.de/DPMAregister/marke/register/3020182377835/DE) "Leinenlos" | jewellery, dog leads | 14, 18 | **registered**, until 2028-12-11 | a private person |
| [302020002969.4](https://register.dpma.de/DPMAregister/marke/register/3020200029694/DE) "leinenlos" | dog training and care | 41, 43, 44 | **registered**, until 2030-02-11 | a private person |
| [30557624.0](https://register.dpma.de/DPMAregister/marke/register/305576240/DE) "LEINEN LOS KREUZFAHRTEN" | travel, advertising | 35, 39, 43 | **registered**, until 2035-09-30 | a private person |
| [302011039285.4](https://register.dpma.de/DPMAregister/marke/register/3020110392854/DE) "Leinen los" | theatre, advertising | 35, 41 | deleted 2022 | a private person |
| [302015206758.7](https://register.dpma.de/DPMAregister/marke/register/3020152067587/DE) "Leinen los" | education | 41, 44, 45 | deleted 2026 | a private person |
| [302014036756.4](https://register.dpma.de/DPMAregister/marke/register/3020140367564/DE) "Leinenlos", a word mark | transport, animal training | 39, 41 | gone, file destroyed | not shown any more |
| [39509316.3](https://register.dpma.de/DPMAregister/marke/register/395093163/DE) | condoms | 10 | gone, file destroyed | a GmbH |
| [39920560.8](https://register.dpma.de/DPMAregister/marke/register/399205608/DE) "Leinen los zur Formel 1" | not looked at | – | gone, file destroyed | not looked at |
| [302016213548.8](https://register.dpma.de/DPMAregister/marke/register/3020162135488/DE) | dog food | 31 | never registered | not looked at |

The four living ones are words with a picture; the names of private owners are in the register and not repeated here.

### Names to register, and software

| Where | Result |
|---|---|
| npm | package [`leinenlos`](https://registry.npmjs.org/leinenlos) is not there, nor `leinen-los`. **Scope `@leinenlos`**: "Scope not found", the answer for names nobody has (`@lotsman` and `@ahoi` answer differently). Certain only when it is made |
| crates.io, PyPI | `leinenlos`, `leinen-los` and `leinelos` are not there |
| Flathub, Snap, AUR, Homebrew, Repology | nothing under the name |
| GitHub | no user or organisation `leinenlos`, `JumpLink/leinenlos` is free. No repository called `leinenlos`, two small `leinen-los`, one of them a boat licence trainer |
| App stores | Apple (Germany, USA): the two above. Google Play: no app of that name on the first page. Microsoft Store: **not searched** |
| Companies | web search only, **no company register was asked** |
| Media | the ZDF series "[Anker auf und Leinen los!](https://de.wikipedia.org/wiki/Anker_auf_und_Leinen_los!)" (1968). Book and magazine titles were not searched |

| Domain (DNS and RDAP or whois) | |
|---|---|
| `leinenlos.dev` | **free** |
| `leinenlos.app` | taken, the boat app |
| `leinenlos.de` | taken, leads to a cruise website |
| `leinenlos.eu`, `.org` | taken, no website of a project there |
| `leinenlos.com` | taken since 2002, empty; runs until August 2027 |
| `leinenlos.net` | taken, a group of a social organisation in Bonn |
| `leinen-los.eu`, `.app`, `.dev` | free. `leinen-los.de`, `.com`, `.net`, `.org` are taken |

### What people hear

Our own judgement, nobody was asked. An English speaker does not know how to read it: "LINE-en-loss" is the likely guess, "LAY-nen" or "LEE-nen" are
others, and the German is "LINE-en-lohs". The ending looks like *loss* and like the *Los* of Los Angeles; the start looks like *linen*, in the USA like
Leinenkugel. It is hard to spell after hearing it once. Nothing rude was found in it. Germans hear two things: "cast off", which fits the helm in the icon, and
**"without a leash"**, which is what most of the hits above mean. For a program whose point is that an agent asks first, that second one deserves a thought.

## What to reserve, in which order, at what cost

**Nothing of this was done.** Each line needs the person's own yes. Prices were read on 2027-01-02.

| # | What | Cost | Worth it for a free project? | What becomes public |
|---|---|---|---|---|
| 0 | Decide about leinenlos.app. Perhaps an hour with a trade mark lawyer, perhaps a message to its maker | the lawyer's fee, not looked up | **Yes, before all the rest.** Everything below is lost if the name has to go | a message tells them about us |
| 1 | Domain `leinenlos.dev` | about €17 a year ([INWX](https://www.inwx.de/de/dev-domain): €16.60, at the moment €12.00 for the first; what the second year costs there was not shown, [OVH](https://www.ovhcloud.com/en-ie/domains/tld/dev/) takes €15.49 plus tax) | Optional, but it is the one free thing here that somebody else could take. The site works without it, under `jumplink.eu/leinenlos` | that the name is registered, and since when. Ask the registrar whether the owner is shown |
| 2 | GitHub repository `JumpLink/leinenlos` | free | **Nothing to reserve**: nobody else can take a name in that account. It comes with step 12 | with step 12: everything |
| 3 | GitHub organisation `leinenlos` | free | Can wait or stay away. The project stays at `JumpLink` | an empty organisation with the name |
| 4 | npm organisation `leinenlos`, for the scope | free for public packages ([npm](https://docs.npmjs.com/creating-an-organization)) | **Yes, shortly before step 13.** npm's rules want names used at once and forbid [packages that only hold a name](https://docs.npmjs.com/policies/disputes/), so no empty ones | the name of the organisation; with the first publish the packages, for good |
| 5 | crates.io, PyPI, Flathub, Snap | free | **No.** Nothing of ours would be there, and holding a name is unwelcome or not possible | – |
| 6 | German mark, classes 9 and 42 | **€290** online, up to three classes in it ([DPMA](https://www.dpma.de/service/gebuehren/marken/index.html)); after ten years €750 | **Can wait**, and not before line 0. It protects only the name. The office does [not check older marks](https://www.dpma.de/docs/formulare/marken/w7731.pdf); their owners can object for three months after the registration is published | **the application at once**, in DPMAregister: the name, the goods, the applicant with name and town. The maker of the boat app can find it |
| 7 | Union mark, classes 9 and 42 | **€900** online: €850 and €50 for the second class ([EUIPO](https://www.euipo.europa.eu/en/trade-marks/before-applying/fees-payments), [Annex I of the regulation](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32017R1001)) | **No, not for a free project.** One older right in one country can bring it down. Within six months after line 6 it can still take over that date | the same, across the EU |

The EUIPO's fee page gave an automated request no text; its numbers are from a search engine's copy of it and agree with the regulation. The EU pays small companies
back a part of such fees (SME Fund, 75 % and at most €700 in 2026), if it is approved **before** filing; nothing was found about 2027.

So with a yes to line 0: the domain on the same day, npm when the packages are ready, a mark only if the app grows or somebody else begins to use the name.
Money until the release: about €17.

## Order of work

Each step is one pull request. `main` builds and passes after each. "Usual checks" are type check, format, both test
runs, schema and `packaging:validate`.

Lotsman 0.12.0 came out on 31 December 2026 without steps 1 to 4, so it is **not** the last one. Since then favourites and the
archive that fills by itself, the change of a chat's folder, hosted speech and copied settings have come in.

**All of that, and what is still being built, goes out first as the last Lotsman release (0.13.0, or a later one; the number is
only a name here)**, for three reasons: there is a good version to go
back to, that version can carry steps 1 to 4, and a fault after the rename is then a fault of the rename.

### Before the last Lotsman release

| # | Step | Checked by |
|---|---|---|
| 0 | **Person:** decides about [leinenlos.app](#is-the-name-free), which has the same name; scope and the three names that stay (ADR 0064, points 2 and 6) are agreed | ADR 0064 is Accepted |
| 1 | The names in one place per package (app id, folder, programs, server, tool prefix, scope prefix, mark, ref), values unchanged. A script lists literals outside it, with an allow list | usual checks; the script in CI; bundles behave the same |
| 2 | Read both names: `envKnob` for **every** variable, server name in records and settings, marks, refs, scopes, leftover processes, Pi's variables, `[Lotsman]` lines, every slot of both keyrings. Writes stay old | a test per row that says "both", with synthetic files of both names; a bundle with the new ref is restored |
| 3 | Lotsman ends with a sentence when it finds `moved-to-leinenlos.json`: window, `listen`, every command, `lotsman mcp` | a test per entry; a headless start |
| 4 | Lotse as a third old id in the metainfo; the notes of 0.3.0 say again what they said; the notes of 0.13.0 announce the name and say how the change goes | `packaging:validate`, `site:build` |
| 5 | **Release Lotsman 0.13.0** as in [releasing.md](../releasing.md). **Person:** the tag, and Lotsman restarted on every device. A few days of use. Fixes from here on come from a branch `lotsman-0.13` | the release run; every device reports 0.13.0 |

### The rename

From step 8 to 13 `main` is not released.

| # | Step | Checked by |
|---|---|---|
| 6 | The move and its way back, as `app/src/core/move-in.ts` and a command, not called by any start. `adoptLegacyDir` is not used: it moves two of three folders and starts empty when one is taken | synthetic homes, both profiles and a Flatpak layout: nothing lost, modes kept, there and back is identical; stopped after each single step; a held lock; a `leinenlos` that exists; a pinned folder; another file system |
| 7 | Worktrees, `main` and temp folders under two roots | own-folder and folder-keeper tests with one of each; `scripts/probes/own-folder-listen.mjs` |
| 8 | Packages to the new scope: a script, and a commit that is only its output | running the script on the parent gives the same tree; `examples/embed` from packed packages |
| 9 | Exported names, GTypes, CSS classes, gettext domains, file names, by the same script | the same; `check:blueprint`, `check:i18n`; screenshots before and after are equal |
| 10 | Text in the interface, `.po`, living documents, `AGENTS.md`. History stays (ADR 0064, point 7) | the script of step 1, whose allow list now is the list of old names; a person reads the German |
| 11 | **The switch**: the constants of step 1, manifest, desktop entry, icons, unit, workflows. The start calls the move. Agents are told the new tool names once | usual checks; `scripts/check-flatpak.sh`; a page opens, also in the Flatpak; 0.13.0 with synthetic sessions, a favourite, a worktree, a draft, a speech key and a paired stand-in, then Leinenlos on it, then back; **0.13.0 and Leinenlos paired: a question and a session across, on the LAN and through a relay** |
| 12 | **Person:** the user site serves `/lotsman/` with the page and the OAuth document (the project site covers it until then). Then the repository is renamed on GitHub, and right after it the change of addresses, site base and OAuth id is merged | the old document's address answers 200 with the same bytes and no redirect; `site:build`; an MCP sign-in from before is renewed, a new one works |
| 13 | **Person:** `npm login`, the free organisation `leinenlos` on npm, first publish of `acp`, `session`, `core` and `widget` by hand, then a Trusted Publisher for each, as in [releasing.md](../releasing.md). `page` and `device-mcp` only if they are to be published at all | the Release workflow with `npm` = `check` |

### Release and after

| # | Step | Checked by |
|---|---|---|
| 14 | **Leinenlos on the person's devices**, the development copy first, then a desktop, the phone, a server last. **Person** ends Lotsman, installs, starts, replaces the unit, key handlers and launchers, and removes the old package | sessions, archive, drafts, devices and MCP sign-ins are there; one worktree chat goes on; `leinenlos move --back` tried once with the development copy |
| 15 | **Release Leinenlos 0.14.0**, nothing but the rename. **Person:** the tag | the release run; installed from the published files beside a Lotsman |
| 16 | The tax app: update to 0.13, then the rename | its own checks, `check:ai` with a wrong import on purpose |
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
   one evening. A name that has to be given up for a trade mark after that costs a fifth rename. This is not far-fetched here: an app for boats already has the name.
