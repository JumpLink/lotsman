# @lotsman/widget

The chat surface, as a widget another GTK4 / libadwaita app embeds. `LotsmanChat` is an `Adw.Bin` that
shows **one conversation**: the transcript, the composer with its model, effort and mode controls, the
tool and thought cards, the approval dialog, failure notices and the provider login. It owns one agent
subprocess and renders what `@lotsman/core` reports.

Licence: **LGPL-3.0-or-later** (`LICENSE`, `COPYING` in this directory).

The widget draws; every decision (may Send be pressed, what does this failure say, which options may a
permission dialog show) is made in [`@lotsman/core`](../core/README.md). The host brings the window, the
session list, the menu and the preferences. The full walkthrough, from data directory to shutdown, is
the [host guide](../../docs/embedding.md); the design of the split is
[ADR 0001](../../docs/adr/0001-lotsman-as-an-embeddable-widget.md).

Requires GJS with GTK 4 and libadwaita. The agent is the person's own (Claude Code, opencode, Pi), or the shipped or
downloaded opencode.

## Install and import

```bash
npm i @lotsman/widget @lotsman/core @lotsman/acp @lotsman/session \
  @girs/adw-1 @girs/gdk-4.0 @girs/glib-2.0 @girs/gobject-2.0 @girs/gtk-4.0 @girs/pango-1.0
```

The `@girs/*` type packages are peer dependencies (`^5.4.0`); the widget itself loads GTK 4 and
libadwaita from the system at run time. It ships TypeScript sources and `.blp` templates, so the host
builds with gjsify (which compiles Blueprint). A plain `tsc` consumer needs
`"allowArbitraryExtensions": true` in its tsconfig, for the `.d.blp.ts` declarations next to the templates.

```ts
import { LotsmanChat } from '@lotsman/widget';
```

`.` is the public entry. Two further sub-paths exist for lotsman's own tests (`@lotsman/widget/tool-line`,
`@lotsman/widget/permission-dialog`); a host does not need them.

## Minimal example

`EmbeddedChat` is the chat with everything about agents done ([ADR 0062](../../docs/adr/0062-a-hosts-limits-for-every-agent.md)):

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
    // Your own words for your own tools. `null`: Lotsman's.
    toolPresenter: (call) => (call.title?.endsWith('add_note') ? { title: 'Write a note' } : null),
    onNotice: (line) => console.error(`assistant: ${line}`),
    ...more,
  });
}
```

- It takes the agents found on the computer, with the picker when there is more than one, and the shipped opencode
  where there is none. If nothing is there, one page with one button says what it downloads, how large it is and from
  where.
- **Agents have your `mcpServers` and nothing else**: no shell, no files, nothing of the person's settings. An agent
  that cannot be held to that is not offered, and the card says why. To give this up, write `limits: 'none'`.
- It keeps the conversations in `dir` (`chat.sessions`), and what New Chat last used. `newChat` sets a working folder;
  without it, it is an empty one in `dir`.
- `setting`, `accounts` and `pinned` go to `AgentSetup` (`chat.setup`): the agent the person set as default, their
  accounts, one agent for a test. Every other option is one of `LotsmanChat` below. `onChat(chat)` gives you the
  `LotsmanChat` once it is there. Await `chat.ready` in a test.
- `chat.look()` looks again after the person installed something.
- Close the window only after `await chat.shutdown()`: it ends the agent's program.

`LotsmanChat` is the chat alone: you find the agent, store the conversations and set `limits` yourself. `AgentSetup`
and its `chatOptions()` (`@lotsman/core`) are what `EmbeddedChat` uses for that.

This is from [`examples/embed`](../../examples/embed/README.md), a finished app that CI builds from the packed packages
and drives. The rest is in the [host guide](../../docs/embedding.md).

## `LotsmanChatOptions`

`new LotsmanChat(options)`. Only `agent` and `newChat` are required.

| Option | Type | Meaning |
|---|---|---|
| `agent` | `AgentCommand` | The agent to start on the first prompt, and the one a login is for. Required even when nothing was found (see `noAgent`). |
| `agentSource` | `'host' \| 'bundled'` | Which copy `agent` is; what a new conversation's record names. Default `host`. |
| `newChat` | `{ cwd: string; home: string \| null } \| null` | Where a new chat runs, and the home it is abbreviated against (`~/…`). `null`: no directory was found; `newChat()` does nothing and `hasNewChat` is `false`. |
| `createSession` | `(record: SessionRecord) => void` | Write a new conversation's record. `SessionStore.create`. |
| `appendTurns` | `(sessionId, entries) => void` | Persist streamed transcript lines, once per arriving batch, in order. `SessionStore.append`. |
| `resolveAgent` | `(id, source, account?) => Promise<RecordedResolution>` | The agent a stored session names, on the copy and the account that held it: `resolveRecorded`. Leave out to run every session on `agent`. |
| `mcpServers` | `readonly McpServer[]` | Your MCP servers, sent unchanged in `session/new` and on reattach. Never read by lotsman past `type`. |
| `showTool` | `{ server, tool, ours? }` | The tool in one of your servers that shows data as a card: `showTool()` of `@lotsman/core`. Absent: its calls are ordinary rows. See [embedding](../../docs/embedding.md#data-as-cards-showtool). |
| `noAgent` | `{ kind: 'no-agent', … }` | Nothing was found: Send is off, and `showNoAgent()` shows the `noAgentPage`. Take the value from `emptyStateView`. |
| `closedPage` | `Gtk.Widget` | Your "nothing is open" page. Absent: that state renders nothing. |
| `noAgentPage` | `Gtk.Widget` | Your page for that, for example `FirstRun`'s `widget`. Absent: that state renders nothing. |
| `gate` | `(question) => 'ask' \| 'decline' \| Promise<…>` | Your permission policy, asked **before** the person. See below. |
| `modelPolicy` | `(model: string) => 'allow' \| 'deny'` | Which models your data may reach. Absent: every model, which is lotsman's own window. See below. |
| `limits` | `HostLimits` | Hold every agent to `mcpServers`: no shell, no files, no web, nothing of the person's settings, each call asked about ([ADR 0062](../../docs/adr/0062-a-hosts-limits-for-every-agent.md)). Absent: `gate`, `hostTools` and `confirmTool` see only what the agent asks about, and opencode asks about nothing. |
| `hostTools` | `HostToolPolicy` | The tools you confirm yourself (`hostConfirmed`), and whether an always-allow is the agent's to remember or lives one session (`alwaysAllow`). See below. |
| `confirmTool` | `(question) => boolean \| Promise<boolean>` | Your own dialog for a `hostConfirmed` tool. `true` approves one call; everything else declines. See below. |
| `toolPresenter` | `(call: ToolCallView) => ToolPresentation \| null` | Draw your own MCP calls in your words. Absent: every tool row is lotsman's. See below. |
| `providerOnboarding` | `boolean \| 'in-warning'` | Off by default. On: a new chat with no provider connected shows "Connect a provider" first. `'in-warning'`: no page; the warning about a free model offers it. |
| `notOffered` | `readonly NotOffered[]` | Agents that are here and cannot be used in your app; the new chat's card names them with the reason. From `offeredUnderLimits`. |
| `adapterReadyAtOnce` | `boolean` | A newly installed adapter can be used without a restart: you call `setAgents` from `onAdapterInstalled`. |
| `allowCustomProviders` | `boolean` | Off by default. On: `providerSettingsPage()` lets the person add and remove custom providers (local models, any OpenAI-compatible endpoint). Off: the page lists them read-only. |
| `talkView` | `TalkViewOptions` | Off by default. A second face for talking: the last exchange in large type, one large button, a place for a widget of yours. Needs `conversation`. See [embedding](../../docs/embedding.md#read-the-answers-aloud-speech). |
| `onConversation` | `(record, current) => void` | A new conversation has its session and record; list it. Runs before the widget updates its own view. |
| `onNotice` | `(message) => void` | A line from the agent that is not a transcript entry (it is also logged). |
| `now` | `() => string` | ISO clock for transcript timestamps. Default is the real clock; inject one for screenshots and tests. |

### `gate` can only add restrictions

The agent asks permission through `session/request_permission`. Without `gate`, every question is put
to the person in a dialog. With it, your function sees the question first (`question.view` has the tool,
its kind, locations and raw input) and answers one of two words:

- `'ask'` — show the dialog; the person decides.
- `'decline'` — answer the agent without asking: the question resolves as not answered (`null`), which the
  agent sees as a cancelled request.

There is **no answer that approves.** A host may narrow what the agent gets ("never in this directory",
"not while unattended"); it cannot hand out an approval nobody gave. The gate is fail-closed: a throw, a
rejected promise or any value other than the literal `'ask'` counts as a decline. `HostGateAnswer` is the
type of the two words.

### `modelPolicy` blocks the send, it never switches the model

Your app's data reaches the model the agent is configured to use. If some of that data must not leave
for some destinations, say so once:

```ts
import { denyFreeHostedModels } from '@lotsman/core';

new LotsmanChat({ …, modelPolicy: denyFreeHostedModels });
```

A `ModelPolicy` is `(model: string) => 'allow' | 'deny'`, called with the agent's own model id
(`openrouter/qwen/qwen3-coder:free`, `anthropic/claude-sonnet-4-5`). Three things happen with one set:

1. **Denied models are not offered.** The composer's model dropdown lists only what you allow, and the
   model-refusal dialog's **Choose another model** is withheld when nothing is left to choose.
2. **A denied model blocks the send.** The composer turns Send off and says why; the prompt does not
   reach the agent. Lotsman **never picks a different model for the person** — a silent switch is a
   different conversation with a different model, made by nobody.
3. **The check runs again whenever the agent reports a configuration change**, not only at startup.

**Fail-closed, including the model nobody named.** A policy that throws is a deny. A model the widget
cannot identify — an empty id, or an agent that reports no model control — is a deny too. Before the
first prompt nothing is known yet and Send stays on (the first prompt is what starts the agent), but
the controller checks again once the agent has answered and refuses to send if the model is denied or
still unnamed.

`denyFreeHostedModels` (from `@lotsman/core`) denies what `isFreeModel` calls free, which is the same
classification `lotsman listen` has used since ADR 0003: any id ending in `-free`, plus the few free ids
without the suffix (`FREE_MODELS_WITHOUT_SUFFIX`), plus an empty or blank id. Every one of them may keep
what it is sent and train on it. Free also means hosted: the prompt goes to whoever runs it.

**Under `limits` opencode's free models are denied without a policy**, because they do not answer an agent held to
the host's tools (ADR 0062). If an agent offers nothing else, the chat asks for a provider. If it starts on a denied
model and has an allowed one, a local one for example, the chat starts on the first allowed one. The row shows it before
the first message, and what the person chose earlier comes first. This is the only time Lotsman takes another model.

**Without a policy and without `limits` the widget warns instead.** While a free model is in use, a card above the composer
shows `FREE_MODEL_WARNING`. The person can close it; it comes back when they pick another free model
and in the next conversation. With `denyFreeHostedModels` there is nothing to close: the prompt is
refused.

**A well-formed id the classification has never heard of is allowed**, deliberately. Denying the
unknown reads safer and is unusable: the classification knows two exact ids and one suffix, so
"unknown" is nearly every model an agent reports, *including every paid one*, and a widget with no
allowed model left asks the person to pick something that does not exist. If your data needs certainty
rather than a known-bad list, pass an allowlist: `allowOnlyProviders(['anthropic'])` from `@lotsman/core`
allows only ids whose provider (the part before the first `/`) is listed, exactly, and denies every other
id, however new — it does not look inside a provider, so pair it with `denyFreeHostedModels` where
that matters. Or write your own predicate; it is the same one-line option. The genuinely uncertain case, "which model is even in
use?", is caught by the fail-closed rule above and not by this one.

### `hostTools`: the tools you confirm, and an always that ends with the session

Two rules about tool calls, both decided in `@lotsman/core`'s `host-tools.ts` and both independent:

```ts
new LotsmanChat({
  …,
  hostTools: { hostConfirmed: [{ name: 'shop.place_order' }, { kind: 'delete' }], alwaysAllow: 'session' },
  confirmTool: async (question) => await myPinDialog(question.view),
});
```

**`hostConfirmed` is the one host hook that is not only a narrowing — and lotsman still approves nothing.**
A listed tool never reaches lotsman's dialog and `gate` is not consulted for it; `confirmTool` is asked
instead, with the same `PermissionQuestion` the dialog would have drawn. A `true` is answered with the
agent's own **`allow_once`** and nothing wider, so the next call asks you again — an approval that
lasted a session would be the PIN asked once and then never again. An agent that offered no `allow_once`
gets no approval at all (the request is cancelled) and you get one notice saying why. `false`, a throw,
a rejected promise and a missing `confirmTool` are all a decline, with the agent's narrowest rejecting
option.

A rule matches on `name`, on `kind`, or both ANDed. `name` is compared against the agent's title **and**
against each MCP name the call carries (`server.tool` and `tool`) — exactly, trimmed and case-folded,
never as a fragment. A rule with neither field matches nothing and is reported once through `onNotice`.

**`alwaysAllow: 'session'`** changes who remembers an always. ACP has no lasting-approval answer: lotsman
sends an option id and the agent decides whether to ask again, which can outlive your window. Under
`'session'`, **Always allow** goes out as the agent's `allow_once` and lotsman keeps the always itself — in
memory, keyed by the ACP session id plus the tool's kind and MCP name, written nowhere, gone with the
conversation and with the process. Where the agent offers no `allow_once`, the button is withdrawn
rather than shown as a promise lotsman cannot keep that narrow. A `hostConfirmed` tool is never covered by
such a grant: the host is asked first, which is the order and the point. Default is `'agent'`.

### `toolPresenter` renames a row, it never restatuses it

Every tool line in the transcript written by this version carries a structured record: ACP kind, title, status,
the input up to 8 KiB (larger is replaced by `rawInputOmitted: true`), and `mcp` — the MCP tools the
call reached. For opencode's code-mode `execute`, `mcp` comes from the agent's own report once the call
completed (`source: 'reported'`, with `input` and `status`), and from reading the code while it runs
(`source: 'code'`, names only). The presenter gets the call folded across all its lines so far:

```ts
toolPresenter: (call) => {
  const order = call.mcp.find((m) => m.server === 'shop' && m.tool === 'place_order');
  return order ? { title: 'Order placed', subtitle: String((order.input as { sku?: string })?.sku ?? ''), icon: 'cart-symbolic' } : null;
},
```

`null` draws lotsman's row. **The status stays the agent's**: a host that could restyle a failed call
could hide that it failed. A presenter that throws, or returns no non-empty `title` or a field of the
wrong type, falls back to lotsman's row and logs one `lotsman:` warning — a broken hook must never make a
tool call vanish. **Under `limits` the question about a call has the same words on top**, with the real name (`shop.place_order`)
and the input below them; if the presenter has none, the question is as before. Without `limits` the name in a question is
the agent's to choose, so it is never replaced. Lines written by older lotsman versions carry no record and never reach the presenter.

### Host entries

`chat.appendHostItem({ type, text, data?, icon? })` records something your app did into the open
conversation — kind `'host'`, persisted through `appendTurns` like any line and shown on resume as a
small row with your icon. `data` is yours and must be JSON (no functions, `Map`, `BigInt` or cycles) and
small (8 KiB). It rejects when you passed no `appendTurns`, when no session is open yet (a new chat is
filed after its first prompt), or when `type`, `text` or `data` is unusable, instead of drawing a row that
would be lost.

### `providerOnboarding`

When on, the widget starts a private login server once (bounded to 10 s) to read which providers the agent
has connected. It shows **Connect a provider** only if the agent reports none; browser login and API key
are offered with provider counts, plus **Use free hosted models**, labelled as time-limited and sent to
the hosting provider. Under `limits`, or with a `modelPolicy` without free models, that button is **Not Now**. An unreadable state shows the ordinary chat, unless
the agent has said that it offers nothing that may be used here. The page is an offer, never a wall.
After a successful login the agent restarts. Nothing here reads or keeps a credential. Core's
`probeConnections` and `onboardingView` are the pieces, if you want the signal elsewhere.

### Provider settings

`chat.providerSettingsPage()` returns an `Adw.PreferencesPage` (name `providers`) for your own
preferences dialog; `chat.openProviderSettings()` presents the same page in a dialog of its own. The
page lists the connected providers (**Connect…** opens the login dialog, **Log out** asks first), the
custom providers (add and remove only with `allowCustomProviders`) and the privacy notes: which
providers keep data, and what a free hosted model sees. With a `modelPolicy`, a provider the policy
denies is left out of the login dialog and listed as "not used by this app" here.

The page starts a private login server when it is shown and stops it when it is hidden. A change
restarts the agent, or applies from its next start when a turn is still running. Custom providers are
written only for a **bundled** opencode (lotsman's own `lotsman-providers.json`); a host opencode's
configuration is the person's, so the page shows it read-only. All of the logic is core's
`ProviderSettingsController`; the page only renders it.

### Mounting the two pages without the chat widget

`createProviderSettingsPage(options)` and `createOnboardingPage(input, handlers)` build the same two
pages for a host that wants them in its own preferences dialog and its own welcome screen. The factory
owns the wiring in both directions — `LotsmanChat` calls it too — so a host's page cannot read the
provider file, start the login server or apply `modelPolicy` differently from lotsman's own.

`createProviderSettingsPage({ agent, modelPolicy?, allowCustomProviders?, connect(done), onChanged?() })`
returns a `ProviderSettingsPage` whose `.page` is the `Adw.PreferencesPage`. `connect` opens your login
dialog and calls `done()` once a login was stored; an `onChanged` that throws is reported on the page.

`createOnboardingPage(input, { onConnect, onContinue })` returns an `OnboardingPage` whose `.widget` is
the `Adw.StatusPage` — **or `null`**, which is `onboardingView`'s answer that the ordinary chat is the
right page, and not a value a host should derive itself. The `OnboardingInput` needs `connection:
ConnectionFacts` from `probeConnections(agent)`; that call costs one private login server, briefly, and
anything that fails, times out or is aborted is `unknown`, which means show the chat.

## `LotsmanChat` members

| Member | Use |
|---|---|
| `open(record)` | Show a stored session. Spawns nothing; the agent starts on the first prompt. Takes `record.turns` as given. |
| `newChat()` | The empty composer; the first prompt creates the session. Keeps a draft. No-op when `hasNewChat` is `false`. |
| `hasNewChat` | Whether a new chat has a directory to run in. Disable your own control when `false`. |
| `showNoAgent()` | Show your `noAgentPage`. |
| `hasLogin`, `openLogin()` | Whether a login can run at all, and open the login dialog. After a login the agent restarts. |
| `providerSettingsPage()`, `openProviderSettings()` | The provider settings as a page for your dialog, or in a dialog of their own. See above. |
| `prompt(text)`, `clearDraft()`, `stop()` | Drive the composer from code. |
| `snapshot`, `turnRunning`, `agentRunning`, `hasChat`, `openSessionId`, `sendReason` | Read-only state, for enabling your own controls. |
| `dismissPermission(reason)`, `closePermission()`, `closeFailure()`, `closeLogin()` | Take a dialog down, e.g. when your window closes. Call `dismissPermission` first so the reason is recorded. |
| `appendHostItem({ type, text, data?, icon? })` | Record a line of your own in the open conversation. Returns `Promise<void>`; rejects with no session open or no `appendTurns`. See above. |
| `shutdown()` | **Async.** Aborts the onboarding probe, cancels the running turn, waits, then terminates the agent. Call it from your window's close path and wait for it. |

`stageOnboarding`, `stagePermissionRequest`, `stageConfigOption`, `openModelDropdown`,
`chooseModelInDialog`, `hasModelControl`, `permissionAsked`, `streamed` and `failureShown` exist for
lotsman's own dev fixtures and screenshots ([dev-fixtures](../../docs/dev-fixtures.md)); a host does not
need them.

`shutdown()` order matters: it cancels first so the agent can answer `cancelled` and flush, and
terminates only afterwards. Terminating first would lose the work of the turn in flight.

## Other exports

| Export | What it is |
|---|---|
| `HostGateAnswer` | `'ask' \| 'decline'`. |
| `initWidgetI18n(dir?)` | Names the directory with the compiled catalogues, once, before the first widget. See [the guide](../../docs/embedding.md#translations). |
| `LotsmanChatOptions` | The options above. |
| `ToolPresenter`, `ToolPresentation`, `ToolCallView`, `McpCall`, `HostItem` | The types `toolPresenter` and host entries use. |
| `providerOffered(policy, id, models?)`, `ModelPolicy` | Whether a `modelPolicy` lets a chat use any model of a provider; the login dialog and the settings page filter by it. |
| `HostToolPolicy`, `HostToolMatch`, `AlwaysAllowScope`, `PermissionQuestion`, `PermissionView` | The types `hostTools` and `confirmTool` are written in. |
| `createProviderSettingsPage`, `ProviderSettingsPage`, `ProviderSettingsPageOptions`, `ProviderSettingsHooks` | The provider settings page, for your own preferences dialog. See above. |
| `createOnboardingPage`, `OnboardingPage`, `OnboardingHandlers`, `OnboardingView`, `OnboardingInput` | The onboarding page, for your own welcome screen. See above. |
| `probeConnections`, `ConnectionFacts` | Which providers the agent has connected, read from a private login server that is closed again at once. |
| `CSS` | The widget's class-name map, for a host that styles its own widgets next to the chat. The stylesheet itself is installed by `LotsmanChat`; a host needs no CSS of its own. |

## Related

[`@lotsman/core`](../core/README.md) · [host guide](../../docs/embedding.md) · [design](../../docs/design/README.md)
(what the widget looks like, with screenshots) · [login](../../docs/login.md)
