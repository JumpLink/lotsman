/**
 * The dev hooks — the states that can only be reached by a pointer, and so need an env var to be
 * verifiable at all.
 *
 * This is not a debug leftover and the reason is measured. gjsify's devtools plane over `gdbus`
 * cannot type into an entry (`SendKey` takes accelerators, not text), **cannot operate a combo
 * row** (`ActivateWidget` on an `Adw.ComboRow`'s internal list row reports `true` and changes no
 * selection), and **cannot dismiss an `Adw.AlertDialog`** (its response buttons report `true` and
 * emit no `response` — measured on the permission dialog too). A pointer is no substitute: under
 * Wayland `XTestFakeMotionEvent` does not move the pointer, and under `GDK_BACKEND=x11` a dialog is
 * mapped but never painted. So a config dropdown, a permission answer, a stopped turn, a dismissed
 * failure dialog and a session row are five things a screenshot of the running app cannot reach from
 * the outside. Without a hook they are the parts of this surface that are written and never checked.
 *
 * Read from the environment at startup and passed down, rather than read at the point of use: a hook
 * that is read late can be flipped between two states inside one run, and a test that says
 * "with the hook set, this state is reachable" has to mean one thing.
 */

import { readAppDevHooks, type AppDevHooks } from '@gjsify/adwaita-app';

import { DEV_HOOK_PREFIX } from './constants.ts';
import { hookFlag, hookList, hookValue } from './hook-value.ts';

/** What the hooks framework gives us: `view`, `file`, `debug`. */
export type FrameworkHooks = AppDevHooks;

/** What this surface adds on top, and why each one exists. */
export interface LotsmanHooks extends FrameworkHooks {
  /**
   * `LOTSMAN_APP_SESSION` — open this session id at startup.
   *
   * Without it the only reachable state is an empty window, because selecting a session needs a
   * click. A surface whose interesting half cannot be opened without a mouse is a surface whose
   * interesting half is untested.
   */
  session?: string;

  /**
   * `LOTSMAN_APP_AGENT` — which agent this window talks to. Unset means what the CLI resolves: the saved setting if available, else the bundled copy, else the person's own install.
   *
   * Not an `AgentCommand` and not a path: an *agent id*, resolved in `core/agents/dev-agent.ts`. The
   * two accepted values are a real launcher (`opencode`) and `stand-in`, the dev fixture — and the
   * fixture is the reason the hook exists at all, because a real turn costs a model call and is not
   * reproducible, so every running/streaming/stopped state in this window is looked at against it.
   * An unknown id falls back to the default with a line in the log rather than refusing to start.
   */
  agent?: string;

  /**
   * `LOTSMAN_APP_PERMISSION` — put a `session/request_permission` in front of the real gate at startup.
   *
   * The dialog is the **reason this project exists**: a modal that must appear, must show what the
   * agent wants to do, and must fail closed on Escape. None of that is observable from outside
   * without a request to answer, and none of it works in a build-only CI run.
   *
   * **It goes through the real path, not around it.** The staged request is handed to the same gate
   * that answers the agent, so what a screenshot shows is the dialog the gate produces — including
   * the fail-closed behaviour, which a dialog built only for the screenshot would not have. It waits
   * briefly for a *real* request first (see `window.ts`), so `LOTSMAN_APP_PERMISSION=1` next to a stand-in
   * that asks permission itself shows the agent's question rather than this fixture.
   */
  permission?: boolean;

  /**
   * `LOTSMAN_APP_CONFIRM` — put a confirmation card in front of the real `AgentSession.confirm`, once a
   * session is filed (send a prompt too: `LOTSMAN_APP_THINKING=1`). The value is how it ends:
   * `pending` leaves it open (its age refreshes every minute), `approved`, `declined` or `expired`
   * settle it 2 s later, so the card is seen rebuilding in
   * place. Anything else is refused with a line in the log.
   */
  confirm?: string;

  /**
   * `LOTSMAN_APP_CONFIG` — set a session config option at startup, **as `configId=valueId`**.
   *
   * For the same reason: a `Gtk.DropDown` is exactly the widget the devtools plane cannot operate —
   * `ActivateWidget` on a combo row reports `true` and changes no selection — and the config row is the
   * surface's most-used control.
   *
   * **Both halves are required, and neither is guessed** (`parseConfigOptionSpec` decides it): a
   * control id says which option and not to what, and a value id cannot be resolved on its own. So
   * `LOTSMAN_APP_CONFIG=effort=high` sets the effort level to high, and `LOTSMAN_APP_CONFIG=effort` is refused
   * with a line in the log rather than quietly picking a value.
   *
   * **It goes through the real path and sends a prompt if none has run**, because an option can only be
   * set on a live agent and lotsman starts the agent on the first prompt (plan §6). So the hook sends
   * `LOTSMAN_APP_PROMPT` (or a fixture sentence), waits for `session/load` to answer with the options, and
   * then calls `session/set_config_option` — which is also why it is applied before `LOTSMAN_APP_THINKING`:
   * one prompt, one turn, one set. What a screenshot then shows is the row in the state a person's
   * click produces, not a picture of one.
   */
  config?: string;

  /**
   * `LOTSMAN_APP_MENU` — open the composer's menu at `model`, `effort`, `more` or `mode`, or the
   * whole `options` sheet, once the agent's options
   * are on the row (send a prompt too: `LOTSMAN_APP_THINKING=1`). The menu is a sheet over a pointer-only
   * button, which the devtools plane cannot press, so a screenshot needs this to see it.
   */
  menu?: string;

  /**
   * `LOTSMAN_APP_DRAFT` — put this text into the entry and send nothing, at the point
   * `LOTSMAN_APP_MENU` runs. The action button is Send only while there is a draft, and typing is
   * pointer and keyboard only, so a screenshot of that state needs this.
   */
  draft?: string;

  /**
   * `LOTSMAN_APP_STOP` — press Stop once the turn is running, at the point `LOTSMAN_APP_THINKING` runs.
   *
   * **Stop is otherwise photographable only by driving the button through `ActivateWidget`, and that is
   * not the same thing.** A stopped turn is one of the five states plan §6 names and the one no env var
   * reaches; every screenshot of it so far was taken by activating a widget at its
   * `toplevel:0/child:7/…` path, which rots the moment the composer is rebuilt — and it is rebuilt on
   * every state change. A named hook is a path that does not rot.
   *
   * **It goes through the composer's `onStop`, not straight to `agent.stop()`.** The button's handler
   * dismisses the permission dialog with `turn-cancelled` *before* cancelling, and that ordering is the
   * behaviour a screenshot of Stop-with-a-dialog-open has to show: the dialog gone, the turn cancelled,
   * in that order. Calling the controller directly would photograph the controller instead of the
   * surface, which is the rule every other hook in this file follows.
   */
  stop?: boolean;

  /**
   * `LOTSMAN_APP_CLOSE` — close the window as its close button does, at the point `LOTSMAN_APP_STOP` runs
   * (plan session-host 3.8): with a turn running the window goes to the background and closes itself once
   * the turn is done.
   */
  close?: boolean;

  /**
   * `LOTSMAN_APP_STOP_ESCAPE` — dismiss the open permission dialog **the way Escape does**, and stop
   * nothing else.
   *
   * **Escape's answer is `cancelled` on the wire and `not-answered: dismissed` in the transcript**, and
   * the two are not the same string, so the hook uses the reason and not the outcome: the dialog
   * reports a dismissal as the id `'close'`, `decideFromView` reads it as `dismissed`, and `answerFor`
   * is what turns *that* into `cancelled` on the wire. A hook that passed `cancelled` would be claiming
   * an outcome `dismissPermission` does not take, and one that skipped the transcript would lose the
   * line guardrail 2 is about.
   *
   * **The half that needs this most.** `SendKey` takes accelerators and answers `false` for Escape
   * (measured), so the fail-closed-on-dismissal path cannot be reached from outside the process at all,
   * and its only screenshot in this project's history was taken by hand.
   */
  stopEscape?: boolean;

  /**
   * `LOTSMAN_APP_THINKING` — send a prompt at startup, so a running turn can be reached without a pointer.
   *
   * The turn that follows is a **real** turn against whatever `LOTSMAN_APP_AGENT` selected: this hook starts
   * it, it does not stage a fake one. Against the stand-in agent that is free and repeatable, and
   * against `opencode` it is a model call — which is exactly why the fixture is the default way to look
   * at this state and why the prompt it sends is a fixture prompt rather than anything of the person's.
   */
  thinking?: boolean;

  /**
   * `LOTSMAN_APP_PROMPT` — the text `LOTSMAN_APP_THINKING` sends. Fixed English, synthetic: a screenshot must
   * not carry a real conversation out of a real session file.
   */
  prompt?: string;

  /**
   * `LOTSMAN_APP_DISMISS_FAILURE` — press the failure dialog's own Close, once it is up.
   *
   * **The second control no outside caller can reach, and the reason is measured.** `ActivateWidget`
   * on the response button of an `Adw.AlertDialog` returns `true` and dismisses nothing — measured on
   * the failure dialog *and* on the permission dialog, so it is libadwaita rather than this dialog.
   * A real pointer is no better: under Wayland `XTestFakeMotionEvent` does not move the pointer at all,
   * and under `GDK_BACKEND=x11` the dialog is mapped but never painted, so there is no button to click
   * even if it moved. `SendKey` answers `false` for Escape.
   *
   * So the "the person closed it" half of a modal's life is unreachable from outside the process, and
   * with it the question that matters: does the *same* failure come back on the next state move? The
   * hook answers it the same way `LOTSMAN_APP_STOP` answers its question — through the surface, not around
   * it (`FailureDialog.dismiss()` emits the response libadwaita emits when the button is pressed).
   */
  dismissFailure?: boolean;

  /**
   * `LOTSMAN_APP_SWITCH` — open these session ids in turn, once a failure is on screen. Comma-separated,
   * so a walk away and back is one variable: `fixture-1,fixture-2`.
   *
   * **The sidebar row is the third pointer-only control, and unlike the other two it has no keyboard
   * equivalent either** — nothing in devtools moves the selection in a `Gtk.ListBox`. Without it a
   * window cannot be photographed after a person has moved on to another conversation, which is the
   * only way to see whether a dialog about the *last* session is still up.
   *
   * It waits for a **failure** rather than for a number of seconds, for the reason the permission hook
   * polls: the interesting moment is "the dialog is up and the person clicks away", and a fixed delay
   * would beat the failure on a slow agent and lose to it on a fast one.
   *
   * **A list, not the raw string, because this reader is where a variable's syntax is read** — the
   * same place `'0'` stops meaning on. A bare id is one entry and an entry that is only whitespace is
   * not an entry, so `LOTSMAN_APP_SWITCH=,` asks for no session at all rather than for one called `''`.
   */
  switchTo?: string[];

  /**
   * `LOTSMAN_APP_CHOOSE_MODEL` — press the `'model'` failure dialog's **Choose another model**, once it is up.
   *
   * **The fifth pointer-only control, and the one that needed a new hook rather than an old one.**
   * `LOTSMAN_APP_DISMISS_FAILURE` presses Close through `FailureDialog.close()`, which is the same call a
   * dismissal makes. This dialog's other response has no such shortcut: `Adw.AlertDialog` has no
   * callable `response()` at all, and `ActivateWidget` on its button reports `true` and emits nothing
   * (both measured — `scripts/probes/alert-dialog-close.mjs`). So the state only the button reaches —
   * the config row's model dropdown, popped down and ready to pick from, which is the whole answer the
   * dialog exists to give — had no way to be looked at.
   *
   * **Through `FailureDialog.chooseModel()`, not around the dialog.** That emits the same `response`
   * signal libadwaita's own handler answers to, so the modal closes itself and the dropdown opens in
   * libadwaita's own order. A hook that called `ConfigRow.openModelDropdown()` directly would
   * photograph a dropdown with the modal still up — a state a person cannot be in.
   */
  chooseModel?: boolean;

  /**
   * `LOTSMAN_APP_PREFERENCES` — open the preferences dialog through its own `app.preferences` action.
   * A flag, so `LOTSMAN_APP_PREFERENCES=0` leaves it closed.
   */
  preferences?: boolean;

  /**
   * `LOTSMAN_APP_PREFERENCES_AGENT` — choose a row in that dialog by key (`auto`, `opencode:host`,
   * `opencode:bundled`) through its own handler, and open the dialog first. A combo or radio row is
   * what the devtools plane cannot operate (see above), so this is the only way to photograph the
   * dialog after a choice.
   */
  preferencesAgent?: string;

  /**
   * `LOTSMAN_APP_PREFERENCES_PAGE` — open the dialog on a page by name (`agent`, `updates`, `providers`,
   * `session-info`). The view switcher is the devtools plane's blind spot as well, and `providers` and
   * `session-info` each start their own connection, so a screenshot of either shows the real answer.
   */
  preferencesPage?: string;

  /**
   * `LOTSMAN_APP_SESSION_INFO_SERVER` — open one server's tools on the Session info page, by name.
   * Implies `session-info` for `LOTSMAN_APP_PREFERENCES_PAGE` when that is unset. A row that is
   * still connecting, or has no tools, cannot be opened — see `window.ts`'s poll.
   */
  sessionInfoServer?: string;

  /**
   * `LOTSMAN_APP_LOGIN` — open the login dialog the way the auth dialog's "Log in…" button does. A flag. It
   * runs the real path (a private `opencode serve`, the real provider list), so a screenshot shows what a
   * person sees; the dialog's rows are `Adw.ActionRow`s, which the devtools plane can activate.
   */
  login?: boolean;

  /**
   * `LOTSMAN_APP_ONBOARDING` — show the provider onboarding page as if no provider were connected and a
   * login could run (`LotsmanChat.stageOnboarding`). A flag. The stand-in agent has no login API, so the
   * real probe could never reach this state against it.
   */
  onboarding?: boolean;

  /**
   * `LOTSMAN_APP_NEW_CHAT` — go to the empty composer through the New chat button's own action
   * (`win.new-chat`), the call a click and `<Ctrl>n` make. A flag, so `LOTSMAN_APP_NEW_CHAT=0` stays where it is.
   */
  newChat?: boolean;
  /**
   * `LOTSMAN_APP_WIN_ACTION=<name>` — activate one window action (`win.<name>`, without the prefix)
   * once the window is up, so a dialog behind a menu entry can be photographed.
   */
  winAction?: string;

  /**
   * `LOTSMAN_APP_NEW_CHAT_MIDTURN` — press New chat **while a turn is streaming**: once the agent has
   * answered with something, and the turn is still running. Combined with `LOTSMAN_APP_THINKING` and a slow
   * stand-in (`LOTSMAN_STANDIN_DELAY_MS`), it reaches the state `LOTSMAN_APP_NEW_CHAT` waits its way around.
   */
  newChatMidTurn?: boolean;

  /**
   * `LOTSMAN_APP_AGENT_CHOICES` — offer two agents (OpenCode, Claude Code) in New chat's picker, both
   * answered by the pinned stand-in. A flag: the picker is hidden with one agent, and a screenshot machine has none to spare.
   */
  agentChoices?: boolean;

  /**
   * `LOTSMAN_APP_CWD` — where a new chat runs, **instead of asking the host or reading the process cwd**.
   * A screenshot shows this path under the composer, and the real one is a private directory name, so
   * every screenshot run pins a synthetic one. It beats `LOTSMAN_CWD`; a path that does not exist falls
   * through to the next candidate like any other (`core/cwd.ts`).
   */
  cwd?: string;

  /** `LOTSMAN_APP_NOTICE` — force the bundled-agent condition, so the privacy banner can be photographed outside a Flatpak. */
  notice?: boolean;

  /** `LOTSMAN_APP_NOTICE_DISMISS` — press the banner's "Got it" through the banner's own `button-clicked`. */
  noticeDismiss?: boolean;

  /**
   * `LOTSMAN_APP_MEMORY` — show the banner of a device that is short of memory (ADR 0050) without being it:
   * `tight`, `idle` (two idle agents were ended), `elsewhere` or `cause` (with the main cause, and invented
   * numbers on the page behind it). Nothing is ended for it.
   */
  memory?: string;

  /**
   * `LOTSMAN_APP_PROCESSOR` — show the banner of an overloaded processor (ADR 0063) without being it: `session`
   * (the first session of the list, and two starts that wait), `container` or `fine`. Nothing is started.
   */
  processor?: string;

  /** `LOTSMAN_APP_PROCESSOR_PAGE` — open *Processor Use* through `win.processor`, as the menu and the banner do. */
  processorPage?: boolean;

  /** `LOTSMAN_APP_MEMORY_PAGE` — open *Memory Use* through `win.memory`, as the menu and the banner do. */
  memoryPage?: boolean;

  /**
   * `LOTSMAN_APP_DISK` — show the banner of a device that is short of disk space (ADR 0057) without being it:
   * `low` or `full`, with invented numbers, worktrees and temporary files on the page behind it. Nothing is removed there.
   */
  disk?: string;

  /** `LOTSMAN_APP_DISK_PAGE` — open *Disk Use* through `win.disk`, as the menu and the banner do. */
  diskPage?: boolean;

  /** `LOTSMAN_APP_NO_AGENT` — force the nothing-found resolution; beats `LOTSMAN_APP_AGENT`. */
  noAgent?: boolean;

  /** `LOTSMAN_APP_NO_OPTIONS_PROBE` — do not ask the agents for their options after the window is drawn. */
  noOptionsProbe?: boolean;

  /**
   * `LOTSMAN_APP_MODEL_POLICY` — stand in for the host's `LotsmanChatOptions.modelPolicy`, so the blocked
   * composer can be looked at. `free` is the ready-made `denyFreeHostedModels`; anything else is a
   * comma list of model ids to deny.
   *
   * **A hook because lotsman's own window passes no policy, and never will.** The option exists for a
   * host embedding the widget beside data of its own (see `packages/core/src/model-policy.ts`), so
   * the one state it creates — Send off, a sentence naming the model list — is not reachable from
   * this app at all. Without a variable it would be the only composer state that is written, tested
   * on both runtimes, and never once seen.
   *
   * **A list rather than the raw string, for `LOTSMAN_APP_SWITCH`'s reason**: the syntax of a variable
   * is read where every other variable's syntax is read, so `LOTSMAN_APP_MODEL_POLICY=,` asks for no
   * rule rather than for a model called `''`. What the list *means* is `main.ts`'s — that is the file
   * a host's own composition root corresponds to, and the predicate it builds there is the example of
   * what a host writes.
   */
  modelPolicy?: string[];

  /**
   * `LOTSMAN_APP_MCP` — a comma list of MCP server names the window offers, so the per-conversation
   * toggles in the config row can be photographed. Lotsman's own window passes no servers; each name
   * becomes an inert stdio entry (the stand-in agent never starts it).
   */
  mcp?: string[];

  /**
   * `LOTSMAN_APP_SPEECH` — stand in for the host's `LotsmanChatOptions.speech`, so the Conversation
   * toggle is offered and what it would read can be looked at. A flag.
   *
   * **A hook because lotsman's own window passes no engine.** The stand-in it builds is silent and
   * prints each sentence instead (`speech-hook.ts`) — the only engine a test or screenshot run may
   * use, since a real one would talk out loud on the workstation.
   */
  speech?: boolean;

  /**
   * `LOTSMAN_APP_SPEECH_VOICE` — `download` makes the silent stand-in need a (fake) voice download, so
   * the first-use dialog and its progress can be photographed; `unavailable` offers the toggle
   * insensitive with its reason. Nothing is fetched and nothing is spoken (`speech-hook.ts`).
   */
  speechVoice?: 'download' | 'unavailable';

  /**
   * `LOTSMAN_APP_DICTATION` — swap the "not available" push-to-talk engine for a fake that records a
   * quarter second of synthetic silence and answers with a fixed line, so hold → release → text in the
   * entry can be exercised headless. A flag; it never touches a microphone (`dictation-hook.ts`).
   */
  dictation?: boolean;

  /**
   * `LOTSMAN_APP_REMOTE_CARD` — once a card of another device's session is known, jump to it as the
   * strip's *Show* would; any value but `open` is then the label of the card button to press 4 s later
   * (e.g. `Allow`), through the button's own `clicked`. For the end-to-end run with `listen` and a
   * second device: the inline card is a click away and nothing else reaches it headless. `new` opens
   * "Run where?" on that card's device instead and presses *Start* with its first agent and folder.
   */
  remoteCard?: string;

  /**
   * `LOTSMAN_APP_REMOTE_PROMPT` — with `LOTSMAN_APP_REMOTE_CARD=open`: once the remote chat is live, send
   * this text in it as the entry would (plan 4.8). Synthetic text only.
   */
  remotePrompt?: string;
}

/**
 * Read `LOTSMAN_APP_*` at startup.
 *
 * **The framework's reader is spread in, and it does not read these ten.** `readAppDevHooks` knows
 * `VIEW`, `FILE` and `DEBUG` and nothing else, so lotsman's hooks are read here — the earlier version
 * of this comment claimed the framework's "empty means unset" and truthiness rules were being used,
 * which was false for every key, and it named `LOTSMAN_APP_THINKING=0` as the disagreement it prevented
 * while being the disagreement: `trimmed()` returns the **string** `'0'`, which is truthy, so
 * `LOTSMAN_APP_THINKING=0` sent a prompt and `LOTSMAN_APP_PERMISSION=0` staged a dialog. Both spellings of
 * "off" are now read as off, by `flag` below.
 *
 * **`flag` is the same rule the stand-in agent uses** (`scripts/stand-in-agent.mjs`), copied rather
 * than imported because that script is a standalone program and this is a bundle. It is one rule in
 * the repo and not two: a value that is unset, empty, `0` or `false` is not set; anything else is.
 * A dev hook that is read two ways is a hook whose screenshots depend on which reader ran. The rule
 * and its test live in `hook-value.ts`; this function only wires the keys to it.
 */
export function readHooks(env: Record<string, string | undefined> = process.env): LotsmanHooks {
  const framework = readAppDevHooks({ prefix: DEV_HOOK_PREFIX, env });
  return {
    ...framework,
    session: hookValue(env, 'SESSION'),
    agent: hookValue(env, 'AGENT'),
    permission: hookFlag(env, 'PERMISSION'),
    confirm: hookValue(env, 'CONFIRM'),
    config: hookValue(env, 'CONFIG'),
    // Every flag below is a boolean, not the string, so `LOTSMAN_APP_THINKING=0` reads as off at the call
    // site too — the old `!== undefined` in `window.ts` would have accepted the string `'0'` just as
    // happily. Both Stop hooks are flags for the same reason `THINKING` is: `LOTSMAN_APP_STOP=0` has to
    // mean "do not press Stop", or the one hook that changes the state under test would be the one
    // that ignores its own off-switch. **The rules themselves live in `hook-value.ts`**, which has no
    // `gi://` in it and is therefore tested on both runtimes — this function is the wiring.
    stop: hookFlag(env, 'STOP'),
    close: hookFlag(env, 'CLOSE'),
    stopEscape: hookFlag(env, 'STOP_ESCAPE'),
    dismissFailure: hookFlag(env, 'DISMISS_FAILURE'),
    // A list, read here because a variable's syntax is read here: the decision of *which* session to
    // open is the window's `#open`, and the order is the variable's own.
    switchTo: hookList(env, 'SWITCH'),
    // A flag for the same reason `DISMISS_FAILURE` is one: it changes the state under test, so it has to
    // honour its own off-switch. `LOTSMAN_APP_CHOOSE_MODEL=0` must leave the dialog up, not press it.
    chooseModel: hookFlag(env, 'CHOOSE_MODEL'),
    preferences: hookFlag(env, 'PREFERENCES'),
    preferencesAgent: hookValue(env, 'PREFERENCES_AGENT'),
    preferencesPage: hookValue(env, 'PREFERENCES_PAGE'),
    sessionInfoServer: hookValue(env, 'SESSION_INFO_SERVER'),
    login: hookFlag(env, 'LOGIN'),
    onboarding: hookFlag(env, 'ONBOARDING'),
    newChat: hookFlag(env, 'NEW_CHAT'),
    winAction: hookValue(env, 'WIN_ACTION'),
    newChatMidTurn: hookFlag(env, 'NEW_CHAT_MIDTURN'),
    agentChoices: hookFlag(env, 'AGENT_CHOICES'),
    cwd: hookValue(env, 'CWD'),
    notice: hookFlag(env, 'NOTICE'),
    noticeDismiss: hookFlag(env, 'NOTICE_DISMISS'),
    memory: hookValue(env, 'MEMORY'),
    memoryPage: hookFlag(env, 'MEMORY_PAGE'),
    processor: hookValue(env, 'PROCESSOR'),
    processorPage: hookFlag(env, 'PROCESSOR_PAGE'),
    disk: hookValue(env, 'DISK'),
    diskPage: hookFlag(env, 'DISK_PAGE'),
    noAgent: hookFlag(env, 'NO_AGENT'),
    noOptionsProbe: hookFlag(env, 'NO_OPTIONS_PROBE'),
    // A list for `SWITCH`'s reason, and read here for the same one. `main.ts` turns it into a
    // predicate; this file only says what the variable's text is.
    modelPolicy: hookList(env, 'MODEL_POLICY'),
    mcp: hookList(env, 'MCP'),
    speech: hookFlag(env, 'SPEECH'),
    ...(hookValue(env, 'SPEECH_VOICE') === 'download' || hookValue(env, 'SPEECH_VOICE') === 'unavailable'
      ? { speechVoice: hookValue(env, 'SPEECH_VOICE') as 'download' | 'unavailable' }
      : {}),
    dictation: hookFlag(env, 'DICTATION'),
    remoteCard: hookValue(env, 'REMOTE_CARD'),
    remotePrompt: hookValue(env, 'REMOTE_PROMPT'),
    thinking: hookFlag(env, 'THINKING'),
    prompt: hookValue(env, 'PROMPT'),
    menu: hookValue(env, 'MENU'),
    draft: hookValue(env, 'DRAFT'),
  };
}
