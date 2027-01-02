# Embedding a Lotsman chat in your GTK4 app

For an application written in GJS (TypeScript or JavaScript) with GTK 4 and libadwaita that wants an agent chat in its
own window. You bring a folder, your MCP servers and your own rules. One widget brings the rest: finding or fetching an
agent, the conversation, the questions to the person, the login.

The packages are LGPL-3.0-or-later, so an application under another licence may use them; changes to the packages stay
LGPL. Every option: [`@lotsman/widget`](../packages/widget/README.md), [`@lotsman/core`](../packages/core/README.md).

**A finished app is in [`examples/embed`](../examples/embed/README.md)**: a window with notes, the chat in a panel of
360 px, and an MCP server with a tool that reads, one that writes and one that shows data. CI installs it from the
packed packages, builds it and drives it, so what it shows works.

## The chat

From the example, `src/window.ts`:

```ts
/** The whole embedding. `more` is for a test of the app, which names a stand-in as the agent. */
export function assistant(
  dir: string,
  tools: McpServer,
  more: Partial<EmbeddedChatOptions> = {},
): EmbeddedChat {
  return new EmbeddedChat({
    // A folder of the app's own, only for the chat: conversations, a downloaded agent, the last choice.
    dir,
    // All an agent can use. The person is asked about each call, except of the tools named in `unasked`.
    mcpServers: [tools],
    limits: { unasked: [{ kind: 'read' }] },
    // The tool of that server that shows data as a card. It only reads, so nobody is asked.
    showTool: { server: tools.name, tool: 'show' },
    // Your own words for your own tools. `null`: Lotsman's.
    toolPresenter: (call) => (call.title?.endsWith('add_note') ? { title: 'Write a note' } : null),
    onNotice: (line) => console.error(`assistant: ${line}`),
    ...more,
  });
}
```

That is all an app needs ([ADR 0062](adr/0062-a-hosts-limits-for-every-agent.md) has the reasons):

- **Which agent.** The person's own Claude Code, opencode or Pi where there is one, with a picker in a new chat when
  there are several, their accounts and their last choice. If one lacks only its adapter, the chat offers to install it.
- **No agent.** The chat takes the opencode you ship. If you ship none, one page with one button says what it downloads,
  how large it is and from where. In a Flatpak without access to the host this is what everybody gets. Add no permission
  for it.
- **A provider first.** Without a login opencode has only free models, and those do not answer an agent that is held to
  your tools. So the chat asks for a provider before the first message. The person needs an account there, and it may
  cost money. A local model works too, if opencode knows it: the chat then starts on it.
- **Limits.** An agent has your MCP servers and nothing else. See [below](#limits-and-your-rules).

`onChat` gives you the `LotsmanChat` for a menu, `chat.sessions` are the stored conversations, and
`chat.look()` looks for agents again. The options of `LotsmanChat` that are not about agents work here too.

## Install and build

```bash
npm install @lotsman/widget @lotsman/core
npm install --save-dev @gjsify/cli typescript @types/node @girs/gjs \
  @girs/gtk-4.0 @girs/adw-1 @girs/gdk-4.0 @girs/glib-2.0 @girs/gobject-2.0 @girs/pango-1.0
```

- The packages ship TypeScript and Blueprint templates. `gjsify build src/main.ts --app gjs` compiles both; you need no
  `blueprint-compiler`. `@gjsify/cli` has to be a dependency of your app, because the replacements for Node's modules
  come from there.
- `tsconfig.json` needs `"allowArbitraryExtensions": true`, for the types of the templates.
- The `@girs/*` types are peer dependencies, so that your app and the widget share one copy. With a linked checkout
  (`gjsify link`) also set `"preserveSymlinks": true`.

## The folder

Everything Lotsman writes for your app is in the `dir` you name: the conversations with their full text, a downloaded
agent, the last choice. `EmbeddedChat` makes it with mode `0700`. The shipped or downloaded opencode has its home there
too (`data/agents/<id>`), with **its login**.

- Take a folder in your app's own data directory, used for nothing else, never one in a repository or a shared folder.
- For a backup: `data/sessions.json` and `data/sessions.d/` cannot be made again. `data/agents/<id>/data` holds the
  login and belongs with your secrets. `data/agent-binaries` and `data/agents/<id>/cache` can be fetched again.
- Tell people that these files exist and how to delete them.

## Your MCP servers

`mcpServers` is what an agent can use: `name`, `command`, `args` and `env` of each program. Under limits they have to be
such programs (stdio, no address), and they have to answer MCP's `initialize`.

- **Say which tools only read.** A tool with `annotations: { readOnlyHint: true }` in `tools/list` is a `read`. All
  others are asked about each time. If you write your server with `createToolServer` from `@lotsman/core`,
  set `annotations` on the tool.
- **The rights are your server's.** Give it only the access the person has, and return only what may leave the
  computer: everything it returns goes to the model.
- **Your own words.** `toolPresenter` names a call for the person. Compare the end of `call.title`: each agent puts
  its own name of your server in front (`mcp__notes__add_note`, `notes_add_note`), and the title may be missing.
  The status of the call stays the agent's. The same words stand over the question about the call, with the real name
  (`notes.add_note`) and the input under them. That needs limits: without them the name is the agent's to choose, and the
  question shows it as it is.
- **They are always on.** A new chat has no switch for them, since an agent has nothing else.
- `chat.chat?.appendHostItem({ type, text })` adds a line about something your app did.

## Data as cards: `showTool`

An agent can show key figures, tables, charts, progress bars, buttons, a form or sliders in the chat, drawn with native
widgets ([ADR 0065](adr/0065-native-fragments-in-the-chat.md)). Off until you do both of these:

```ts
// In your MCP server
import { createToolServer, showTool } from '@lotsman/core';

createToolServer({
  name: 'notes',
  version: '1',
  instructions: 'When a comparison or a state reads better drawn than written, show it with the tool show.',
  tools: [...yours, showTool('show')],
});

// In the chat
showTool: { server: 'notes', tool: 'show' },
```

- **The tool does nothing but check its input.** The chat takes the data from the agent's call, so your server needs no
  link to your window. If you see an ordinary tool row instead of a card, one of the two names is wrong, the call failed,
  or that agent does not report what it called the tool with.
- **Questions.** Under limits it is a `read`: `unasked: [{ kind: 'read' }]` covers it, and `{ name: 'notes.show' }` covers
  it alone. Without either, the person is asked before each card. Your `gate` sees it like any call. With
  `limits: 'none'` Claude Code is told not to ask about this one tool.
- **`instructions`** is worth its one sentence: some agents list no tool of a server up front.
- **`showTool('show', { ask: 'my_question' })`** if your server has a tool that asks the person something and waits. The
  description then says when to use which.
- **What the person answers is a message of theirs**, sent once, and never an approval. For a decision that your app has
  to be sure of, use a tool and [`confirmTool`](#tools-you-confirm-yourself).
- **On disk** a card is a line of the conversation, with its data and as Markdown text. The agent had that data already.
- **Pages** ([ADR 0066](adr/0066-a-page-in-a-process-of-its-own.md)) are off unless you switch on three things:
  `showTool('show', { pages: () => [folder] })` in the server (the folders a page's file may come from),
  `showTool: { …, pages: true }` in the chat, and `pages`, a `PageDesk` with your way to open one (`desk.from(…)` for the chats of a session kept elsewhere). `@lotsman/page` is such a way
  for Linux; it is not on npm yet. Without a desk the card has the title, the summary and a reason.
- **Can people add servers in your app?** Then one could have the name of yours. Give `showTool` an `ours(server)` as well
  that says by the command whether it is yours.

## Limits and your rules

An agent can do far more than call your server, and it does not have to ask first. opencode, the shipped one too, runs
shell commands and writing tools without a question, and the person's own agent brings their servers, hooks and files.
So `EmbeddedChat` holds every agent to your tools: no shell, no files, no web, nothing of the person's settings. An agent
that cannot be held to that is not offered, and the chat says why. A tool that is not in `unasked` runs only after a yes.
Resources and prompts of your servers are asked about like tools; reading one counts as a `read`.

What was measured, for which versions, and what does not hold: [ADR 0062](adr/0062-a-hosts-limits-for-every-agent.md).
It was measured without a login: whether a real model works well with your tools under limits, try yourself.

An app that wants agents with everything the person allowed them has to write `limits: 'none'`. The rules below then see
only what an agent asks about. Do not do that if your app has private data or shows an agent text that others wrote.

### Your own policy

`gate` runs before the person is asked, also for tools in `unasked`:

```ts
gate: (question) => (question.view.kind === 'delete' ? 'decline' : 'ask'),
```

It can only add restrictions. There is no answer that approves, and an error in it is a `'decline'`.

### Tools you confirm yourself

A payment, a signature, a submission with a PIN: Lotsman's dialog cannot ask for those. Mark the tool and show your own:

```ts
hostTools: { hostConfirmed: [{ name: 'my-tools.submit' }, { kind: 'delete' }] },
confirmTool: async (question) => await myPinDialog(question.view), // true approves ONE call
```

- Lotsman never approves a marked tool itself: not in its dialog, not from an "always allow" given before, not for a tool
  in `unasked`. Your `true` holds for one call. Anything else is a no: `false`, an error, no `confirmTool`.
- `name` is compared as a whole, never as a part, with `server.tool` and `tool`. `kind` compares the kind; a rule with
  both needs both. A rule with neither matches nothing, and `onNotice` says so.
- `question.view` holds the tool, its kind and the input, as Lotsman's own dialog shows them.
- Without limits, an agent that offers no "only once" gets no approval at all.

### An "always allow" that ends with the conversation

"Always allow" is otherwise the agent's to remember, and can outlive the window. With
`hostTools: { alwaysAllow: 'session' }` Lotsman remembers it itself, in memory, for this conversation and this tool, and
tells the agent only "once". Where an agent offers nothing but an always, the button is not there.

## Privacy: say where your data may travel

A conversation holds what the agent read through your tools, and all of it goes to the model the person chose.
`modelPolicy` says which models your app accepts:

```ts
import { allowOnlyProviders } from '@lotsman/core';

modelPolicy: allowOnlyProviders(['anthropic', 'mistral']),
```

- A denied model is not in the list, and a message to one is not sent. Lotsman changes the model by itself in one case:
  under limits, a chat whose agent would start on a denied model starts on the first allowed one, unless the person chose
  another before. The chat shows it before the first message.
- It fails closed: an error in your policy is a no, and so is a model Lotsman cannot identify.
- `allowOnlyProviders` compares the part of the name before the first `/`. `denyFreeHostedModels` refuses only the free
  models it knows, which may store what is sent and train on it. Under limits those are refused anyway.
- The policy decides where a message may go, not what is in it. That is for your MCP server to decide.

[The details](../packages/widget/README.md#modelpolicy-blocks-the-send-it-never-switches-the-model).

## The login

The chat asks for a provider where the person has none, and offers a login where one ran out. For a menu entry of your
own use `chat.chat?.hasLogin` and `openLogin()`. Lotsman never reads or stores a credential; the agent keeps its own
([login.md](login.md)).

`openProviderSettings()` opens a page with the connected providers, and `providerSettingsPage()` returns it for your own
preferences. `allowCustomProviders: true` lets people add a local model or another endpoint there, for the shipped or
downloaded opencode only ([custom-providers.md](custom-providers.md)).

### Mount the two pages yourself

The provider settings and the "Connect a provider" page are also there without the chat, for your own preferences and
your own welcome screen:

```ts
import { modelPolicyUnder } from '@lotsman/core';
import { createOnboardingPage, createProviderSettingsPage, probeConnections } from '@lotsman/widget';

const agent = chat.setup.found.agent!.command;
const settings = createProviderSettingsPage({
  agent,
  modelPolicy: modelPolicyUnder(chat.setup.limits, myPolicy), // which providers and models are offered
  allowCustomProviders: false,
  connect: () => chat.chat?.openLogin(),
  onChanged: async () => void (await chat.chat?.restartAgent()), // an error is shown on the page
});
myPreferencesDialog.add(settings.page); // Adw.PreferencesPage

const connection = await probeConnections(agent); // connected | none | unknown
const welcome = createOnboardingPage(
  // freeModels: false under limits, so that the page does not offer them.
  { enabled: true, noAgent: false, loginAvailable: true, connection, dismissed: false, freeModels: false },
  { onConnect: () => chat.chat?.openLogin(), onContinue: () => showMyChatPage() },
);
if (welcome !== null) myStack.add_named(welcome.widget, 'welcome'); // Adw.StatusPage
```

`null` means that there is nothing to ask: a provider is connected, no login is possible, or it is not known. Show the
chat then. `probeConnections` starts the agent's private login server for a moment, and so does the settings page while
it is on screen.

## Close with the window

The chat owns a running program. Wait for its end before the window goes:

```ts
window.connect('close-request', () => {
  void chat.shutdown().finally(() => window.destroy());
  return true; // hold the window until the agent is gone
});
```

If your app can quit without that signal, call `shutdown()` there as well.

## Bundle the agent (Flatpak)

Generate the module from the catalog instead of copying lotsman's manifest:

```bash
./scripts/flatpak-agent-module opencode --out opencode-module.json   # --arch x86_64 to restrict
```

Put the module in your manifest's `modules`, **before** your own module, and keep `--share=network` in
`finish-args` (the agent runs inside the sandbox). It is `extra-data`: url, sha256 and size come from the
catalog, nothing is downloaded when you generate, and an entry without a checksum fails loudly. In code,
`flatpakAgentModule(agent, arches?)` from `@lotsman/core` returns the same object. Lotsman's own manifest
carries the identical module (a test compares them byte for byte), so a refresh of the pin reaches you by
regenerating. `EmbeddedChat` finds the copy by itself.

The module installs `/app/bin/apply_extra`, and flatpak runs only that one file. If your app already ships
`extra-data` of its own, merge the generated script's `commands` into your `apply_extra` rather than adding the
module as it is. The unpack path (`/app/extra/agents/<id>`) is fixed: `apply_extra` can write nowhere else.

**You hand out one `.flatpak` file instead of a repository?** Then use `--built-in` (in code `builtInAgentModule`). A
file cannot fetch `extra-data` and does not install at all with the module above. Built in, the agent is part of your
app, about 90 MB larger, under `/app/lib/agents/<id>`; `bundledProgram()` finds either place. Put this one **last** in
`modules`: a module built after it may strip the agent, which then does not start. And set `"separate-locales": false`,
or your translations go to an extension that the one file does not carry.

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

`synthesis` needs `speak(utterance)`, `cancel()` and `speaking`; `utterance(text)` builds what your `speak` accepts.

- **Whole sentences only**, without code, tables, paths and addresses. Esc, a new message, Stop and the toggle end the
  speech at once.
- **No toggle** without `speech`, or when the profile's `voice` is `off`; ask `readAloudOffered`. `setReadAloud(on)` and
  `readAloudOn` are the toggle from your side, `readAloud` is how it starts, `onReadAloud(on)` reports a change.
- **A voice that has to be downloaded**: pass `speechSetup` (`availability()`, `install(onProgress, signal)`). The first
  switch-on asks, and shows the progress. **No engine**: pass the reason as `speechUnavailable`; the toggle shows it.
- **A voice that loads slowly**: `speech` may have `prepare()`, called when a conversation starts and after each
  `cancel()`, and `release()` at its end. Neither may make a sound or throw. A `speak` that throws turns the feature off.
- **A sentence that could not be said**: if your engine calls the utterance's `onerror`, as the web's does, a spoken
  question counts as not asked and is said again. An engine that never calls it is taken at its word.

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

**Something to say in a conversation**: `conversation.notices` returns one text or `null`. Call `chat.speakNotices()` when
there is news; the chat asks in the next pause, never while somebody speaks or a question waits, and says it once.
`chat.setQuestionsElsewhere(list)` does the same for questions of other chats of yours, `nameSession` from `@lotsman/core`
says whether one can be named. With `said` instead of `question` it is a question of your own: `{ text, byVoice }`, and
"ja" calls `answer(HOST_YES)`. **Text only**: `conversation.onTextOnly` adds the switch to the options, `textOnly` is how
it starts, `chat.setTextOnly(on)` is the switch from your side. All of these are off when you leave them out.
**A faster model for talking**: with `conversation.fastModel` the chat offers one when a conversation starts (ADR 0069, point 9).
`due(fresh)` says whether it may ask now, `onRefused` is the "no" you remember. Absent: it never asks.

**A large view for talking**: `talkView` gives the chat a second face with the last exchange in large type, one large
button and an entry, made for a panel of 320 px and more. One button leads to the text and back; what is going on goes
on. It needs `conversation`. Off when you leave it out.

```ts
talkView: {
  greeting: 'Ask me about your receipts.',
  below: myWidget,                     // under the words; gives way to a question on a small screen
  face: settings.face,                 // 'talk' or 'text', which one it opens with
  onFace: (face, chosen) => {
    if (chosen) settings.face = face;  // only what the person chose
    keyboardInset?.follow(chat.keyboardTargets);
  },
},
```

`icon` names a symbolic icon for the button, `person: (text) => boolean` keeps messages of your own out of the words.
`chat.showFace('text')` switches from your side, `chat.face` says which one is shown. Call `chat.setSeen(false)` while
nobody can see the window for a reason GTK does not know, such as a locked screen: the view then draws nothing.
Questions can be answered on it. A tool in `hostTools.hostConfirmed` still opens your own dialog.

A package with ready engines is planned: [ADR 0061](adr/0061-the-main-session-as-voice-assistant.md), point 8.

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
- **Nobody is asked.** Permissions are declined by default, but an agent need not ask: pass `limits`, or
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

The chat speaks the language of the person's computer once you do two things. Without them it is English.

1. **Compile the catalogues.** The `.po` files are in the `@lotsman/widget` package (`po/`), and `msgfmt` makes
   `<dir>/<lang>/LC_MESSAGES/lotsman.mo` of each. The example does it in its `locale` script, as part of the build.
2. **Name the directory** before you build the first widget:

   ```ts
   import { initWidgetI18n } from '@lotsman/widget';

   initWidgetI18n(fileURLToPath(new URL('locale', import.meta.url)));
   ```

You can leave out the second step if the catalogues are in `/usr/share/locale` or in the directory that
`GJSIFY_LOCALE_DIR` names: importing the package looks there. The texts are in a gettext domain of their own, `lotsman`,
so your `textdomain` stays as it is. An own translator that you registered with `setLibraryTranslator` is replaced by
`initWidgetI18n`, and kept if you do not call it. More: [i18n.md](i18n.md).

## Test your app without a model

`pinned` names one agent for a test, and `scripts/stand-in-agent.mjs` is an agent that needs no model
([dev-fixtures.md](dev-fixtures.md)). `examples/embed/test/check.ts` is such a test: it sends a message, lets the three
tools be called, answers the question, taps a button on the card and closes the window.

## Do a part yourself

`EmbeddedChat` is made of parts you can use alone:

- **`AgentSetup`** (`@lotsman/core`) finds, offers and fetches agents, without a widget. `chatOptions()` is what it
  gives to a `LotsmanChat`. Limits are on here too.
- **`LotsmanChat`** is the conversation alone. You name the `agent`, store the records and turns
  (`createSession`, `appendTurns`), and have to set `limits: { tools: 'host-only', dir }` yourself. Offer only the
  agents that `offeredUnderLimits` returns.

The options are in the [README of the widget](../packages/widget/README.md#lotsmanchatoptions).

## Moving from 0.7 or 0.8

`LotsmanChat` keeps all its options, so an update needs no change. **It also protects nothing**: until you set
`limits`, `gate`, `hostTools` and `confirmTool` see only what an agent asks about, and opencode asks about nothing.

With `EmbeddedChat` this part of your app goes:

| You had | Now |
|---|---|
| `lotsmanPathsUnder(root)`, `createSessionStore`, `createSession`, `appendTurns` | `dir: root`. The same folder keeps the conversations and a downloaded agent |
| `resolveDefault`, `gatherResolveContext`, `agent`, `agentSource`, `resolveAgent` | nothing; the person's own agents come first |
| `emptyStateView`, `noAgent`, `noAgentPage`, `distFor`, `installAgent` and your page for them | nothing; the first page does it |
| `providerOnboarding: true` | nothing; the chat asks where it is needed |
| `newChat: { cwd, home }` | nothing, if the folder was only there because one was needed |
| `new LotsmanChat(…)`, then `newChat()` | `new EmbeddedChat(…)`; the chat inside is `chat.chat`, or comes with `onChat` |

`mcpServers`, `gate`, `hostTools`, `confirmTool`, `toolPresenter`, `modelPolicy`, `onNotice` and `shutdown()` stay.

What changes for people, because limits are on:

- Your tools are asked about, except those in `unasked`. Annotate the reading ones.
- opencode's free models no longer answer. Who has no provider connected is asked for one.
- Conversations from before can be read, but not continued.
- If your app passed `{ id: 'opencode', source: 'bundled' }` to stay away from the person's own settings: limits do that
  for every agent now. To start new chats with that copy all the same, pass
  `setting: () => ({ id: 'opencode', source: 'bundled' })`; other agents found stay in the picker.
- `toolPresenter` finds `call.mcp` empty for opencode, since it calls your tools directly. Go by `call.title`.
- A server with an address, or one that does not answer `initialize`, no longer works.
- `runJob` does not set `limits` by itself. Add them to each job.
