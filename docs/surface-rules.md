# Surface rules: hooks, failure dialogs, permission dialog

Moved from `AGENTS.md` (issue #15, context budget). Every rule below still holds; AGENTS.md keeps a one-line summary of each. Measurements and knobs: [dev-fixtures.md](dev-fixtures.md).

## Watching a turn without a model

`scripts/stand-in-agent.mjs` is a real ACP peer over stdio — real framing, real method names, the
`fork` marker `opencode acp` sends and the v1 schema does not define — and `LOTSMAN_APP_AGENT=stand-in`
selects it: it is reachable through the dev hooks and **not** in `LAUNCHERS`, which is the table of
programs a person installs.

**Every knob, every recipe and every measured GTK fact is in
[docs/dev-fixtures.md](dev-fixtures.md)** — the stand-in's turn knobs, its three permission-option
knobs, the config row's four values and its two known limits, the per-session option cache, the failure
knobs (`LOTSMAN_STANDIN_AUTH` / `LOTSMAN_STANDIN_PROMPT_AUTH` / `LOTSMAN_STANDIN_NO_RESUME` / `LOTSMAN_STANDIN_USAGE`), and
[the two kinds of GTK probe](dev-fixtures.md#probes) with the commands that print the numbers. Two
rules that change behaviour stay here:

- **`LOTSMAN_STANDIN_CHUNKS` takes a prefix** of the stand-in's four fixed sentences, so its default is `4`
  and a value above it is the same four sentences. It is a knob for a *shorter* answer — a reply still
  arriving, where the newest bubble is below the fold — and the default was `5` against a list of four,
  which read as a knob that could grow and could not.
- **A hook set to `0` or `false` is off**, in lotsman and in the stand-in alike, so there is one rule
  for "is this on" in the repo. The reading rules are in `frontends/gui/hook-value.ts`, not in
  `hooks.ts`: `readHooks` imports the framework's reader, whose barrel imports `Adw`, so a test that
  imported it could not run on Node at all — and the rules (unset, empty, `0` and `false` are off; a
  comma list keeps its order and drops its blanks) are the part a future key gets wrong. One rule, two
  copies: the stand-in agent has the same `flag()` and cannot import this file, so it is copied and
  both files say so.

## The states only a hook can reach

**Five pointer-only controls, and a hook for each** — `LOTSMAN_APP_STOP`, `LOTSMAN_APP_STOP_ESCAPE`,
`LOTSMAN_APP_DISMISS_FAILURE`, `LOTSMAN_APP_CHOOSE_MODEL`, `LOTSMAN_APP_SWITCH=id[,id…]`, what each does and the
measurements that forced a hook rather than a pointer are in
[docs/dev-fixtures.md](dev-fixtures.md#the-five-pointer-only-controls). What stays here is the rule
they all follow: every one goes **through the surface** (the composer's own `clicked`,
`dismissPermission('dismissed')`, the dialog's own `close()` and its own `response` signal, and `#open` —
the same call a sidebar row makes) rather than around it, so a screenshot is of the window and not of a
re-implementation.

**Dialogs only for failures that force a decision.** Plan §6 asks for the auth trap and the reattach
refusal to be *shown*, and `@lotsman/core`'s `failure.ts` is where that is decided: `failureKind` classifies an error
by its **type and the turn state** (`RpcError` -32000, `UnsupportedCapabilityError`,
`FailureContext.promptSent`), never by its wording; `failureNotice` returns a dialog for `auth`
and `unsupported` and **`null` for `start`**; `model` and `rate-limit` ask for no decision and become
one banner per session over the composer (`limit-notice.ts`), gone on a model change, an answered turn
or the end of the named limit — a bad command or a handshake timeout is already the
composer's caption.

**A message that never reached the agent is said so on record** (`delivery.ts`). It is written down before it is
sent, so a start that failed left it looking like any other. A later `system` line with a `delivery` field names
it by its `at`: `missed`, `stopped` (the person's Stop during the handshake), `returned` (the agent takes no
pictures, the words are back in the entry) or `sent`. `why` beside `missed` is the kind of the failure: a session that
wrote the message is told of it (`sent-messages.ts`, ADR 0035). The bubble shows **Not delivered** with **Send again**. The
next message the person sends takes every `missed` one along, in order, as one turn, and so does a tap on one;
never a message of another session, a notice or a continuation. The session reads the words from its own record
and takes only what that calls undelivered, whoever asks (`sendable`). Not taken along by themselves: stopped
ones, commands, other sessions' messages and those whose pictures are gone with a restart. Last messages without
any mark, from an older Lotsman or a crash, read **Not answered** and go out together on a tap only: the agent may
have had them. A chat without a session has no record, so its first message goes back into the entry.

**A chat whose folder is gone has a card over the entry** (`restore-folder.ts`, ADR 0045), from the moment it is
opened: **Create the Folder and Go On**, and **Choose Another Folder…** for an agent that was measured to load a
session elsewhere. It has no close button, because no message goes out before there is a folder. The tap sends
what waits (`waitingToGoOn`), else the window continues a turn that was cut off, else nothing is sent. The card
about an unanswered question has the first button too.

**A failed turn is on record, a banner is not** (`turn-failure.ts`). A refusal of a *sent* prompt, and a turn
that ended with nothing in it, write one `system` line with a `failure` field: what happened, the agent's own
reason, when a limit ends. The chat draws it in the person's language with **Send again** under it while it is
the newest thing said, and the session list marks the row (`lastTurnFailed`). The incident: a provider's usage
limit was refused in a chat the person had just left. Hidden and idle, the chat was retired (ADR 0015) and its
banner with it, because `failureUnseen` counted dialogs only; they came back to their own message and nothing
else. The chat is still retired, for a limit can last for weeks and its agent process with it. Opening the
conversation builds the banner again from the record (`noticeOnRecord`), unless the person closed it or picked
another model (`LimitMemory.settled`, the window's). Its button then loads the session first, for the model list.
A turn is **silent** (`isSilentTurn`) only if it brought no text, thought, tool call, plan or compaction, was
not stopped, has no background work running, and was not a slash command, which may have nothing to say.

**Why a provider refused is passed on, not guessed** (#598). opencode sends the sentence of a 400 or 404 whole, link
included; of a 401 or 403 only `-32000` and no reason, whether the login is missing or the account may not use the model. So the
row and `lotsman_session_read` (`reason`) say what came, the links (`linksIn`) are buttons, and the banner names every cause.
`reason` is the session's text: it is withheld with the answer, and a notice carries the kind only.

**A model that declines, and a model the agent moves to** ([ADR 0043](adr/0043-session-notices.md)).
`stopReason: 'refusal'` is a failed turn with a banner that offers another model. Its explanation is told by
`messageId`, not by its words, and sits behind a disclosure with its ids. "Now running on X" is written when a
`config_option_update` during a turn changes the model; the notice right before it is folded into that row.

**`'auth'` and `'model'` are told apart structurally, because the wire cannot** ([issue
#2](https://github.com/JumpLink/lotsman/issues/2), measured in
[docs/dev-fixtures.md](dev-fixtures.md#ku_standin_prompt_auth1--the-same-error-code-a-different-kind)):
a **geo-blocked provider 403** reaches `session/prompt` as the login trap's own `-32000`, so matching the
message is one reword from wrong and matching the code is *already* wrong. What survives is whether a
prompt had gone out — `AgentSession.#promptSent`, as a **required** `FailureContext.promptSent`, so a new
call site cannot omit it and get the login-trap advice back. **A login that expires mid-turn lands here
too**, which is why the notice names *both* remedies in provider-neutral words. This path keeps the agent
(`agentStatus` reads `kind === 'model'` as attached) and the config row, whose model dropdown the one
button opens, and writes no transcript line — the agent answered, so `agentExitedEntry` would be one.

**Free models are detected, sorted first and warned about — never chosen, never listed by hand.**
`isFreeModel` (`packages/core/src/free-models.ts`) is a rule over the id the agent sends: the `-free`
suffix plus `FREE_MODELS_WITHOUT_SUFFIX` (`opencode/big-pickle`). A hand-kept id list rotted in two weeks
(2 of 12 on 2026-10-16), so none comes back. `freeModelFirst` applies it to a **model** control's values
only, keeping the agent's order inside both groups — the one named exception to "the agent's order is the
order it sent". A long list is grouped by provider (`model-list.ts`): there they are first in their group and marked
*Free*, a large group is folded, and every model stays in one. It never selects, hides or probes: plan §3 rejected those, a default rots, probing burns
quota. **Every free model in use earns `FREE_MODEL_WARNING`** (no zero-retention claim, for any model);
the widget shows it above the composer, and closing it holds for that model in that conversation only
(`freeModelWarningDue`) — no "never again". A host that must not reach a free model passes
`denyFreeHostedModels`, which is a refusal, not a dismissible note.

**Once per failure, and never over a window that has moved on.** Two more functions in the same file
answer the two questions a surface asks on every state move, and both are needed: `failureToShow` is
`null` for a failure **this window has already shown** — compared by the attachment's *identity*, not
by "is a dialog up right now", because a dismissed dialog closes itself and `attachment` stays `failed`
until the next attach, so a dialog up/down guard re-opens it on the next emit — and `staleDialog` is
`true` for anything that is not the failure that was shown, so an attached agent or another session
takes a modal down rather than leaving it swallowing the close button. Identity rather than a "have I
ever shown one" flag, because `AgentSession` builds a **new** attachment per failure and a genuine
second failure has to be shown.

**Two refusals, two buttons.** `auth` offers **Log in…** (opencode only, `@lotsman/core`'s `login/`, [docs/login.md](login.md)): the
agent's own browser login or an API key (kept by the agent) through a private `opencode serve`, `LoginController` (no widget) under `login-dialog.ts`; lotsman
stores no credential, and `restartAgent()` makes the next prompt read the new one. Without that login (another agent,
a host opencode in a Flatpak) the dialog names the agent’s own login command. The `'model'` banner and the `'quota'` dialog offer **Choose another model**: it
opens the row's dropdown and picks nothing, and `failureAction` withholds either button when the window cannot do it.

**The permission dialog, in two halves.** `LOTSMAN_STANDIN_PERMISSION=1` is the *agent's* own mid-turn
`session/request_permission`, carried over the real stdio chain, with **all four option kinds on the
wire** — so a screenshot shows lotsman's ordering, labels, styling and focus rules acting on the full
set the agent offered, `*_always` included. `LOTSMAN_APP_PERMISSION=1` is lotsman's side: it puts a fixture
request through **the same gate** the agent's requests go through, so a screenshot shows the gate's
behaviour rather than a dialog built for the screenshot. It is a fallback, not a competitor, and it
waits by polling for the gate to be asked rather than for a fixed delay (`window.ts`) — a fixed delay
would either beat the agent's question or lose to it. The dialog's behaviour, the two halves and the
measured GTK facts behind it are in
[docs/dev-fixtures.md](dev-fixtures.md#the-permission-dialog); what it does and does not do is
decided in `packages/core/src/permission.ts` and tested on both runtimes, while the widget only renders.

**Lotsman owns the button order** (`orderOptions`): the rank, the three orders it produces and the two
measured GTK facts that fix them are in [docs/dev-fixtures.md](dev-fixtures.md#gtk-behaviour-moved-from-agentsmd).
The rules that survive here: the first added button is the bottom one and the last added is the topmost,
so **both end slots are a decline**; `buildDialog` names `default_response` explicitly rather than letting
the add order choose it; and `show()` grabs the focus.

**The button labels** are lotsman's four short sentences; the agent's own names are not on them
(captions moved to the body as `agentNames` in [docs/dev-fixtures.md](dev-fixtures.md#gtk-behaviour-moved-from-agentsmd)). A button label must fit one line.

The phone floor is 360 px (`WINDOW_MIN_WIDTH_PX` in `constants.ts`), and it is the width
`Adw.NavigationSplitView` stops at on its own — not a preference. Narrower than that the window is
unusable. [docs/dev-fixtures.md](dev-fixtures.md#gtk-behaviour-moved-from-agentsmd) has the
reproduction sweep and the cost to the config row.

## Why the test run is dual

**GJS is mandatory, not optional.** A pure Node test would be green and would not answer the real
question. Both runtimes, as in curlew and beifahrer:

- **Node**: fast, injected `Transport` and `FixtureAgent` (`app/tests/support/fixture-agent.ts`), no
  subprocess. The fixture is a real ACP peer, not a mock — it speaks the protocol including the
  inconvenient parts (a `_meta` bag it invented, a mid-turn `request_permission`, a paginated
  `session/list`), so a client that only passes against a polite peer is not tested.
- **GJS**: one integration test that proves the real stdio chain against a real agent
  (`lotsman-cli test:real-agent`).

If a change makes the Node run impossible, the change is in the wrong file — that dual run is the
entire point of the `packages/acp` ↔ `app` split.

## Queue and Esc

- While a turn runs the entry stays editable and Enter queues. The one button is Send while idle,
  Stop while a turn runs and nothing is queued, and Send now while a turn runs and a message is
  queued (`composerView`, `send-now`): it interrupts the turn and the queue sends at once. No second
  Send-now button. Queued messages are rows above the entry, each removable.
- The running turn's sentence ("Working — the agent is answering.") is not under the entry: it is
  `ComposerView.turnNote`, small and dim under the newest bubble, gone when the turn ends. Cancelling a turn never empties the queue; the next
  message is sent as soon as the cancelled turn ends. Clearing is its own button.
- Esc is decided in one place (`EscapeArbiter`): speaking → stop speech only; turn running → first
  press shows a 1.5 s hint, second cancels; idle with a conversation → end it. Never bind Esc
  elsewhere for these.
- A spoken utterance goes into the queue and never into the entry. The microphone is closed only
  while Lotsman speaks.

## The microphone button

- A press shows its state in the same call: a CSS class only. Never change sensitivity or swap a
  widget inside a gesture handler (#144); everything else is deferred to idle.
- Hold = dictation (error colour), tap = conversation (accent colour), working or speaking = neutral.
  Each mode has its own icon and accessible label; colour is never the only signal.
- A conversation replaces the entry row with the level view and returns focus to the entry when it
  ends. Respect `gtk-enable-animations`: no animation-only state.
- Nothing may block the main loop for more than a frame: the first recogniser open (about 6 s on the
  phone) is a known exception and an open item, not a pattern.

## Motion costs a whole frame

- Anything that moves (a spinner, a pulsing bar) redraws the window at 60 frames a second, and every
  frame walks the whole transcript in the renderer: about 10 ms with 1,750 rows on the phone, so one
  spinner held a core at about 60 % while nothing else happened. Measured with
  `app/tests/probes/idle-load.ts`, which reports CPU, frames and layouts per state.
- So nothing that can stay on screen for minutes moves: the task strip draws still icons
  (`taskIcon`), and the line of a running turn (`working-note.ts`) has three dots that step twice a
  second on the timer of its clock, with no transition between the steps. A turn runs most of the time
  the app is in use, so it may cost no more than a still window plus two frames a second; the probe
  fails above 3 frames a second.
- What comes and goes above the composer moves the conversation, so it may not follow every event: the task strip
  shows a task once it has run for five seconds and stays for a moment after the last one (`task-strip-pace.ts`).
- Every built row costs every changed frame, on screen or not, so the transcript builds a window: the
  newest 150 items on open (40 in the first frame, the rest a few per frame, never while the view moves:
  `fillStep`), 50 older ones per step when the reader rests near the top or presses "Show
  earlier messages", and a following view drops its oldest rows again once it holds 200
  (`core/transcript-window.ts`). Nothing is filtered: every item is reachable by scrolling. At 5,000
  entries this took a streamed chunk's frame from 63 to 9 ms and the open from 0.9 s + a 4 s first
  frame to 0.1 s + 0.3 s (`app/tests/probes/long-transcript.ts`).

## Ending a conversation by silence

- The default is 30 s (`conversationIdleSeconds`, 0 = never). The last 5 s show a text and a draining
  bar; speech or a tap cancels it. Never end a conversation by silence without that warning, and never
  make the warning a sound or a colour alone.
