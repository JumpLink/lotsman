# Embedding a Lotsman chat in your GTK4 app

A step-by-step guide for a host application written in GJS (TypeScript or JavaScript) with GTK 4 and
libadwaita that wants an agent chat inside its own window. You get a transcript, a composer, tool cards,
an approval dialog and a provider login as **one widget**. You bring the window, a folder, your MCP
servers and your own rules.

Both packages are LGPL-3.0-or-later, so you may link them into an application under another licence;
changes to the packages themselves stay LGPL. Reference: [`@lotsman/core`](../packages/core/README.md),
[`@lotsman/widget`](../packages/widget/README.md). Why the line is drawn where it is:
[ADR 0001](adr/0001-lotsman-as-an-embeddable-widget.md).

The finished code of this guide is `app/tests/examples/embed.ts`; it is type-checked with the app, so
it matches the signatures.

## The short way

```ts
import type Adw from '@girs/adw-1';

import type { McpServer } from '@lotsman/core';
import { EmbeddedChat } from '@lotsman/widget';

export function embedChat(window: Adw.ApplicationWindow, dir: string): EmbeddedChat {
  const mcpServers: McpServer[] = [
    { name: 'my-tools', command: '/usr/bin/my-mcp-server', args: [], env: [] },
  ];

  const chat = new EmbeddedChat({
    // A folder of your app's own, only for this: conversations, a downloaded agent, the last choice.
    dir,
    // All an agent can use. The person is asked about each call, except of the tools named here.
    mcpServers,
    limits: { unasked: [{ kind: 'read' }] },
    // May only narrow: 'decline' refuses without asking, 'ask' asks the person.
    gate: (question) => (question.view.kind === 'delete' ? 'decline' : 'ask'),
    onNotice: (message) => console.log(`agent: ${message}`),
  });
  window.set_content(chat);

  // Hold the window until the agent's process is gone, then close for real.
  window.connect('close-request', () => {
    void chat.shutdown().finally(() => window.destroy());
    return true;
  });
  return chat;
}
```

`EmbeddedChat` does for your app what Lotsman's window does for itself
([ADR 0062](adr/0062-a-hosts-limits-for-every-agent.md)):

- **Which agent.** The person's own Claude Code, opencode or Pi where there is one, with the picker in a new chat when
  there are several, their accounts and their last choice. If one lacks only its adapter, the chat offers to install it.
- **No agent.** The chat takes the opencode you ship. If you ship none, one page with one button says what it downloads,
  how large it is and from where. In your Flatpak without access to the host, this is what everybody gets: add no
  permission for it.
- **A provider first.** Without a login opencode has only free models, and those do not answer an agent that is held to
  your tools. So the chat asks for a provider before the first message, and sends none to a free model. The person needs
  an account there. Only with `limits: 'none'` does the chat start with a free model, with a warning about it.
- **Limits.** Agents have your `mcpServers` and nothing else, and each call waits for your rules and the person. An
  agent that cannot be held to that is not offered, and the chat says why. Step 6 says what that covers. An app that
  wants agents with everything the person allowed them writes `limits: 'none'`.

`onChat` gives you the `LotsmanChat` for your menu, `chat.sessions` the stored conversations, and every option below
that is not about agents works here too. The numbered steps are for an app that wants to do a part itself with
`LotsmanChat`; steps 1, 5, 6, 8 and 9 hold for both.

## 1. Depend on the packages

```json
{ "dependencies": { "@lotsman/widget": "*", "@lotsman/core": "*", "@lotsman/session": "*" } }
```

`@lotsman/session` supplies `createSessionStore`, a small JSON store you may use or replace; the widget
only needs two callbacks (step 4). `@lotsman/acp` (the protocol layer) comes in transitively.

`@lotsman/widget` declares the `@girs/*` typings it imports (`gtk-4.0`, `adw-1`, `gdk-4.0`, `glib-2.0`,
`gobject-2.0`, `pango-1.0`) as **peer dependencies**: your app owns the one copy, so the widget's types
and yours are the same types. If you build against a **linked** checkout (`gjsify link`), also set
`"preserveSymlinks": true` in your `tsconfig.json` `compilerOptions`; without it TypeScript resolves the
linked package's imports from the checkout's own `node_modules` and sees a second copy of every `@girs/*`
package.

## 2. Give lotsman its own data directory

Lotsman writes inside **one directory you choose**. It never reads `HOME`, `XDG_*` or `LOTSMAN_*` for this:
the directory arrives as a `LotsmanPaths` value.

```ts
const paths = lotsmanPathsUnder(dataRoot); // <dataRoot>/data/…, <dataRoot>/config/…
```

| Field | Layout under `lotsmanPathsUnder(root)` |
|---|---|
| `dataDir` | `<root>/data` |
| `sessionsFile` | `<root>/data/sessions.json` — a marker; the conversations, with their full text, are in `sessions.d/` beside it |
| `noticesFile` | `<root>/data/notices.json` |
| `configDir`, `settingsFile` | `<root>/config`, `<root>/config/settings.json` — only if you use them |

Pick a place inside your app's own data directory, not a shared one. A **bundled** agent also keeps
its whole private state under `<dataDir>/agents/<id>/{home,config,data,state,cache}`: its `HOME` and
`XDG_*` point there, so it never reads or writes the person's own `~/.config`, `~/.claude` or login.
Moving `dataDir` moves all of it.

`lotsmanPaths()` (XDG plus `LOTSMAN_*` overrides) belongs to lotsman's app, not to the packages — build your
own value.

## 3. Choose the agent

`EmbeddedChat` does this step and the next by itself; without a widget of ours, `AgentSetup` in `@lotsman/core` has the same answers.

The widget needs an `AgentCommand`. Resolve it with core, which prefers the person's own install and falls back to the bundled copy (own config and login, set up by whoever ships the app) only where they have none ([ADR 0038](adr/0038-the-persons-own-agents-first.md)). An app that must never pick up a personal config passes the setting `{ id: 'opencode', source: 'bundled' }`:

```ts
const found = resolveDefault(gatherResolveContext(paths, false)); // null: nothing found
const empty = emptyStateView({ agent: found });
```

- `found.command` is what you pass as `agent`; `found.source` (`'host'` or `'bundled'`) is `agentSource`.
- To honour a saved preference, pass an `AgentChoice` as the second argument. The settings file is yours.
- To **bundle** an agent, ship the program the catalog names (`packages/core/data/bundled-agents.json`,
  `bundledProgram`). Lotsman's own Flatpak does this; for yours, see [Bundle the agent](#bundle-the-agent-flatpak).
- Inside a Flatpak, probing the person's own agent goes through the host; use the async
  `gatherResolveContextAsync(paths)` there so the window is not blocked.
- When nothing is found, `agent` must still be a command (`requireLauncher(DEFAULT_AGENT)`) and you pass
  `noAgent: empty` so Send is switched off with an explanation. Optionally pass `noAgentPage`, your own
  page, and call `chat.showNoAgent()`.
- For development without a model, use the stand-in agent in [dev-fixtures](dev-fixtures.md).

### Install the agent for the person, on request

A package that does not bundle the agent (a .deb, an AppImage, a source install) can fetch the catalog's
pinned copy into its own data directory. The widget never does this by itself: **you ask first** —
it is a download of a program — and then call core. Nothing but the pin in `bundled-agents.json` is
trusted; size and sha256 are checked before anything is unpacked ([ADR 0006](adr/0006-per-user-agent-install.md)).

```ts
const opencode = BUNDLED_AGENTS.find((agent) => agent.id === 'opencode')!;
const dist = distFor(opencode); // null: no pinned download for this platform
if (dist && !isInstalled(opencode, paths.dataDir) && (await askPerson(`${opencode.title}, ${dist.size / 1e6} MB`))) {
  try {
    await installAgent(opencode, paths.dataDir); // writes <dataDir>/agent-binaries/<id>/<version> only
  } catch (error) {
    if (error instanceof AgentInstallError) showFailure(error.kind, error.message);
  }
}
// Resolve again: the per-user copy now counts as the bundled one.
const found = resolveDefault(gatherResolveContext(paths, false));
```

Offer it where you show the "no agent" page. Hosts that resolve through `gatherResolveContext` need no
other change: the per-user copy is picked up there, behind a shipped copy and ahead of the person's own install.

### Bundle the agent (Flatpak)

Generate the module from the catalog instead of copying lotsman's manifest:

```bash
./scripts/flatpak-agent-module opencode --out opencode-module.json   # --arch x86_64 to restrict
```

Put the module in your manifest's `modules`, **before** your own module, and keep `--share=network` in
`finish-args` (the agent runs inside the sandbox). It is `extra-data`: url, sha256 and size come from the
catalog, nothing is downloaded when you generate, and an entry without a checksum fails loudly. In code,
`flatpakAgentModule(agent, arches?)` from `@lotsman/core` returns the same object. Lotsman's own manifest
carries the identical module (a test compares them byte for byte), so a refresh of the pin reaches you by
regenerating. Then point `agentSource` at `'bundled'`, as above.

The module installs `/app/bin/apply_extra`, and flatpak runs only that one file. If your app already ships
`extra-data` of its own, merge the generated script's `commands` into your `apply_extra` rather than adding the
module as it is. The unpack path (`/app/extra/agents/<id>`) is fixed: `apply_extra` can write nowhere else.

**You hand out one `.flatpak` file instead of a repository?** Then use `--built-in` (in code `builtInAgentModule`). A
file cannot fetch `extra-data` and does not install at all with the module above. Built in, the agent is part of your
app, about 90 MB larger, under `/app/lib/agents/<id>`; `bundledProgram()` finds either place.

## 4. Create the widget

```ts
const chat = new LotsmanChat({
  agent: found?.command ?? requireLauncher(DEFAULT_AGENT),
  agentSource: found?.source ?? 'host',
  newChat: { cwd: projectDir, home: homedir() },
  createSession: (record) => store.create(record),
  appendTurns: (id, entries) => store.append(id, entries),
  resolveAgent: async (id, source, account) =>
    resolveRecorded(id, source, gatherResolveContext(paths, false, false), account),
  mcpServers, // step 5
  limits: { tools: 'host-only', dir: paths.dataDir }, // step 6
  …
});
window.set_content(chat);
chat.newChat();
```

- `newChat.cwd` is where the agent works: its session scope, shown under the composer. Pass the
  directory your user means, not your app's. `null` disables new chats (`chat.hasNewChat`). Pass a function
  to look it up for every new chat, and `onFolderUsed` to remember a folder the person chose on the card.
- `createSession` and `appendTurns` are your storage. Write them to your own database if you prefer;
  the widget never decides where sessions live. To show an earlier conversation, call
  `chat.open(record)`; it spawns nothing until the first prompt.
- `resolveAgent` makes a stored session resume on the agent copy that holds its history. Leave it out to
  run every session on `agent`.
- `onConversation(record, current)` tells you a new conversation exists, so you can add it to your list.
- Embed it like any widget: the host brings the header bar and the session list. The look is
  [docs/design](design/README.md).

## 5. Pass your MCP servers

`mcpServers: McpServer[]` goes **unchanged** to the agent in `session/new` and on reattach, so the agent
can call your application's tools. Lotsman never reads past `type` and never edits the agent's own
config. Stdio servers have `name`, `command`, `args`, `env`; remote ones `type: 'http' | 'sse'`, `url`,
`headers`.

```ts
const mcpServers: McpServer[] = [{ name: 'my-tools', command: '/usr/bin/my-mcp-server', args: [], env: [] }];
```

Authorisation stays with your server: pass credentials as `env` or `headers` only for what the person
may do. Do not rely on the agent's permission dialog to protect your tools; enforce access in the
server, and limit the agent to your tools (step 6).

To show your calls in your own words ("Order placed" instead of `execute`), pass `toolPresenter`. It
receives each tool call folded into a `ToolCallView`, whose `mcp` list names the server and tool the
call reached (with opencode's code mode, the agent's own report once it completed). Return
`{ title, subtitle?, icon? }`, or `null` for lotsman's row; the status always stays the agent's, and a
presenter that throws falls back to lotsman's row. To record something your app did into the
conversation, call `chat.appendHostItem({ type, text, data?, icon? })` (needs `appendTurns`). Details:
[`@lotsman/widget`](../packages/widget/README.md#toolpresenter-renames-a-row-it-never-restatuses-it).

## 6. Limit the agent to your tools

`EmbeddedChat` sets this by itself; there `limits` only names the tools that need no question. With `LotsmanChat` and
`runJob` you write it.

**An agent can do far more than call your server, and it does not have to ask first.** opencode, also the shipped
copy, runs shell commands and your writing tools without a question, and the person's own agent brings their
servers, hooks and files. If your app has private data, or shows an agent text that others wrote, set `limits`:

```ts
limits: { tools: 'host-only', dir: dataDir, unasked: [{ kind: 'read' }] },
```

Every agent then has your `mcpServers` and nothing else: no shell, no files, no web, nothing of the person's
settings. Each call of your tools waits for your rules below and for the person, except those in `unasked`; what is
a `read` is what your server annotates as `readOnlyHint`. Resources and prompts of your server are
asked about like tools; reading one counts as a `read`. Your servers have to be stdio ones. `runJob` takes the
same option. Offer the agents `offeredUnderLimits(context, setting)` returns: it leaves out those that cannot be held
and says why. Chats begun without limits stay readable and are not continued. What was measured, and what does not
hold: [ADR 0062](adr/0062-a-hosts-limits-for-every-agent.md).

**Without `limits`, everything below sees only what an agent asks about.**

### Your own policy

If your app has a policy of its own, pass
`gate`. It runs first and may answer `'ask'` (show the dialog) or `'decline'` (refuse without asking):

```ts
gate: (question) => (question.view.kind === 'delete' ? 'decline' : 'ask'),
```

A gate can **only add restrictions.** There is no answer that approves, and a throw, a rejected promise
or any other value counts as `'decline'`. If your policy code breaks, nothing is approved. It is asked as
well where the person is not: in Auto, and for an "always" they gave earlier.

### Tools you confirm yourself

Some approvals are not lotsman's to give: a legal submission behind a PIN, a payment, a signature.
Lotsman's dialog cannot ask for any of that, so mark the tool and show your own dialog:

```ts
hostTools: { hostConfirmed: [{ name: 'steuererklaerung.elster_submit' }, { kind: 'delete' }] },
confirmTool: async (question) => await myPinDialog(question.view), // true approves ONE call
```

**Lotsman never approves a marked tool through `session/request_permission`** — not from its own dialog,
not from an "always allow", not from a grant the person gave earlier in the same session, because the
rule is read before those are. What goes on the wire for your `true` is the agent's own `allow_once`
and nothing wider, so the next call asks you again. An agent that offered no `allow_once` is answered
with no approval at all (`cancelled`, plus one notice saying why): a confirmation that lasts a session
is not a confirmation.

Everything that is not an explicit `true` is a decline — `false`, a throw, a rejected promise, and no
`confirmTool` at all. `question.view` is the same projection lotsman's own dialog draws from (`tool`,
`kind`, `locations`, `rawInput`, `options`).

A rule matches on `name`, on `kind`, or on both ANDed. `name` is compared against the title the agent
reported **and** against the MCP names the call carries (`server.tool` and `tool`, the same names you
see in the transcript), exactly, case- and padding-insensitive, never as a fragment. A rule that names
**neither** matches nothing and is reported through `onNotice` once, rather than quietly routing every
tool into your dialog.

### An "always allow" that ends with the conversation

ACP has no lasting-approval answer: lotsman sends the agent's own option id, and the *agent* decides
whether to ask again — which can outlive the window. If you carry somebody's documents and do not want
a promise you cannot see the end of:

```ts
hostTools: { alwaysAllow: 'session' },
```

An **Always allow** press is then sent to the agent as its `allow_once`, and lotsman remembers the always
itself: in memory, keyed by the ACP session id plus the tool's kind and MCP name. It is **written
nowhere**, so there is nothing to persist and nothing to clear, and a new conversation has a new id and
therefore an empty memory. Grants are keyed by the tool, not by the arguments: the next file of the same
edit is the same answer. Where the agent offers nothing narrower than an always, the button is
**withdrawn** rather than shown as a promise lotsman would have to hand the agent to keep.

The default is `'agent'`: lotsman's own behaviour, the agent remembers. Both fields are independent, and a
`hostConfirmed` tool is never covered by a grant under either scope.

## 7. Onboarding and login

A user without a provider connected would otherwise hit an auth failure on the first prompt. Turn on the
inline offer:

```ts
providerOnboarding: true,
```

The first new chat then shows **Connect a provider** (browser login, API key) and **Use free hosted
models** (**Not Now** under `limits` or a `modelPolicy` without free models) — when, and only when, the agent
reports no connection. An unreadable state shows the ordinary
chat, and a turn that fails on a login still offers **Log in…**. Add an entry of your own with
`chat.hasLogin` and `chat.openLogin()` (for example a menu item). The mechanics, measurements and the
private login server: [login.md](login.md).

**Provider settings.** `chat.providerSettingsPage()` is an `Adw.PreferencesPage` for your own preferences
dialog (`chat.openProviderSettings()` opens it alone): connected providers with connect and log out, custom
providers, and the privacy notes. Adding a custom provider (a local model, any OpenAI-compatible
endpoint) is off unless you pass `allowCustomProviders: true`, and it works only for a bundled opencode.
A host's own opencode is read-only on the page as a whole: it lists the logins and custom providers, and
offers no log out, add or remove. With a `modelPolicy`, a connected provider it allows no model of is
marked "not used by this app". A provider nobody has connected has no model ids to ask about, so the login
dialog leaves it out only when the policy carries `allowsProvider(id)` (`allowOnlyProviders` does); a
plain predicate offers every provider and still refuses a denied model at send. Details:
[custom-providers.md](custom-providers.md).

Lotsman never reads or stores a credential; the agent keeps its own (for a bundled agent: under
`<dataDir>/agents/<id>/`).

### Mount the two pages yourself

If your app has its own preferences dialog and its own welcome screen, you want both pages **outside**
the chat widget. They are exported, and they are the same pages lotsman builds for itself — one factory
each owns the wiring, so your copy reads the same provider file, starts the same private login server
and honours the same `modelPolicy`:

```ts
import { createProviderSettingsPage, createOnboardingPage, probeConnections } from '@lotsman/widget';

const settings = createProviderSettingsPage({
  agent: found.command,
  modelPolicy: denyFreeHostedModels, // still applied: it decides which providers and models are offered
  allowCustomProviders: false,
  connect: (done) => openMyLoginDialog(done), // or chat.openLogin()
  onChanged: async () => restartMyAgent(), // a throw is reported on the page
});
myPreferencesDialog.add(settings.page); // Adw.PreferencesPage
```

The page starts the private server when it is shown and stops it when it is hidden, so one built into a
dialog nobody opens starts nothing.

```ts
const facts = await probeConnections(found.command); // ConnectionFacts: connected | none | unknown
const welcome = createOnboardingPage(
  { enabled: true, noAgent: false, loginAvailable: chat.hasLogin, connection: facts, dismissed: false },
  { onConnect: () => chat.openLogin(), onContinue: () => showMyChatPage() },
);
if (welcome !== null) myStack.add_named(welcome.widget, 'welcome'); // Adw.StatusPage
```

**`null` is an answer, not an error, and it is not yours to invent.** `onboardingView` says no in five
ways (you did not ask for it, no agent was found, no login can run, a provider is already connected, the
person already continued without one), and a host drawing the page from its own reading of those facts
would be the "an offer, never a wall" rule reimplemented differently. `probeConnections` costs one
private login server, briefly, which is why it is your call to make and not the page's; any failure,
timeout or abort is `unknown`, and `unknown` means show the ordinary chat.

With `providerOnboarding: true` the chat widget does all of this by itself — mount these only if you
want them somewhere else.

## 8. Shut down with the window

The widget owns an agent **subprocess**. Close it when your window closes, and wait for it:

```ts
window.connect('close-request', () => {
  void chat.shutdown().finally(() => window.destroy());
  return true; // hold the window until the agent is gone
});
```

`shutdown()` is async: it aborts the onboarding probe, cancels a running turn, waits for the agent to
answer, then terminates it. Skipping it leaves an `opencode` process behind. If you quit without a
window event, call it from your application's shutdown path as well.

## 9. Back up and protect the data directory

`<dataRoot>` holds conversation text (and, for a bundled agent, the agent's own login). It is the
contents of people's work:

- **Mode `0700`** on `<dataRoot>`. Lotsman creates its own files `0600` and its subdirectories `0700`;
  you create the root, so you set its mode.
- **Never inside a repository** or a synced public folder.
- **Declare it** in your backup or state manifest: `sessions.json` and `sessions.d/` are irreplaceable user data;
  `agents/<id>/data` holds the agent's login, which belongs in your secret tier (encrypted, never in
  the clear); `agents/<id>/cache` is regenerable.
- Tell your users that the files exist, and how to delete them.

## Privacy: say where your data may travel

A conversation can contain everything the agent read through your MCP tools, and it all goes to whatever
model the agent is configured to use. Two different things in lotsman touch that, and only one of them is
a policy.

**The dropdown's order and the warning are not protection.** `@lotsman/core` recognises free hosted
models by their id (`isFreeModel`: the `-free` suffix plus a few exceptions) and sorts them to the top
of the model dropdown (`freeModelFirst`). While one is in use the widget shows `FREE_MODEL_WARNING`
above the composer — free-model providers may store what is sent and train on it, so it is not for tax
or client data. The person can close it; it comes back for another free model and in the next
conversation. Lotsman never selects a model, hides one or guesses.

**`modelPolicy` is the policy.** If your app carries client or personal data, pass one:

```ts
import { denyFreeHostedModels } from '@lotsman/core';

modelPolicy: denyFreeHostedModels,
```

Denied models leave the dropdown, a denied model turns Send off with a sentence naming the remedy, and
the prompt is refused before it reaches the wire. Lotsman never switches the model for the person — the
choice stays theirs, it is only narrowed. The check is fail-closed in both directions a host cares
about: a policy that throws is a deny, and so is a model lotsman cannot identify (the agent, once it has answered,
reported no model control), because "I do not know where this would go" is not an approval.

`denyFreeHostedModels` denies `isFreeModel`'s answer — any id ending in `-free` plus the few free ids
without the suffix (`FREE_MODELS_WITHOUT_SUFFIX`) — and an empty id, and **allows a
well-formed id it does not recognise**, because the list names free models rather than paid ones and
denying the unrecognised would deny nearly everything, paid models included. For certainty, use
`allowOnlyProviders(['anthropic', …])` (`@lotsman/core`): only ids whose provider — the part before the
first `/` — is listed are allowed, so a model released tomorrow is denied until you name its provider.
It does not look inside a provider; or pass a predicate of your own.

Two things `modelPolicy` does not do, and you still have to:

- **Constrain what your MCP servers return** (step 5). A policy decides where a prompt may go; it does
  not decide what went into it.
- **Pick the destination you accept.** If the data is private, point the person at a connected provider
  with retention terms you have read, or a local model.

The full option, the two gates behind it and what counts as free:
[`@lotsman/widget`](../packages/widget/README.md#modelpolicy-blocks-the-send-it-never-switches-the-model).

## Read the answers aloud: `speech`

Lotsman speaks nothing by itself and bundles no speech engine. Pass `speech` and the composer grows a
**Conversation** toggle; with it on, each finished sentence of a streamed answer is spoken as soon as
it is complete, rather than at the end of the turn — points 11 and 12 of
[ADR 0009](adr/0009-voice-as-a-surface.md).

The option is shaped like the W3C `speechSynthesis` and nothing more, so lotsman imports neither a
browser API nor a GNOME one:

```ts
import { SpeechSynthesisUtterance, speechSynthesis } from '@gjsify/speech-synthesis';

speech: { synthesis: speechSynthesis, utterance: (text) => new SpeechSynthesisUtterance(text) },
```

`synthesis` needs `speak(utterance)`, `cancel()` and `speaking`; `utterance(text)` builds whatever
your `speak` accepts, as a **function** so a class constructor can be wrapped rather than called. A
browser host passes `window.speechSynthesis` and `(text) => new SpeechSynthesisUtterance(text)`; a
test passes a fake that records what it was told to say. The driver behind the toggle is
`readAloud` in `@lotsman/core` — pure, no `gi://`, so a headless host can use it on its own.

What the widget does with it:

- **Only whole sentences.** The text goes through `sentenceChunker`, which also drops code blocks,
  diffs and tables: those are shown, not read.
- **Stop means stop.** <kbd>Esc</kbd> while it speaks, sending a new prompt, cancelling the turn or
  switching the toggle off all call `cancel()` and throw away the half-built sentence. Esc still
  reaches your dialogs.
- **No toggle at all** when you pass no `speech`, or when the effective profile `voice` policy is
  `off` — ask `chat.readAloudOffered` before you build UI around it. `chat.setReadAloud(on)` and
  `chat.readAloudOn` are the toggle from your side.
- **Code, paths and URLs are skipped**: inline code, file paths (`src/a.ts`, `~/x`, `a.ts:12`) and
  URLs are dropped, as are code blocks and tool lines.
- **A voice that must be downloaded first**: pass `speechSetup` (`VoiceSetup`: `availability()` and
  `install(onProgress, signal)`). The first switch-on asks once, shows a cancelable progress and turns on
  only when the voice is there. A start never downloads.
- **No usable engine**: pass `speechUnavailable` (a short reason) instead of `speech` and the toggle is
  built insensitive with the reason as its tooltip.
- **Remembering the choice**: `readAloud` is the initial state (applied only if the voice is ready),
  `onReadAloud(on)` reports each change so the host can persist it.
- **A voice that loads slowly**: `speech` may carry `prepare()` and `release()`. A conversation calls the first
  when it starts and after each `cancel()`, the second when it ends. Neither may make a sound or throw.
- **A sentence that could not be said**: if your engine calls the utterance's `onerror`, as the web's does, a spoken
  question counts as not asked and is said again. An engine that never calls it is taken at its word.
- **A `speak` that throws** switches the feature off and reports through `onNotice`; the turn
  continues.

**`voice: 'local-only'` is your promise, not a check.** Whether an engine runs on the machine or
sends the text to a cloud service cannot be read off a `speechSynthesis`-shaped object, so lotsman
enforces `off` and trusts you for the rest. If the conversation can contain client data, pick a local
engine.

The microphone (`dictation`, `conversation`) works the same way: the host brings the engine.

**Questions aloud** are off until you pass `conversation.questions`, a function asked each time. `'tell'`: Lotsman says
that a question waits, the answer needs a tap. `'answer'`: "ja" and "nein" count too, for one call, and only for what the
voice can say in full, such as a named file inside the chat's folder. Your MCP tools are never among them, and a tool in
`hostTools.hostConfirmed` is answered by `confirmTool` alone: Lotsman says "You confirm that in the window". For tax data
`'tell'` is the safer choice, since nothing tells one voice from another.

A large talk view for a side
panel, and a package with ready engines, are planned: [ADR 0061](adr/0061-the-main-session-as-voice-assistant.md),
point 8.

## Headless jobs: no widget

Some work has nobody watching it: read a receipt, classify a mail, extract fields from a PDF's text.
`runJob` from `@lotsman/core` runs that against the same agent, login and data directory as the chat,
with no widget and no `gi://` import, so it also runs in a Node or GJS service
([ADR 0004](adr/0004-headless-job-api.md)).

```ts
import { JobError, runJob, denyFreeHostedModels } from '@lotsman/core';
import { z } from 'zod';

const Receipt = z.object({ merchant: z.string(), total: z.number() });

try {
  const { value } = await runJob({
    command: agent, // the same AgentCommand you give the widget
    cwd: dataDir,
    prompt: `Extract merchant and total from this receipt:\n\n${text}`,
    limits: { tools: 'host-only', dir: dataDir }, // no shell, no files: the receipt may try to steer the agent
    schema: z.toJSONSchema(Receipt), // optional; appended with one fixed instruction
    parse: Receipt.parse,
    modelPolicy: denyFreeHostedModels, // required
    signal,
  });
  save(value);
} catch (error) {
  if (!(error instanceof JobError)) throw error;
  // error.kind: malformed | invalid | denied | unknown-model | auth | refused | timeout | cancelled | agent
}
```

What it promises:

- **One process per job**, closed on every path, success or failure. Nothing is persisted by lotsman; the
  agent may keep its own session under your data directory.
- **The model gate comes first.** `modelPolicy` is required, and a model lotsman cannot identify is refused
  like a denied one, before the prompt is sent. Pass `() => 'allow'` if you really mean "any model".
- **Nobody is asked.** Permissions are declined by default, but an agent need not ask: pass `limits` (step 6), or
  the job can run whatever the agent's settings allow. A `gate` of your own may allow once; an
  "always" answer, an option the agent did not offer, or a throw is a decline, and a decline fails the
  job as `refused`.
- **The answer is JSON or an error.** Either the whole trimmed message is one JSON value, or the last
  ` ```json ` block is. There is no repair and no retry: retrying is another model call with private
  input, and that is your decision.
- **A stop is a cancel, then a close.** `timeoutMs` (default 120 s, covering the whole job) and `signal`
  both send `session/cancel`, give the agent a moment to answer, and then end the process.
- **Logs carry ids and kinds.** `onLog` receives lotsman's events (session id, stop reason, error kind,
  model) and the agent's stderr. `JobError.message` is a fixed sentence; the raw answer is on
  `JobError.output` for you, and lotsman never prints it. `JobError.cause` may hold the error your `parse`
  threw, and a Zod error can include the received values, so don't log it.
- **Misuse throws, it does not reject.** A missing `modelPolicy` or a `timeoutMs` that is not a positive
  finite number up to 2^31-1 is a `TypeError` before anything starts; every other failure is a `JobError`.

## Translations

The widget's strings live in the gettext domain `lotsman`. The `.po` files ship in the `@lotsman/widget`
package (`po/`); compile them with `msgfmt` into your own locale directory as
`<dir>/<lang>/LC_MESSAGES/lotsman.mo`. Importing `@lotsman/widget` binds the domain to
`GJSIFY_LOCALE_DIR`, else `/usr/share/locale`. To use another directory, call
`initWidgetI18n(dir)` before building the first widget. A host that has already registered its own
translator with `setLibraryTranslator` keeps it. Without a catalogue the widget shows English.
Details: [i18n.md](i18n.md).

## Where to go next

- [`@lotsman/widget`](../packages/widget/README.md): every option and member.
- [`@lotsman/core`](../packages/core/README.md): agent resolution, session, login, view models.
- [login.md](login.md): how the in-app login works, and what was measured.
- [dev-fixtures.md](dev-fixtures.md): stand-in agent and the `LOTSMAN_APP_*` hooks, for screenshots and tests.
- [design/README.md](design/README.md): what each state looks like.
