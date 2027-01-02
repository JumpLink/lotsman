/**
 * `LotsmanChat` — one conversation as a widget, with the app around it taken away.
 *
 * **What this is.** Everything a chat surface is: the transcript, the composer with its model and
 * mode controls, the tool and thought cards, the approval dialog, the failure notices, the login,
 * and the three empty states that are about a conversation. It owns an `AgentSession` and therefore
 * one agent subprocess, and it renders what that session reports. A host slots it into a container
 * and passes what only a host can know — which agent, which directory, which MCP servers, and what
 * its own permission policy adds.
 *
 * **What this is not.** A window, a session list, a header bar, a menu, a preferences dialog, a
 * notices banner. `docs/adr/0001-lotsman-as-an-embeddable-widget.md` draws that line and lotsman's own
 * `app/src/frontends/gui/window.ts` is the first consumer on the other side of it: it keeps the
 * sidebar and the shell, and it is now one of several possible hosts rather than the only place the
 * chat exists.
 *
 * **This file decides nothing.** Every question it answers — may Send be pressed, what does the
 * status line say, is this failure still owed a dialog, what does a response id mean — is answered
 * by `@lotsman/core`, and the widget's job is to pass the answer to a child and hand the child's
 * events back. That is the same rule `window.ts` was written under, and it is what made this split
 * possible at all: a surface with no decisions in it can be moved.
 *
 * **One agent subprocess for this whole widget, and the widget never touches it.** `AgentSession`
 * owns the process and the turns; this file passes it a callback for lines and one for snapshots. It
 * is the reason a person can click through thirty sessions without spawning thirty agents.
 *
 * **The two idle pages are the host's.** `closed` ("nothing is open") and `no-agent` are `Adw.Bin`
 * slots, because their copy can only be written by something that knows what surrounds the chat —
 * see `chat.blp`.
 */

import Adw from '@girs/adw-1';
import GObject from '@girs/gobject-2.0';
// `Gdk` and `Gtk` for real, and only for one thing: the Esc controller that silences reading aloud
// (`#escapeToStop`). Everything else this file names of the two — the stack, the caption, the host
// slots — is a type, and the widgets that *build* something are in their own files. The namespaces
// were type-only imports until the key controller needed `new Gtk.EventControllerKey` and
// `Gdk.KEY_Escape` at runtime; the typelib was loaded either way, because `composer.ts` and the rest
// import them for real.
import Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  agentRefOf,
  withAccount,
  isAgentChild,
  type AgentRef,
  type AgentSource,
  type FragmentAnswer,
  type SessionRecord,
  type TranscriptEntry,
} from '@lotsman/session';

import {
  type ChatPages,
  COMPOSER_PAGES,
  composerView,
  type ComposerView,
  WINDOW_SCOPE,
  _,
  staleAdapterNotice,
  type AgentSession,
  type AgentSessionOptions,
  boundSession,
  modelControl,
  type ChatBackend,
  type ChatBackendFactory,
  LoginController,
  ownAgentSession,
  agentStatus,
  displayCwd,
  failureAction,
  _n,
  failureToShow,
  type LimitNotice,
  type SentMessage,
  FREE_MODEL_WARNING,
  FREE_MODELS_NOT_USED,
  freeModelsAllowed,
  modelPolicyUnder,
  withoutFreeModels,
  freeModelWarningDue,
  endsInFailure,
  endsUnanswered,
  FragmentAnsweredError,
  goesAlong,
  IMAGE_MAX_COUNT,
  isCommandText,
  sentTogether,
  type Undelivered,
  noticeOnRecord,
  OPENCODE_COMMAND,
  pictureCount,
  picturesToResend,
  sentAfter,
  startsTurn,
  limitNoticeDue,
  compactionLine,
  type Compaction,
  loginUnavailableReason,
  usageSections,
  windowCanSignIn,
  folderGone,
  makeFolder,
  folderBackLabel,
  missingFolderBody,
  missingFolderTitle,
  waitingToGoOn,
  type MissingFolder,
  folderFixedText,
  isLinkedWorktree,
  loadsElsewhere,
  shortLivedFolder,
  gatherNodeMajor,
  questionLine,
  onboardingView,
  openLoginSession,
  probeConnections,
  providerOffered,
  dictationOffered,
  dictationView,
  firstServiceNotice,
  missSentence,
  fmt,
  handsFree,
  type DownloadConsent,
  type Patience,
  handsFreeOffered,
  handsFreeView,
  ESCAPE_ARM_MS,
  conversationView,
  escapeArbiter,
  micView,
  sendNow,
  sendNowMissSentence,
  accountConsequence,
  accountToGoOnWith,
  continueAfterLimit,
  continueAfterMemory,
  endTasksQuestion,
  goOnWithLabel,
  type AccountChoice,
  sendAgainHint,
  sendAgainLabel,
  steerWaitLine,
  stopAndSendHint,
  stopAndSendLabel,
  sendQueue,
  IMAGES_REFUSED_PREFIX,
  type PromptImage,
  type RewindResult,
  type TranscriptHistory,
  spokenMessages,
  type SpokenMessages,
  turnRunning,
  type EscapeArbiter,
  type QueuedMessage,
  type SendNow,
  type SendQueue,
  SPOKEN_KIND,
  spokenEntry,
  DICTATED_TURN_CONTEXT,
  dictationDraft,
  type DictationDraft,
  WaitingWords,
  voiceTurnContext,
  onQuickModel,
  talkModelBack,
  talkModelStays,
  pushToTalk,
  stuckNotice,
  readAloud,
  readAloudOffered,
  bindSpeech,
  staleDialog,
  VoiceGate,
  isCorrection,
  voiceUnavailableTooltip,
  type AgentAttachment,
  type AgentCommand,
  type AgentSnapshot,
  type ComposerInput,
  type ConfirmationAction,
  type ConfirmedRun,
  type ConnectionFacts,
  type EmptyStateView,
  type FailureNotice,
  type HostLimits,
  type HostToolPolicy,
  agentKey,
  agentLabel,
  chosenAgent,
  defaultAgentIndex,
  findNewChatAgent,
  EMPTY_NEW_SESSION_MEMORY,
  isBranchName,
  newChatCard,
  ownFolderElsewhere,
  ownFolderGoesLine,
  ownFolderLine,
  type OwnFolderOffer,
  type OwnFolderWish,
  rememberedFor,
  unsentImageCount,
  unsentImagesLine,
  type McpServer,
  type AdapterOffer,
  type NotOffered,
  type ProgramState,
  agentsNow,
  type NewChatAgent,
  type NewChatAgents,
  type NewSessionMemory,
  type NewSessionSpec,
  type ProfileSession,
  type ModelPolicy,
  type ConfigCache,
  type LimitMemory,
  type CommandMemory,
  type PermissionMode,
  type NotAnsweredReason,
  type OnboardingInput,
  type PermissionQuestion,
  type ConversationEngine,
  type HandsFree,
  SpokenNotices,
  speakQuestion,
  SpokenQuestions,
  type SpokenQuestion,
  talkQueueLine,
  type SpokenSession,
  type TalkAction,
  type SpokenQuestionMode,
  type PushToTalk,
  type ReadAloud,
  type Recorder,
  type Transcriber,
  type ResolveAgent,
  type UsageView,
  type SpeechEngine,
  type VoiceCommand,
  type VoiceSetup,
  type PersonAskOutcome,
  type AskAnswer,
  type PersonAsk,
  type PublishedAsk,
  type PublishedQuestion,
  localAnswer,
  remoteChoice,
  TurnSilence,
  silenceNote,
  subagentReadOnly,
  type TurnState,
  PAGE_SAY_MAX,
  withPageWords,
} from '@lotsman/core';

import { ChatReset } from './chat-reset.ts';
import { Composer } from './composer.ts';
import type { BarAction } from './message-bar.ts';
import { installWidgetCss } from './css.ts';
import { ConfigRow } from './config-row.ts';
import {
  NewChatCardView,
  proposalCaption,
  type McpDefaultsKeeper,
  type StartFolderKeeper,
  type NewChatDeviceLabel,
} from './new-chat-card.ts';
import { UsageIndicator } from './usage-indicator.ts';
import { FailureDialog } from './failure-dialog.ts';
import { SignInDialog } from './sign-in-dialog.ts';
import { AdapterDialog } from './adapter-dialog.ts';
import { LoginDialog } from './login-dialog.ts';
import type { ScrollAreaFactory } from './scroll-area.ts';
import { TalkModel, type FastModelHost } from './talk-model.ts';
import { VoiceDialogs } from './voice-dialogs.ts';
import { waitingPage } from './waiting-page.ts';
import { createOnboardingPage, type OnboardingPage } from './onboarding-page.ts';
import { AskCards, buildAskCard } from './ask-card.ts';
import { buildConfirmationCard } from './confirmation-card.ts';
import { PermissionCards } from './permission-card.ts';
import { TalkFace, type ChatFace, type TalkAsking, type TalkViewOptions } from './talk-face.ts';
import type { TalkLine } from './talk-view.ts';
import { createProviderSettingsPage } from './provider-settings.ts';
import { SessionInfoPage } from './session-info-view.ts';
import type { ToolPresenter } from './tool-line.ts';
import { releaseWidgets } from './release.ts';
import { RowMenu } from './row-menu.ts';
import { TranscriptView, type ScrollerFactory, type TextGuard } from './transcript-view.ts';
import type { KeyboardInsetTargets } from './keyboard-inset.ts';
import Template from './chat.blp';

/**
 * What a host's own gate may answer about a question the agent asked.
 *
 * **Two words, and neither of them allows anything.** `'ask'` puts the question on screen, where a
 * person answers it; `'decline'` answers it without asking. There is deliberately no third value
 * that selects an option: a host may add a rule that *narrows* what the agent gets — "never in this
 * directory", "not while unattended" — and may not hand out an approval nobody gave. That is
 * guardrail 2 of `AGENTS.md` one layer up, and `lotsman listen`'s own gate
 * (`docs/adr/0002-assistant-in-continuous-operation.md`) is written to the same shape.
 */
export type HostGateAnswer = 'ask' | 'decline';

/** Past the opening animation of the options sheet, which the voice check would stall. */
const VOICE_CHECK_DELAY_MS = 400;

/** Undelivered messages as `ChatBackend.prompt` takes them: their names, and their pictures in that order. */
interface EarlierMessages {
  readonly ats: readonly string[];
  readonly images: readonly PromptImage[];
}

/**
 * What `LotsmanChat` needs from the host around it.
 *
 * **`appendTurns` and `createSession` are callbacks rather than a store passed whole**, because the
 * widget's uses of a store have nothing to do with each other: one writes a record once, the other
 * writes a line per streamed chunk, and a `SessionStore` would drag `all`/`update`/`remove` in beside
 * them. A host that reads the same file for a list of its own (lotsman's window does) keeps its own
 * handle on it, and the widget never becomes a second opinion about where sessions live.
 */
interface OwnFolderChoice {
  readonly offer: OwnFolderOffer;
  readonly on: boolean;
  /** As it is written on the card. */
  readonly branch: string;
  /** The setup command as the settings have it, or as the person has typed it here since. */
  readonly setup: string;
  readonly setupTyped?: true;
  /** What an agent asked for with its start: where it begins, and in which repository. */
  readonly asked?: OwnFolderWish;
}

/** Worktrees for new chats, as a host makes and remembers them (ADR 0060). */
export interface OwnFolderHost {
  /** What a new chat in `cwd` could start from; `null` where there can be none. */
  readonly look: (cwd: string, from?: string) => Promise<OwnFolderOffer | null>;
  readonly make: NonNullable<AgentSessionOptions['makeOwnFolder']>;
  /** Whether it is saved and removed when the chat has been archived for a while. */
  readonly goesWithArchive?: () => boolean;
  /** Whether the last new chat in this repository got one. */
  readonly remembered: (offer: OwnFolderOffer) => boolean;
  /** The person started a new chat there, with one of its own or without. */
  readonly remember: (offer: OwnFolderOffer, on: boolean) => void;
  /** The person's setup command for this repository, `''` for none. */
  readonly setup: (offer: OwnFolderOffer) => string;
  /** The person typed another one. Throws when it cannot be kept. */
  readonly saveSetup: (offer: OwnFolderOffer, command: string) => void;
}

export interface LotsmanChatOptions {
  /**
   * Builds the controller this chat drives (plan session-host 3.1). Absent: an `AgentSession` of its own,
   * in this process. A session host passes its hosted session or a proxy instead.
   */
  readonly backend?: ChatBackendFactory;
  /** Where each agent's last-offered options are kept, so a new chat shows them before the first message. */
  readonly configCache?: ConfigCache;
  /**
   * The rate limits each agent last reported, shared by the host's chats so a limit heard in one shows
   * in all of them (ADR 0017). Absent means each chat knows only its own.
   */
  readonly limitMemory?: LimitMemory;
  /**
   * The last slash commands each agent announced, shared by a host's chats so an opened conversation
   * offers them before its agent has started (`CommandMemory`, ADR 0018). Absent: each chat keeps its own.
   */
  readonly commandMemory?: CommandMemory;
  /** How a new chat answers permission questions at first; the host remembers the last choice. */
  readonly permissionMode?: PermissionMode;
  /** The person chose a mode: the host may remember it as the default for new chats (never per session). */
  readonly onPermissionMode?: (mode: PermissionMode) => void;
  /** Which agent to start on the first prompt, and the one a login is for. */
  readonly agent: AgentCommand;
  /** Which copy `agent` is — what a new conversation's record names. */
  readonly agentSource?: AgentSource;
  /**
   * The agents a new chat may start on, the default first. With fewer than two entries no picker is
   * drawn. Takes effect only together with `resolveAgent`, which is what turns a choice into a command.
   * A function is asked for each new chat, and by `refreshNewChatAgents`.
   */
  readonly newChatAgents?: NewChatAgents;
  /**
   * Agents installed on this machine without their ACP adapter (ADR 0038 point 2, `adaptersToInstall`).
   * The new chat card lists them with Install…; the adapter is installed only after the person said yes.
   */
  readonly adapterOffers?: readonly AdapterOffer[];
  /** Agents that are here and cannot be held to the host's limits, with the reason: the card says so (ADR 0062). */
  readonly notOffered?: readonly NotOffered[];
  /** The host looks again after `onAdapterInstalled` (`setAgents`), so nobody is told to restart anything. */
  readonly adapterReadyAtOnce?: boolean;
  /**
   * What "Restart now" does after an adapter install: asked when the outcome opens, it returns the
   * restart or `null` when this host cannot restart itself (then the dialog only has Close).
   */
  readonly restartApp?: () => (() => void) | null;
  /**
   * Update… on the new chat card, for one of the programs given to `setUpdates` (ADR 0054). The host asks
   * and runs it (`AdapterDialog.askUpdate`), because one update at a time holds for the whole window, not
   * for a chat. Without it no update is offered.
   */
  readonly onUpdate?: (state: ProgramState) => void;
  /** An adapter install offered through `adapterOffers` succeeded. */
  readonly onAdapterInstalled?: (agentId: string) => void;
  /**
   * Where a new chat runs, and the home it is abbreviated against. `null` when no directory could be
   * found at all: then `newChat()` does nothing and `hasNewChat` says so, so a host can disable its
   * own control rather than offering one that points at nothing. A function is asked for every new chat, by
   * a host that remembers folders itself; with a fixed `cwd` the widget starts where the person last chose.
   */
  readonly newChat: { readonly cwd: string | (() => string); readonly home: string | null } | null;
  /**
   * The folder a conversation was just made in, **when the person chose it on the card**: a host can remember
   * it as the next default. One an agent proposed is not told, or its throwaway folder would become the
   * person's own.
   */
  readonly onFolderUsed?: (cwd: string) => void;
  /** The one folder every new chat starts in, set on the card (ADR 0068). Absent: the card has no such switch. */
  readonly startFolder?: StartFolderKeeper;
  /** Worktrees of their own for new chats (ADR 0060). Absent: the card has no such switch. */
  readonly ownFolder?: OwnFolderHost;
  /**
   * What New chat remembers (the agent used last, per agent the model and effort), read each time a
   * new chat opens so several chats of one host share it. Absent: every new chat on the defaults.
   */
  readonly newSessionMemory?: () => NewSessionMemory;
  /**
   * A new conversation started with these settings (ADR 0021's `NewSessionSpec`): the host may
   * remember them for the next New chat. The model and effort are only the ones the person chose. Not called
   * for a chat an agent started or proposed, or one that took another's place, unless the person picked the
   * agent on its card.
   */
  readonly onNewSessionUsed?: (spec: NewSessionSpec) => void;
  /**
   * The devices a new chat may run on (ADR 0034 amendment §10), *this device* first; read each time a
   * new chat opens and on `refreshNewChatDevices`. Absent or one entry: the card has no *Device* row.
   */
  readonly newChatDevices?: () => readonly NewChatDeviceLabel[];
  /**
   * The person chose another device on the card (`index` > 0 of `newChatDevices`). The host takes the
   * new chat there; the card goes back to *this device*, so returning finds it as it was.
   */
  readonly onNewChatDevice?: (index: number) => void;
  /** Write a new conversation's record. `SessionStore.create`. */
  readonly createSession?: (record: SessionRecord) => void;
  /** Keep the model and effort the person picked in a session (`withWanted`, ADR 0049). */
  readonly saveWanted?: AgentSessionOptions['saveWanted'];
  /** Keep the model and effort the agent last reported for a session (`withReported`, ADR 0049). */
  readonly saveReported?: AgentSessionOptions['saveReported'];
  /** Keep where a session runs after its folder was gone (`withFolder`, ADR 0045). */
  readonly saveFolder?: AgentSessionOptions['saveFolder'];
  /** The session runs in another folder from here on. */
  readonly onFolder?: (sessionId: string, cwd: string) => void;
  /** Take a session's files to another account of its agent, and keep which one has it (ADR 0056). */
  readonly toAccount?: AgentSessionOptions['toAccount'];
  readonly saveAccount?: AgentSessionOptions['saveAccount'];
  /** The accounts a session's agent has, its own included; empty when there is nothing to choose. */
  readonly accountsFor?: (agent: AgentRef, model: string | null) => readonly AccountChoice[];
  /** The ids of the models last used with an agent, newest first: they stand on top of a long model list. */
  readonly recentModels?: (agentId: string) => readonly string[];
  /** The session goes on with another account. */
  readonly onAccount?: (sessionId: string, account: string | null) => void;
  /** The person moved it here, from an account whose allowance is used up. */
  readonly onLeftLimit?: (from: AgentRef, account: string | null) => void;
  /**
   * The person gave the session its folder back and has nothing written that waits. The host may go on with
   * it by itself; `false` when it has nothing to go on with.
   */
  readonly onFolderBack?: (sessionId: string) => boolean;
  /** Persists which MCP servers a session has on; see `AgentSessionOptions`. */
  readonly saveMcp?: AgentSessionOptions['saveMcp'];
  /** Persist streamed transcript lines. Called once per arriving batch, in order. */
  readonly appendTurns?: (sessionId: string, entries: TranscriptEntry[]) => void;
  /** The stored transcript, for "Reset to here" (`transcriptHistory`, ADR 0044). Absent: no reset. */
  readonly history?: TranscriptHistory;
  /** Names of the sessions this one started that still work: a reset does not stop them, and says so. */
  readonly runningChildren?: (sessionId: string) => readonly string[];
  /** Show the page of a subagent that works in this chat (ADR 0051). Absent: its row leads nowhere. */
  readonly onOpenSubagent?: (sessionId: string) => void;
  /**
   * A message goes to the subagent `sessionId`, right after this. A window opens the chat it belongs to here,
   * with everything it gives a chat; absent, the session host opens it by itself. A sentence that comes back
   * says why the message cannot go now, and the words stay in the entry.
   */
  readonly onWriteToSubagent?: (sessionId: string) => string | undefined;
  /** Write to the chat of the subagent `sessionId` instead, where the subagent takes no message. */
  readonly onWriteToParent?: (sessionId: string) => void;
  /**
   * Start this session over with `text` in the entry, after asking the person (ADR 0029). It is what
   * "Reset to here" does on the first message. Absent: that message cannot be reset to.
   */
  readonly startOverWith?: (sessionId: string, text: string) => void;
  /**
   * The agent a stored session names, on the copy that held it — `resolveRecorded`. Left out when the
   * host pins one agent for everything, so a fixture record naming another is still answered by it.
   */
  readonly resolveAgent?: ResolveAgent;
  /**
   * The context limit the person set for an agent (ADR 0020), asked whenever an agent process starts;
   * `null` is the agent's default. Absent: always the default.
   */
  readonly contextLimit?: (agentId: string) => number | null;
  /** The environment the agent inherits, so a limit exported in the shell is drawn too. */
  readonly inheritedEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * The host's own MCP servers, forwarded to `session/new` unchanged.
   *
   * **Passed through, never read.** `@lotsman/core` forwards them as opaque objects and never looks
   * past `type` (`AGENTS.md`: MCP is passed through, not known), so a host wires its own servers in
   * without a line of widget-specific code.
   */
  readonly mcpServers?: readonly McpServer[];
  /** What a supervised chat gets instead; see `AgentSessionOptions`. */
  readonly supervisedMcpServers?: readonly McpServer[];
  /**
   * The tool in one of them that shows data as a card: `showTool()` of `@lotsman/core`, in your server
   * (ADR 0065). Absent: its calls are ordinary rows.
   */
  readonly showTool?: AgentSessionOptions['showTool'];
  /**
   * Opens the pages an agent shows with it (ADR 0066), for all chats of a window; goes with `showTool.pages`. Absent:
   * a card with a page says that it can only be opened where the chat runs, as for a paired device's.
   */
  readonly pages?: ChatPages;
  /** The names of those a new conversation starts with (ADR 0052). Absent: all of them. */
  readonly mcpDefaults?: readonly string[];
  /** Lets the person keep the new-chat card's switches as those names. Absent: the card does not offer it. */
  readonly mcpDefaultsKeeper?: McpDefaultsKeeper;
  /** Every server name the host decides about, and the agents' own servers: see `AgentSessionOptions`. */
  readonly mcpKnown?: AgentSessionOptions['mcpKnown'];
  readonly ownMcpServers?: AgentSessionOptions['ownMcpServers'];
  readonly canHoldOwnMcp?: AgentSessionOptions['canHoldOwnMcp'];
  /**
   * The host's own instruction in front of every turn, read at send time and never recorded as the
   * person's words: a role (ADR 0021's main session). The voice instruction of a conversation follows it.
   */
  readonly turnContext?: () => string | null;
  /**
   * A resolved profile (`resolveProfile`). Its `mcpServers` seed the conversation's toggles; an explicit
   * `mcpServers` wins, so a host that passes only that keeps working unchanged.
   */
  readonly profile?: ProfileSession;
  /**
   * Nothing could be resolved: Send is off and the `no-agent` page is what `showNoAgent()` shows.
   * Absent: an agent exists.
   */
  readonly noAgent?: Extract<EmptyStateView, { kind: 'no-agent' }>;
  /**
   * Offer to connect a provider when the agent has none. Off by default: it starts a private login
   * server once to read the connection state, which a host opts into. See `onboarding.ts` in core —
   * the page is an offer, never a wall, and an unreadable state shows the ordinary chat.
   *
   * `'in-warning'`: no page. The chat works at once with a free model, and the warning about it carries the
   * offer (ADR 0062). Starts nothing.
   */
  readonly providerOnboarding?: boolean | 'in-warning';
  /** The person changed the providers of `agentId` in this chat, so it may offer other models now. */
  readonly onSignedIn?: (agentId: string) => void;
  /** The host's idle page, into the `closed` slot. Absent: that state renders nothing. */
  readonly closedPage?: Gtk.Widget;
  /** The host's nothing-found page, into the `no-agent` slot. Absent: that state renders nothing. */
  readonly noAgentPage?: Gtk.Widget;
  /**
   * The host's gate, asked before the person is.
   *
   * **Fail-closed on every path that is not an explicit `'ask'`** — a throw, a rejected promise and
   * any other value are all a decline, because a host whose policy code broke has not approved
   * anything. See `HostGateAnswer` for why there is no answer here that allows.
   */
  readonly gate?: (question: PermissionQuestion) => HostGateAnswer | Promise<HostGateAnswer>;
  /**
   * Publish a question the person is being asked, so other devices can answer it too (plan 2.4). The card
   * stays; a remote answer settles it with the agent's own option, and the first answer wins. Absent or
   * `null`: only the card asks.
   */
  readonly publishQuestion?: (question: PermissionQuestion, sessionId: string) => PublishedQuestion | null;
  /**
   * Publish an agent's question to the person (`lotsman_ask_person`, ADR 0032), so other devices can
   * answer it too. The card stays; the first answer wins. Absent or `null`: only the card asks.
   */
  readonly publishAsk?: (ask: PersonAsk, sessionId: string) => PublishedAsk | null;
  /**
   * The host's rule about which models a prompt from this chat may reach.
   *
   * **The second host policy, and deliberately the same shape as `gate`**: a predicate the host
   * passes, fail-closed on anything that is not an explicit answer, with no value that could *select*
   * something on the person's behalf. A host carrying data the person has not agreed to hand around
   * — an app over a document store, a window over somebody's accounts — is the only party that knows
   * where its data may travel; `@lotsman/core`'s `denyFreeHostedModels` is the ready-made one for "no
   * free hosted model", and a host that needs certainty passes an allowlist of its own.
   *
   * Absent means what it has always meant: every model the agent offers is on the row and may be
   * prompted, which is lotsman's own window.
   *
   * What it does, in the three places it has to agree:
   *
   * - a denied model is **not on the dropdown**, and not reachable from the failure dialog's "Choose
   *   another model" either — that button opens the same row;
   * - Send is **blocked**, with the reason under the entry, while the model in use is denied. The
   *   model is never switched for the person: picking one is theirs;
   * - `@lotsman/core`'s `AgentSession` refuses in front of the wire as well, so a prompt cannot reach a
   *   denied — or an unverifiable — model around this surface.
   */
  readonly modelPolicy?: ModelPolicy;
  /**
   * The host's rules about **tool calls**: the tools it confirms itself, and whether an "always allow"
   * is the agent's to remember or lives only as long as the session it was given in.
   *
   * **`hostConfirmed` is the one host hook that is not only a narrowing**, and it is still not an
   * approval lotsman gives: a tool listed here never goes to lotsman's dialog and is never covered by an
   * always-allow — `confirmTool` is asked instead, and the most that can come back is the agent's own
   * one-time option. A legal submission behind a PIN, a payment, a signature: lotsman's dialog cannot
   * ask for any of that, so it does not pretend to.
   *
   * **`alwaysAllow: 'session'`** keeps an always-allow in memory here instead of handing it to the
   * agent, so it ends with the conversation and is written nowhere. Where the agent offers nothing
   * narrower than an always, the button is withdrawn rather than shown as a promise lotsman cannot keep.
   *
   * Absent, and every field absent, is lotsman's own window: every question to the person, every always
   * the agent's to remember.
   */
  readonly hostTools?: HostToolPolicy;
  /**
   * Hold every agent to the host's own tools (ADR 0062): no shell, no files, no web, no server but
   * `mcpServers`, nothing of the person's settings, hooks or memory files. Lotsman stands between the agent and
   * those servers, so `hostTools`, `confirmTool` and `gate` see every call, by its real name, whichever agent
   * it is. **Without it they see only what the agent asks about**, and opencode and Pi ask about no MCP tool.
   *
   * The servers have to be stdio ones. Which installed agents can be held: `limitProblem`.
   */
  readonly limits?: HostLimits;
  /**
   * The host's own confirmation for a tool it marked in `hostTools.hostConfirmed`.
   *
   * Shown by the host, in the host's own dialog, with whatever it needs to ask for. `true` is worth
   * **one** call; everything else — `false`, a throw, a rejected promise, no callback at all — is a
   * decline, which is the same fail-closed rule as `gate` and `modelPolicy`.
   */
  readonly confirmTool?: (question: PermissionQuestion) => boolean | Promise<boolean>;
  /**
   * Whether the provider settings (`providerSettingsPage`) let the person add and remove custom providers
   * — an OpenAI-compatible server of their own, local or not. Off by default: a custom provider is a new
   * place a prompt can go, which a host carrying data opts into. `modelPolicy` still applies to what such
   * a provider offers.
   */
  readonly allowCustomProviders?: boolean;
  /**
   * How the host wants its own tool calls drawn.
   *
   * Asked for every tool line that carries a structured record, with the call folded across its lines
   * so far (`ToolCallView`: title, status, ACP kind, input, and the MCP tools it reached). Return a
   * title — and optionally a subtitle and an icon — for a call the host recognises, `null` for one it
   * does not. The status capsule stays the agent's either way.
   *
   * Under `limits` the question about a call has the same words on top, with the tool's real name and the input
   * below them. Without `limits` it keeps the agent's name for the call, which could be anything.
   *
   * **Fail-closed toward lotsman's own line, never toward hiding**: a presenter that throws or returns
   * something without a usable title is treated as having returned `null`, with one `lotsman:` warning
   * on stderr, the way `gate` and `modelPolicy` treat a broken host hook as no answer. Absent: every
   * tool line is drawn as lotsman draws it.
   */
  readonly toolPresenter?: ToolPresenter;
  /**
   * The host's scroller for the transcript, built around the conversation column. Absent: a
   * `Gtk.ScrolledWindow`. A phone host passes a scroll view that keeps the end when the on-screen
   * keyboard resizes the window; it must hold one child and answer `get_vadjustment()`.
   */
  readonly scroller?: ScrollerFactory;
  /** A touch host's hook so a finger scrolls over transcript text and a long press selects it. */
  readonly textGuard?: TextGuard;
  /**
   * The host's scroller for the bounded areas: the settings sheets, the task strip, the login
   * dialog's provider list (`scroll-area.ts`). Absent, or `null` from it: a `Gtk.ScrolledWindow`.
   */
  readonly scrollArea?: ScrollAreaFactory;
  /**
   * The host's speech engine, which is what lets the chat read the agent's answers aloud.
   *
   * **A structural type shaped like the W3C `speechSynthesis`, and the widget imports no engine at
   * all.** A browser passes `window.speechSynthesis`, a GNOME app passes `@gjsify/speech-synthesis`,
   * and a test passes a fake that records the texts it was told to say — which is the only reason
   * this feature has unit tests at all (`core/read-aloud.ts`, ADR 0009 point 12). The utterance
   * factory is the second half because `SpeechSynthesisUtterance` is a class and a class cannot be
   * called without `new`:
   *
   * ```ts
   * speech: { synthesis: speechSynthesis, utterance: (text) => new SpeechSynthesisUtterance(text) }
   * ```
   *
   * **Absent means no toggle**, not a toggle that does nothing — the same for a `profile` whose
   * `voice` policy is `off`. `readAloudOffered` in core is the whole gate.
   *
   * **`local-only` is the host's promise, not a check made here.** Whether a given engine speaks on
   * this machine or ships the text to a cloud service cannot be read off a `speechSynthesis`-shaped
   * object, so a host carrying data the person has not agreed to hand around is the party that has
   * to pass a local engine — the same division as `modelPolicy`, where the host knows where its data
   * may travel and lotsman enforces what it can see.
   */
  readonly speech?: SpeechEngine;
  /**
   * What the engine needs before it can speak (a voice to download). Absent: the engine is ready. The
   * first switch-on then asks once, shows a cancelable progress and only turns on when the voice is there.
   */
  readonly speechSetup?: VoiceSetup;
  /**
   * Why there is no usable engine on this machine. With no `speech`, the Conversation toggle is built
   * insensitive and this is its tooltip, instead of the toggle being absent.
   */
  readonly speechUnavailable?: string;
  /**
   * Whether a dictation is sent by itself after a short grace period (default), or put into the entry
   * for review (`false`). ADR 0010, point 9.
   */
  readonly dictationAutoSend?: boolean;
  /** The person flipped "Send dictation automatically": the host remembers it. Absent: no switch. */
  readonly onDictationAutoSend?: (on: boolean) => void;
  /** The remembered choice: start with reading aloud on, if the voice is ready. Never downloads. */
  readonly readAloud?: boolean;
  /** The person flipped the toggle (or it was switched off by a failure): the host remembers it. */
  readonly onReadAloud?: (on: boolean) => void;
  /**
   * Push to talk (ADR 0010 stage 2): a recogniser and a microphone from the host, both ports from core.
   * Absent, or a `voice` policy of `off`: no microphone button. The transcript is inserted into the entry
   * for review and never sent. Hold **F9** (or the button) to speak; Esc cancels.
   */
  readonly dictation?: {
    readonly transcriber: Transcriber;
    readonly recorder: Recorder;
    /** The person's term list, read at each recording (ADR 0010 point 9). */
    readonly terms?: () => readonly string[];
    readonly lang?: string;
    /** The microphone of a hold is live: the host's haptic tick, if it has one. */
    readonly onCapturing?: () => void;
  };
  /**
   * Hands-free conversation (ADR 0010 stage 3): a streaming recogniser and a microphone from the host.
   * Absent, or a `voice` policy of `off`: the action button only ever dictates. With it, the one
   * action button carries both (ADR 0010, the microphone button, point 7): a hold dictates, a tap
   * starts the conversation (`toggleListening()`) and a tap on its headset button ends it. The text of a finished
   * turn is sent; the answer's end opens the microphone again; silence or a second tap closes it.
   * `whenQuiet` is the read-aloud seam: it resolves when nothing is being spoken.
   */
  readonly conversation?: {
    readonly engine: ConversationEngine;
    readonly whenQuiet?: () => Promise<void>;
    readonly silenceSeconds?: number;
    readonly endOfTurnMs?: number;
    /** The pause tolerance, asked whenever the microphone opens. Absent: normal. */
    readonly patience?: () => Patience;
    /**
     * Questions that wait for the person are said aloud by Lotsman (ADR 0061, point 3.3). `answer`: "ja"
     * and "nein" count for what the voice can say in full, once and never for more. `tell`: they are only
     * said. Asked each time, so a host may answer `tell` while the screen is locked. Absent: nothing is
     * said and nothing said is an answer. A tool of `hostTools.hostConfirmed` is never answered by voice.
     */
    readonly questions?: () => SpokenQuestionMode;
    /**
     * What the host wants to tell the person now, as one text, asked in a pause of the conversation (ADR
     * 0061, point 2.1): never while the person or Lotsman speaks, never while a question waits for its
     * answer. What it returns is said once, so the host forgets it. Call `speakNotices()` when there is
     * something new. Absent: nothing.
     */
    readonly notices?: () => string | null;
    /**
     * *Text only* (ADR 0061, point 2.4): Lotsman listens and answers in writing, and no question is said or
     * answered aloud. `onTextOnly` puts the switch into the options sheet. Absent: no switch, answers are
     * spoken.
     */
    readonly textOnly?: boolean;
    readonly onTextOnly?: (on: boolean) => void;
    /** Whether short phrases may fill a wait ("Let me see."), asked each turn. Absent: yes. */
    readonly fillers?: () => boolean;
    /** May Lotsman offer a faster model when a conversation starts (`talk-model.ts`)? Absent: never. */
    readonly fastModel?: FastModelHost;
  };
  /**
   * The talk view (ADR 0061, point 8.2): another face of the same chat, with the last exchange in large type and one
   * large control to talk. One button leads to the text and back. It needs `conversation`; without that, or with a
   * `voice` policy of `off`, it is not offered. Absent: the chat is as it was.
   */
  readonly talkView?: TalkViewOptions;
  /**
   * A new conversation has its session and its record — the host's chance to list it.
   *
   * **Called before the widget updates its own view**, so a host that adds the row and names the
   * conversation does so in the order a person reads: the list first, then the pane.
   */
  readonly onConversation?: (record: SessionRecord, current: boolean) => void;
  /** A line from the agent that is not a transcript entry. The widget also logs it — see `#onNotice`. */
  readonly onNotice?: (message: string) => void;
  /**
   * Something a host showing several chats lists may have changed: the turn state, the queue, or a
   * confirmation. Read `turnRunning`, `awaitingPerson` and `queued` afterwards (ADR 0015).
   */
  readonly onActivity?: () => void;
  /** The clock, injected so a screenshot run is the only place a real one is used. */
  readonly now?: () => string;
}

/** Something that waits for the person in a chat, for a host that has it said in another one's conversation. */
export interface WaitingQuestion {
  readonly id: string;
  /** The folder of the session that asks. */
  readonly cwd: string | null;
  /** Absent: not a permission question, only the screen answers it, or `said`. */
  readonly question?: PermissionQuestion;
  /** Answer it with one of its options, like a tap on its card; `null` declines. A no-op once it is gone. */
  readonly answer: (optionId: string | null) => void;
  /** A second card that answers it, for the talk view. Absent: it is answered somewhere else. */
  readonly card?: () => Gtk.Widget;
}

/** The same, with the session it comes from as a voice names it; `null`: it cannot be named (`nameSession`). */
export interface QuestionElsewhere extends WaitingQuestion {
  readonly from: SpokenSession | null;
  /** The session's title as the person knows it, for the screen. */
  readonly title?: string;
  /**
   * A question of the host's own, in its words: `answer` gets `HOST_YES` for a "ja" that counts, `null` for "nein". Only
   * with `byVoice`, and only if everything it would start is in the sentence. Give it a `card`.
   */
  readonly said?: SpokenQuestion;
}

/** What waits here: the question, when it is one of permission, and what builds a second card for it. */
interface Waits {
  readonly question?: PermissionQuestion;
  readonly card?: () => Gtk.Widget;
}

/** After text of the answer, this long without more of it is a pause and not the middle of a sentence. */
const ANSWER_PAUSE_MS = 1500;

function sessionWaits(from: SpokenSession | null): string {
  const who = from
    ? fmt(_('The session {title} is waiting for you.'), { title: from.title })
    : _('Another session is waiting for you.');
  return `${who} ${_('That only works with a tap.')}`;
}

/** For what only the screen can answer: an agent's own question, a confirmation of Lotsman's. */
function waitsSentence(): string {
  return `${_('A question waits on the screen.')} ${_('That only works with a tap.')}`;
}

/** The main loop's timer as a promise: the host's clock for `ReadAloud`. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });
}

export class LotsmanChat extends Adw.Bin {
  // The GType name is also the template's `template $LotsmanChat` — the two must agree, and
  // `chat.blp` is where the tree is.
  static readonly GTypeName = 'LotsmanChat';

  /** The five states of a conversation. `chat.blp` names them; this is the only field that switches. */
  declare readonly _stack: Gtk.Stack;
  /** The host's "nothing is open" page, or an empty bin when the host has no such state. */
  declare readonly _closedHost: Adw.Bin;
  /** The host's "no agent found" page. Filled by the host, shown by `showNoAgent()`. */
  declare readonly _checkingHost: Adw.Bin;
  declare readonly _noAgentHost: Adw.Bin;
  declare readonly _transcriptHost: Adw.Bin;
  declare readonly _composerHost: Adw.Bin;
  /** The usage line above the composer; filled with `#usage.widget`. */
  declare readonly _usageHost: Adw.Bin;
  /** Holds the settings card of a new chat (`new-chat-card.ts`). */
  declare readonly _newChatCardHost: Adw.Bin;
  /** The free-model warning above the composer. Shown by `#renderFreeModelNotice` only. */
  declare readonly _freeModelNotice: Gtk.Box;
  declare readonly _freeModelLabel: Gtk.Label;
  declare readonly _freeModelConnect: Gtk.Button;
  declare readonly _freeModelDismiss: Gtk.Button;
  /** The model a conversation left behind (`talk-model.ts`). */
  declare readonly _talkModelNotice: Gtk.Box;
  declare readonly _talkModelLabel: Gtk.Label;
  declare readonly _talkModelBack: Gtk.Button;
  declare readonly _talkModelDismiss: Gtk.Button;
  /** The rate-limit / model-refusal banner. Shown by `#renderLimitNotice` only. */
  declare readonly _limitNotice: Gtk.Box;
  declare readonly _limitHeading: Gtk.Label;
  declare readonly _limitBody: Gtk.Label;
  declare readonly _limitAccountNote: Gtk.Label;
  declare readonly _limitAccount: Gtk.Button;
  declare readonly _limitAccountLabel: Gtk.Label;
  declare readonly _limitConnect: Gtk.Button;
  declare readonly _limitChooseModel: Gtk.Button;
  /** The chat's folder is gone. Shown by `#renderMissingFolder` only. */
  declare readonly _folderNotice: Gtk.Box;
  declare readonly _folderHeading: Gtk.Label;
  declare readonly _folderBody: Gtk.Label;
  declare readonly _folderProblem: Gtk.Label;
  declare readonly _folderCreate: Gtk.Button;
  declare readonly _folderChoose: Gtk.Button;
  declare readonly _folderWithout: Gtk.Button;
  /** The newer-adapter notice (issue #433). Shown by `#renderAdapterNotice` only. */
  declare readonly _setupNotice: Gtk.Box;
  declare readonly _setupCommand: Gtk.Label;
  declare readonly _setupStart: Gtk.Button;
  declare readonly _adapterNotice: Gtk.Box;
  declare readonly _adapterHeading: Gtk.Label;
  declare readonly _adapterBody: Gtk.Label;
  declare readonly _adapterRestart: Gtk.Button;
  declare readonly _limitDismiss: Gtk.Button;
  /** A steered message that waits for a tool (ADR 0037). Shown by `#renderSteerWait` only. */
  declare readonly _steerNotice: Gtk.Box;
  declare readonly _steerLabel: Gtk.Label;
  declare readonly _steerStop: Gtk.Button;
  declare readonly _writeToParent: Gtk.Button;
  declare readonly _compactionNotice: Gtk.Box;
  declare readonly _compactionSpinner: Gtk.Spinner;
  declare readonly _compactionFailed: Gtk.Image;
  declare readonly _compactionLabel: Gtk.Label;

  /** One transcript view for the whole widget, refilled per session. See the constructor. */
  readonly #transcript: TranscriptView;
  readonly #composer: Composer;
  /**
   * Reading the agent's answers aloud, or `null` when the host offered no engine (or forbade one).
   *
   * **The decisions are core's, as ever.** What counts as a sentence, when one is complete enough to
   * speak, what is dropped as code: all `read-aloud.ts`. This file contributes the four moments —
   * text arrived, the turn ended, the person stopped it, the toggle moved — and nothing else.
   */
  readonly #readAloud: ReadAloud | null;
  /** The voice was looked for, or is about to be (`#checkVoiceSoon`). */
  #voiceChecked = false;
  /** Decides whether the toggle may go on: the voice must exist, after one explained download. */
  readonly #voice: VoiceGate | null;
  readonly #voiceDialogs = new VoiceDialogs();
  #talkModel: TalkModel | null = null;
  readonly #waitingWords = new WaitingWords();
  /** Its own instance: the model question must not close a voice download's progress. */
  readonly #modelDialogs = new VoiceDialogs();
  /** A speech model is hundreds of MB: on mobile data the person is asked first (ADR 0010, point 14). */
  readonly #downloadConsent: DownloadConsent = {
    metered: () => Gio.NetworkMonitor.get_default().get_network_metered(),
    confirm: (notice) => this.#modelDialogs.confirm(notice, this),
    dismiss: () => this.#modelDialogs.close(),
  };
  readonly #onReadAloudChanged: ((on: boolean) => void) | undefined;
  /** Push to talk, or `null` when no recogniser was offered or the policy says `off`. */
  readonly #dictation: PushToTalk | null;
  #dictationKeyHeld = false;
  /** Monotonic µs at which the running recording began, and the timer that redraws its clock. */
  #recordingSince = 0;
  #recordingTick = 0;
  #briefHintTimer = 0;
  /** The hands-free mode, or `null` when the host offered no conversation engine. */
  readonly #handsFree: HandsFree | null;
  /** The questions of this chat as the voice says them; `null` where the host does not want that. */
  readonly #questions: SpokenQuestions | null;
  /** What the host wants said in a pause; `null` without `conversation.notices`. */
  readonly #spokenNotices: SpokenNotices | null;
  /** What waits for the person here, by id. */
  readonly #waits = new Map<string, Waits>();
  /** What waits in other chats and is said in this one's conversation. */
  readonly #elsewhere = new Map<string, QuestionElsewhere>();
  /** The other face of the chat; `null` for a host that did not ask for one. */
  readonly #talk: TalkFace | null;
  /** The question a jump asked for (`revealQuestion`), by its id here. */
  #askedFor: string | null = null;
  /** The engine has said whether it can hear. */
  #hearingKnown = false;
  /** When text of the running answer came last, on the monotonic clock; 0: none runs. */
  #answerText = 0;
  #pauseDue = false;
  /** Whether a conversation was on when the host was last told. */
  #talked = false;
  /** Names for what waits and has no id of its own. */
  #told = 0;
  /** Messages typed or spoken while a turn runs; FIFO, one turn each (ADR 0010, "The queue"). */
  readonly #queue: SendQueue = sendQueue({
    send: (text, queued, images, dictated, again, person, answers) =>
      this.#startTurn(
        text,
        queued,
        images,
        dictated,
        again,
        // Only an act of the person's takes along what they wrote before.
        person ? this.#transcript.undelivered.filter(goesAlong) : [],
        answers,
      ),
    onChange: (items) => {
      this.#composer?.setQueue(items, this.#spoken.graceEnds);
      this.#transcript?.setWaitingAnswers(items.flatMap((item) => (item.answers ? [item.answers] : [])));
      this.#talk?.render();
      this.#sendNow.queueChanged();
      this.#hostActivity?.();
    },
  });
  /** The dictations in that queue: their place while they decode, their grace period, edit and discard. */
  readonly #spoken: SpokenMessages = spokenMessages({
    queue: this.#queue,
    turn: () => this.#agent.snapshot.state,
    insert: (text, images, dictated) => {
      // After the insert: replacing a selection may empty the entry on the way, which forgets.
      this.#insert(text);
      if (dictated) this.#draftDictations.add(text);
      if (images?.length) this.#restoreImages(images);
    },
    composing: () => (this.#talk?.shown === 'talk' ? this.#talk.view.text !== '' : this.#composer.hasDraft),
    cancelDictation: () => this.#dictation?.cancel(),
    now: () => GLib.get_monotonic_time() / 1000,
  });
  /** "Send now": interrupt the turn so the queue goes out at once (ADR 0010, point 12). */
  readonly #sendNow: SendNow = sendNow({
    queue: this.#queue,
    spoken: this.#spoken,
    turn: () => this.#agent.snapshot.state,
    interrupt: () => {
      this.#cancelTurn();
      // In a conversation the microphone reopens at once, as after an Esc during speech.
      this.#handsFree?.interruptSpeech();
    },
    // An agent that takes a message into its turn is not interrupted (ADR 0037).
    steer: {
      can: (message) => this.#agent.snapshot.canSteer === true && !message.text.startsWith('/'),
      send: (message) =>
        this.#agent.steer(
          message.text,
          message.images ?? [],
          this.#dictatedNote(message.dictated === true),
          this.#steerId(message),
          message.answers ?? null,
        ),
      taken: (message) => {
        this.#steered.push(message);
        this.#renderSteerWait();
      },
    },
    onMiss: (miss) => this.#briefHint(sendNowMissSentence(miss)),
    onPhase: (phase) => this.#composer?.setSendNowBusy(phase !== 'idle'),
  });
  /** What this chat added to the last turn; what the agent has not read of it can go out again. */
  #steered: QueuedMessage[] = [];
  /** Several chats can add to one turn, so an id names the chat as well as its message. */
  readonly #steerPrefix = GLib.uuid_string_random();
  readonly #steerId = (message: QueuedMessage): string => `${this.#steerPrefix}:${message.id}`;
  /**
   * The dictations in the entry that were not sent yet. An entry emptied by hand forgets them
   * (`onDraftEmptied`), so a sentence typed afterwards is the person's own.
   */
  readonly #draftDictations: DictationDraft = dictationDraft();
  readonly #pages: ChatPages | undefined;
  readonly #leavePages: () => void;
  /** What a page last put into the entry. */
  #fromPage = '';
  /** A page wants to say something to the agent (ADR 0066 point 5): it is the person's to send, change or delete. */
  #takeFromPage(words: string): void {
    if (words.length > PAGE_SAY_MAX) {
      this.#briefHint(_('The page’s text is too long to add.'));
      return;
    }
    // Only the entry shows what is in it before it goes out.
    this.#talk?.show('text', false);
    this.#composer.startDraft(withPageWords(this.#composer.text(), this.#fromPage, words));
    this.#fromPage = words;
    this.#briefHint(_('Added by the page, not sent yet.'));
  }
  /** Words for the person to look at before they go: into the entry they have in front of them. */
  #insert(text: string): void {
    if (this.#talk?.shown === 'talk') this.#talk.view.putBack(text);
    else this.#composer.insertAtCursor(text);
  }

  /** Pictures are only in the text's entry, so that is where the person sees them come back. */
  #restoreImages(images: readonly PromptImage[]): void {
    if (images.length > 0) this.#talk?.show('text', false);
    this.#composer.restoreImages(images);
  }

  /** The line under the entry, on whichever face is shown. */
  #hint = '';
  #setHint(text: string): void {
    this.#hint = text;
    this.#composer?.setHint(text);
    this.#talk?.render();
  }

  /** Empty the entry, and with it what is known about the dictations in it. */
  #clearEntry(): void {
    this.#draftDictations.emptied();
    this.#composer.clearDraft();
  }
  /** Double Esc: the first press arms the cancel, a second inside the window cancels. */
  readonly #escape: EscapeArbiter = escapeArbiter(() => GLib.get_monotonic_time() / 1000);
  #hintTimer = 0;
  /**
   * The agent's own configuration, on the composer card's bottom line.
   *
   * **Its own field and its own object even though its widget sits inside the composer's card,
   * because the two have different clocks.** The composer re-renders on every turn state move; this
   * re-renders when the agent answers about its options.
   */
  readonly #config: ConfigRow;
  /** Context free, the nearest limit, the cost (ADR 0017). Its own clock again: `onUsage`. */
  readonly #usage: UsageIndicator;
  /**
   * The approval dialog. One per widget, because one question is ever shown at a time —
   * `@lotsman/core`'s `permission.ts` queues the rest, and `PermissionDialog.show` replaces rather
   * than stacks.
   */
  readonly #permissions: PermissionCards;
  readonly #asks: AskCards;
  /** Published question id (`W3`) → its card, while it is open: where a jump lands (ADR 0034). */
  readonly #targets = new Map<string, { readonly wait: string; readonly card: () => Gtk.Widget | null }>();
  readonly #publishAsk: LotsmanChatOptions['publishAsk'];
  /** The modal a failure earns. Only ever raised from `#onSnapshot`; `failure.ts` decides what it says. */
  readonly #failures: FailureDialog;
  readonly #signIn = new SignInDialog();
  readonly #adapterDialog = new AdapterDialog();
  #adapterOffers: readonly AdapterOffer[];
  #notOffered: readonly NotOffered[];
  readonly #login: LoginDialog;
  /** The Session info page from the most recent `sessionInfoPage()` call — what
   * `openSessionInfoServer` (`LOTSMAN_APP_SESSION_INFO_SERVER`) acts on, since `extraPages` builds a
   * fresh one every time the preferences dialog opens. */
  #sessionInfo: SessionInfoPage | null = null;
  #providerOnboarding: boolean;
  /** The agent is held to the host's tools (`limits`), so a folder means nothing to it. */
  readonly #hostOnly: boolean;
  /** The free-model warning offers to connect a provider. */
  readonly #connectInWarning: boolean;
  #connection: ConnectionFacts = { kind: 'unknown' };
  #onboardingDismissed = false;
  /** True from construction until the probe answers, so the page waits instead of flashing "New chat". */
  #probing = false;
  /** A dev hook's stand-in for the probe and for `hasLogin`; see `stageOnboarding`. */
  #onboardingStaged = false;
  #onboardingPage: OnboardingPage | null = null;
  /** The probe in flight, and the way to end it early: `shutdown()` must not leave its server behind. */
  #probe: Promise<void> | null = null;
  readonly #probeAbort = new AbortController();
  /** The agent the widget starts, which is also the one a login is for. */
  readonly #loginAgent: AgentCommand;
  readonly #resolveAgent: ResolveAgent | undefined;
  /**
   * The failure this widget has already put a dialog up for, held by identity.
   *
   * `#onSnapshot` runs on every state move and `attachment` stays `failed` until the next attach, so
   * a guard on "is a dialog up right now" is not a guard at all — dismissing one clears it and the
   * next emit opens it again. The decision is `failureToShow`; this is where the answer is kept.
   */
  #shownFailure: AgentAttachment | null = null;
  /**
   * The free model whose warning the person closed in this conversation. Forgotten by `open()` and
   * `newChat()`, so the next conversation warns again — `freeModelWarningDue` has the reason.
   */
  #freeModelDismissed: string | null = null;
  /**
   * The `at` of every limit banner the person closed, across sessions: switching back keeps it
   * closed, and a repeat refusal has a new `at` and shows again. The host's, so that it outlives this chat.
   */
  readonly #limitDismissed: Set<string>;
  /** The model the row shows, whether the agent reported it or a pick waits for it. */
  #rowModel: string | null = null;
  /** The banner of the opened record's failed last turn (`noticeOnRecord`), for a controller that never saw it. */
  #recordedNotice: LimitNotice | null = null;
  /** The person's last message as recorded, and what this chat last sent itself, for "Send again". */
  #lastPrompt: TranscriptEntry | null = null;
  #lastSent: SentMessage<PromptImage> | null = null;
  /** The pictures of messages that may still have to go out again, by the `at` of their lines. */
  readonly #heldPictures = new Map<string, readonly PromptImage[]>();
  /** The earlier messages the last turn took along: "Send again" repeats them too. */
  #lastEarlier: readonly string[] = [];
  #turnFailed = false;
  #runningTasks: readonly string[] = [];
  #runningSubagents: readonly string[] = [];
  #isSubagent = false;
  readonly #reset: ChatReset;
  /** The backend resets the conversation, and whether it did before it said it was over. */
  #rewinding = false;
  #rewound = false;
  /** Takes the limit banner down when the limit the provider named is over. */
  #limitTimer = 0;
  /** How long the running turn has said nothing (`core/turn-silence.ts`); its note replaces "Working". */
  readonly #silence = new TurnSilence();
  /** Re-checks the silence while a turn thinks; `0` otherwise. */
  #silenceTimer = 0;
  /** The turn state and the turn note the last snapshot gave, for a re-check between snapshots. */
  #noteState: TurnState = 'idle';
  #noteBase = '';
  /** Whether the silence note is on screen, so a line from the agent puts the usual note back at once. */
  #silenceShown = false;
  /** Set on shutdown: a late snapshot must not arm the timer again. */
  #silenceEnded = false;
  /** The turn machinery. One per widget, one agent subprocess behind it. */
  readonly #agent: ChatBackend;
  /** The session on screen, or `null` while none is. */
  #openRecord: SessionRecord | null = null;
  readonly #newChat: LotsmanChatOptions['newChat'];
  #newChatAgents: readonly NewChatAgent[];
  readonly #agentsNow: () => readonly NewChatAgent[];
  /** The folder the person last chose in this widget and used. */
  #lastCwd: string | null = null;
  /** The waiting chat's folder is the person's own choice. */
  #cwdChosen = false;
  /** The waiting chat was filled from a spec: its agent, model and effort are nobody's choice for the next one. */
  #filledIn = false;
  /** The look whose answer counts; another folder begins another one. */
  #ownFolderLook: object | null = null;
  /** The folder the waiting new chat will run in. */
  #waitingCwd: string | null = null;
  readonly #onFolderUsed: LotsmanChatOptions['onFolderUsed'];
  readonly #startFolder: StartFolderKeeper | undefined;
  readonly #ownFolderHost: OwnFolderHost | undefined;
  /** What the waiting chat's folder offers for a worktree of its own, and what the person wants. */
  #ownFolder: OwnFolderChoice | null = null;
  /** The session host behind this chat has said that it can make one. */
  #makesOwnFolder = false;
  readonly #newSessionMemory: () => NewSessionMemory;
  readonly #onNewSessionUsed: LotsmanChatOptions['onNewSessionUsed'];
  /** The agent the waiting new chat runs on: an index into `#newChatAgents`, or the host's one agent. */
  #newChatAgentIndex = 0;
  /** The settings card on the empty new chat (ADR 0021 stage 1). */
  readonly #card: NewChatCardView;
  /** Lines from the agent (not the person's own) drawn so far; a host's mid-turn hook waits for one. */
  #streamed = 0;
  /**
   * The spawn-time closer, once the agent has one.
   *
   * Held so `shutdown()` is not the only thing that knows a process exists: during the handshake
   * there is one and no turn, and a host closing in that moment would otherwise leave it running.
   */
  #agentClose: (() => void) | null = null;
  /** Lines from the agent that are not transcript entries. See `#onNotice`. */
  readonly #notices: string[] = [];
  /** When each agent's adapter last changed while this window ran, ISO by agent id (`markAdapterChanged`). */
  readonly #adapterChanges = new Map<string, string>();
  /** Why no prompt can be sent at all (no agent found), or `undefined`. Feeds the composer. */
  #offReason: string | undefined;
  /** Why nothing can be sent from here. A subagent takes a message when its agent says so (ADR 0051). */
  get #unavailable(): string | undefined {
    return (
      this.#offReason ??
      (this.#isSubagent && this.#agent.snapshot.subagent?.canWrite !== true ? subagentReadOnly() : undefined)
    );
  }
  readonly #gate: LotsmanChatOptions['gate'];
  readonly #publish: LotsmanChatOptions['publishQuestion'];
  readonly #hostConversation: LotsmanChatOptions['onConversation'];
  readonly #onFolderBack: LotsmanChatOptions['onFolderBack'];
  readonly #accountsFor: LotsmanChatOptions['accountsFor'];
  readonly #onAccountChanged: LotsmanChatOptions['onAccount'];
  readonly #onLeftLimit: LotsmanChatOptions['onLeftLimit'];
  /** Its folder is being made or changed right now. */
  #restoringFolder = false;
  /** Why the last tap about the folder did not work. */
  #folderProblem: string | null = null;
  /** The session a tap outside this chat was for (`goOnWithFolder`), until its host has said how it is. */
  #folderTap: string | null = null;
  readonly #hostNotice: LotsmanChatOptions['onNotice'];
  readonly #hostActivity: LotsmanChatOptions['onActivity'];
  readonly #onWriteToSubagent: LotsmanChatOptions['onWriteToSubagent'];
  readonly #onWriteToParent: LotsmanChatOptions['onWriteToParent'];
  /** Hidden behind another chat in the host: silent, and a failure waits to be shown. */
  #background = false;
  readonly #modelPolicy: ModelPolicy | undefined;
  /** Whether the free models may be used in this chat. */
  readonly #freeModels: boolean;
  readonly #onSignedIn: LotsmanChatOptions['onSignedIn'];
  readonly #confirmTool: LotsmanChatOptions['confirmTool'];
  readonly #allowCustomProviders: boolean;
  readonly #devices: Pick<LotsmanChatOptions, 'newChatDevices' | 'onNewChatDevice'>;

  constructor(options: LotsmanChatOptions) {
    super();
    installWidgetCss();
    this.#login = new LoginDialog(options.scrollArea);
    this.#usage = new UsageIndicator(() => this.#agent.usage, {
      sections: (view) => usageSections(view, this.#accounts(), new Date()),
      ...(options.scrollArea ? { scrollArea: options.scrollArea } : {}),
    });

    this.#limitDismissed = options.limitMemory?.settled ?? new Set();
    this.#offReason = options.noAgent?.sendReason;
    this.#newChat = options.newChat;
    this.#onFolderUsed = options.onFolderUsed;
    this.#startFolder = options.startFolder;
    this.#ownFolderHost = options.ownFolder;
    this.#newSessionMemory = options.newSessionMemory ?? (() => EMPTY_NEW_SESSION_MEMORY);
    this.#onNewSessionUsed = options.onNewSessionUsed;
    this.#devices = { newChatDevices: options.newChatDevices, onNewChatDevice: options.onNewChatDevice };
    this.#card = new NewChatCardView({
      onAgent: (index) => this.#chooseNewChatAgent(index),
      onPage: (page, anchor) => {
        this.#config.openPageAt(page, anchor);
      },
      onFolder: () => this.#chooseFolder(),
      onStartFolder: (on) => this.#keepStartFolder(on),
      onOwnFolder: (on, branch) => {
        if (this.#ownFolder) this.#wantOwnFolder({ ...this.#ownFolder, on, branch });
      },
      onFolderSetup: (setup) => {
        if (this.#ownFolder) this.#ownFolder = { ...this.#ownFolder, setup, setupTyped: true };
      },
      onMcpToggle: (name, on) => this.#agent.setMcpServer(name, on),
      ...(options.mcpDefaultsKeeper ? { mcpDefaults: options.mcpDefaultsKeeper } : {}),
      onDevice: (index) => {
        if (index <= 0) return;
        this.#devices.onNewChatDevice?.(index);
        this.refreshNewChatDevices();
      },
      onInstallAdapter: (offer) => {
        const restart = options.restartApp?.() ?? null;
        this.#adapterDialog.ask(this, offer, {
          ...(restart ? { restart } : {}),
          ...(options.adapterReadyAtOnce ? { readyAtOnce: true } : {}),
          installed: () => options.onAdapterInstalled?.(offer.id),
        });
      },
      ...(options.onUpdate ? { onUpdate: options.onUpdate } : {}),
    });
    this._newChatCardHost.child = this.#card.widget;
    this.#adapterOffers = options.adapterOffers ?? [];
    this.#notOffered = options.notOffered ?? [];
    this.#agentsNow = () => (options.resolveAgent ? agentsNow(options.newChatAgents) : []);
    this.#newChatAgents = this.#agentsNow();
    this.#gate = options.gate;
    this.#publish = options.publishQuestion;
    this.#publishAsk = options.publishAsk;
    this.#hostConversation = options.onConversation;
    this.#onFolderBack = options.onFolderBack;
    this.#accountsFor = options.accountsFor;
    this.#onAccountChanged = options.onAccount;
    this.#onLeftLimit = options.onLeftLimit;
    this.#hostNotice = options.onNotice;
    this.#hostActivity = options.onActivity;
    this.#onWriteToSubagent = options.onWriteToSubagent;
    this.#onWriteToParent = options.onWriteToParent;
    this.#loginAgent = options.agent;
    this.#resolveAgent = options.resolveAgent;
    this.#providerOnboarding = options.providerOnboarding === true;
    this.#hostOnly = options.limits !== undefined;
    this.#connectInWarning = options.providerOnboarding === 'in-warning';
    this.#modelPolicy = options.modelPolicy;
    this.#freeModels = freeModelsAllowed(modelPolicyUnder(options.limits, options.modelPolicy));
    this.#onSignedIn = options.onSignedIn;
    this.#confirmTool = options.confirmTool;
    this.#allowCustomProviders = options.allowCustomProviders === true;
    // `this` rather than a window, which is why `PermissionDialog` and `FailureDialog` take a
    // `Gtk.Widget`: a widget a host embeds does not know what window it will end up in, and
    // `Adw.Dialog.present` walks up to the root by itself.
    this.#failures = new FailureDialog();
    // **One transcript view for the whole widget, refilled — not a stack child per session.** Thirty
    // sessions would otherwise mean thirty scrollers and a composer whose entry and scroll position
    // are rebuilt on every click. One view, `setEntries` on each open, is also the reason a session
    // switch cannot leak a row from the previous transcript — the rebuild is total, not a diff.
    this.#transcript = new TranscriptView({
      ...(options.toolPresenter ? { toolPresenter: options.toolPresenter } : {}),
      ...(options.scroller ? { scroller: options.scroller } : {}),
      ...(options.textGuard ? { textGuard: options.textGuard } : {}),
      onSendAgain: (goOn) => (goOn ? this.#goOn() : this.#sendAgain()),
      onSendEarlier: (at) => this.#sendEarlier(at),
      onAnswer: (answer, text) => this.#onAnswer(answer, text),
      ...(options.pages ? { pages: { desk: options.pages, session: () => this.openSessionId } } : {}),
    });
    this.#pages = options.pages;
    this.#leavePages =
      options.pages?.listen({
        shows: (session) => session === this.openSessionId && !this.#unavailable && this.get_mapped(),
        say: (text) => this.#takeFromPage(text),
      }) ?? (() => undefined);
    this.#transcript.setCanSendAgain(this.#unavailable === undefined);
    this.#transcript.setClosed(this.#unavailable);
    // **Named now rather than at `open()`.** A first prompt creates its session inside the
    // controller, so that path never calls `open()` — and a caption only `open()` filled would leave
    // the *first* answer of a new chat with a bare timestamp and no speaker. `open()` still overrides
    // this with the record's own agent: a stored session may have run on the other copy.
    this.#transcript.setAgentName(options.agent.id);
    this.#permissions = new PermissionCards(
      this.#transcript,
      (ids) => this.#transcript.setWaiting(ids),
      options.toolPresenter,
    );
    this.#asks = new AskCards(this.#transcript);
    // **Before the controller, and that order is deliberate.** `onConfig` is a closure over this
    // field, so a controller that emitted a config view from its own constructor would reach a
    // `#config` that does not exist yet.
    this.#config = new ConfigRow({
      scrollArea: options.scrollArea,
      // One path out of the row and into the protocol. The widget does not check the value, does not
      // look the control up, and does not decide whether this is a change — the controller does all
      // of that (`setConfigOption`), and a widget-level check would be a second opinion with no tests.
      onSelect: (controlId, value) => {
        void this.#pickOption(controlId, value);
      },
      onPermissionMode: (mode) => this.#agent.setPermissionMode(mode),
      onSwitch: (controlId, on) => {
        void this.#agent.setConfigSwitch(controlId, on);
      },
      onMcpToggle: (name, on) => this.#agent.setMcpServer(name, on),
      onAccount: ({ account }) => void this.#accountChosen(account, false),
      accounts: () => this.#accounts(),
      recentModels: () => options.recentModels?.(this.#agentIdNow) ?? [],
      // The card lists the sheet's rows, so it is redrawn whenever they are.
      onSettings: () => this.#renderCard(),
    });
    this.#agent = (options.backend ?? ownAgentSession)({
      command: options.agent,
      nodeMajor: gatherNodeMajor,
      folderGone,
      makeFolder,
      ...(options.ownFolder ? { makeOwnFolder: options.ownFolder.make } : {}),
      ...(options.configCache ? { configCache: options.configCache } : {}),
      ...(options.limitMemory ? { limitMemory: options.limitMemory } : {}),
      ...(options.commandMemory ? { commandMemory: options.commandMemory } : {}),
      ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
      // A conversation asks the agent for spoken-style answers; read at send time, never stored.
      turnContext: () => {
        const voice = this.#speaksAnswers ? voiceTurnContext(this.#readAloud?.tags ?? null) : null;
        const host = options.turnContext?.() ?? null;
        return host && voice ? `${host}\n\n${voice}` : (host ?? voice);
      },
      inlinePermissions: true,
      ...(options.appendTurns ? { append: options.appendTurns } : {}),
      ...(options.createSession ? { create: options.createSession } : {}),
      ...(options.history ? { history: options.history } : {}),
      ...(options.saveWanted ? { saveWanted: options.saveWanted } : {}),
      ...(options.saveReported ? { saveReported: options.saveReported } : {}),
      ...(options.saveFolder ? { saveFolder: options.saveFolder } : {}),
      ...(options.toAccount ? { toAccount: options.toAccount } : {}),
      ...(options.saveAccount ? { saveAccount: options.saveAccount } : {}),
      ...(options.saveMcp ? { saveMcp: options.saveMcp } : {}),
      ...(options.agentSource ? { source: options.agentSource } : {}),
      ...(options.resolveAgent ? { resolveAgent: options.resolveAgent } : {}),
      ...(options.contextLimit ? { contextLimit: options.contextLimit } : {}),
      ...(options.inheritedEnv ? { inheritedEnv: options.inheritedEnv } : {}),
      // Forwarded as the host gave them. `@lotsman/core` passes them to `session/new` and never reads
      // past `type`, so a host wires its own servers in without a line of widget-specific code.
      ...(options.supervisedMcpServers ? { supervisedMcpServers: options.supervisedMcpServers } : {}),
      ...(options.mcpServers || options.profile
        ? { mcpServers: options.mcpServers ?? options.profile?.mcpServers ?? [] }
        : {}),
      ...(options.showTool ? { showTool: options.showTool } : {}),
      ...(options.mcpDefaults ? { mcpDefaults: options.mcpDefaults } : {}),
      ...(options.mcpKnown ? { mcpKnown: options.mcpKnown } : {}),
      ...(options.ownMcpServers ? { ownMcpServers: options.ownMcpServers } : {}),
      ...(options.canHoldOwnMcp ? { canHoldOwnMcp: options.canHoldOwnMcp } : {}),
      // **The host's model rule, to the one place that sends a prompt.** The widget keeps no copy: the
      // controller filters the row, computes the composer's block and refuses in front of the wire, so
      // the policy is asked once per question rather than once per surface.
      ...(options.modelPolicy ? { modelPolicy: options.modelPolicy } : {}),
      // **The host's tool rules, to the same one place.** The widget keeps no copy of these either:
      // a tool the host confirms must be recognised in front of the wire, not in front of a dialog.
      ...(options.hostTools ? { hostTools: options.hostTools } : {}),
      ...(options.limits ? { limits: options.limits } : {}),
      ...(options.now ? { now: options.now } : {}),
      events: {
        onSnapshot: (snapshot) => this.#onSnapshot(snapshot),
        onEntries: (entries) => this.#onEntries(entries),
        onImagesRefused: (text) => this.#insert(text),
        onNotStarted: (text) => this.#onNotStarted(text),
        onConversation: (record, current) => this.#onConversation(record, current),
        onNotice: (message) => this.#onNotice(message),
        onRewound: (sessionId, result) => this.#onRewound(sessionId, result),
        onFolder: (sessionId, cwd) => options.onFolder?.(sessionId, cwd),
        onAccount: (sessionId, account) => this.#onAccount(sessionId, account),
        // Kept so a host's close path can end a process that exists while the handshake is still
        // running and no turn has been awaited. `shutdown()` already ends it; this is the same
        // closer, held so that path is not the only thing that knows a process exists.
        onCloser: (close) => {
          this.#agentClose = close;
        },
        // **The dialog, through the controller's gate, with the host's own gate in front of it.**
        // `#ask` is the whole of what this widget contributes to an approval: it shows the question
        // and resolves with the id that was pressed. It decides nothing about that id — a dismissal
        // arrives as an id the agent never offered, and what it means is `permission.ts`'s to say.
        onPermission: (question) => this.#ask(question),
        // Auto, a grant or a tool that needs no question: the host's gate is asked there too.
        ...(options.gate
          ? { onHostGate: async (question) => (await options.gate!(question)) === 'ask' }
          : {}),
        // Another viewer of the same hosted session answered (plan session-host 3.2).
        onPermissionSettled: (questionId, optionId) => this.#permissions.settle(questionId, optionId),
        // **The host's own dialog, for a tool the host confirms.** The widget draws nothing here and
        // decides nothing: it forwards the question and the answer, and `host-tools.ts` says what a
        // `true` is worth. Absent `confirmTool` never reaches this line — the controller reads the
        // callback as absent and declines, which is where that rule belongs.
        ...(options.confirmTool ? { onHostConfirm: (question) => this.#confirm(question) } : {}),
        // **The row, through the controller's decided view.** `config-row.ts` has already decided
        // which controls may exist, what is selected, and what a refusal says.
        // **And the composer with it, because the model is one of its inputs now.** The row and the
        // snapshot run on different clocks on purpose (`onConfig`), and a model change arrives on
        // this one only: opencode pushes a `config_option_update`, no turn state moves, so
        // `onSnapshot` never fires. Without this line the composer's `modelBlock` is whatever the
        // last state move computed — Send still refusing a model the person has already replaced, or
        // worse, still offering to send to one they just picked. Read from `snapshot` again rather
        // than threaded through: the controller is the only honest source for it.
        onMcpToggles: (view) => {
          this.#config.setMcpToggles(view);
          this.#card.setMcpToggles(view);
        },
        // The agent's background jobs and subagents, on their own clock: a job's end arrives after the
        // turn has answered, so the snapshot cannot carry it (ADR 0016).
        // Also an activity: a chat whose work still runs is not retired, and one whose work ended may be.
        onTasks: (view) => {
          this.#runningTasks = view.running.map((task) => task.title);
          this.#runningSubagents = view.running.flatMap((task) => task.childSessionId ?? []);
          this.#composer?.setTasks(view, this.#agent?.snapshot?.sessionId ?? null);
          this.#renderAdapterNotice();
          this.#hostActivity?.();
        },
        onUsage: (view) => this.#usage.setView(view),
        // The agent's slash commands, on their own clock: announced after a session answer, outside turns.
        onCommands: (commands) => this.#composer?.setCommands(commands),
        onPermissionMode: (mode, chosen) => {
          this.#config.setPermissionMode(mode);
          if (chosen) options.onPermissionMode?.(mode);
        },
        onConfig: (view) => {
          const model = modelControl(view);
          this.#rowModel = model?.values[model.selected]?.value ?? null;
          this.#config.setView(view);
          this.#composer.setInput(composerInput(this.#agent.snapshot, this.#unavailable));
          this.#renderFreeModelNotice();
          this.#renderTalkModel();
          // Its button needs the model list, which arrives on this clock.
          this.#renderLimitNotice();
        },
      },
    });
    this.#transcript.setConfirmations(this.#agent.confirmations);
    // **Before the composer, because the composer's toggle exists only if this does.** The gate is
    // core's one function: an engine from the host, and a `voice` policy that does not say `off`.
    // Bound to this chat: an engine that may speak through a server checks the profile's
    // `voice` policy itself and reports its fallback here (ADR 0022).
    const speech = readAloudOffered(options.speech, options.profile?.voice ?? null)
      ? bindSpeech(options.speech, {
          voice: options.profile?.voice ?? null,
          // On screen too: another voice than the chosen one, or none, needs a reason.
          onNotice: (message) => {
            this.#onNotice(message);
            this.#briefHint(message, 8000);
          },
        })
      : null;
    this.#readAloud = speech
      ? readAloud({
          engine: speech,
          // Code, paths and URLs are shown, not read (ADR 0010 stage 1).
          dropInlineCode: true,
          dropPaths: true,
          wait: sleep,
          onNotice: (message) => this.#onNotice(message),
          // Half duplex: the microphone closes while the first sentence of an answer is spoken.
          onSpeechStart: () => this.#handsFree?.speechStarted(),
        })
      : null;
    this.#onReadAloudChanged = options.onReadAloud;
    this.#voice = this.#readAloud
      ? new VoiceGate({
          setup: speech?.setup ?? options.speechSetup,
          confirm: (notice) => this.#voiceDialogs.confirm(notice, this),
          progress: this.#voiceDialogs.progressView(this),
          onChange: (on) => this.#applyReadAloud(on),
          onNotice: (message) => this.#onNotice(message),
        })
      : null;
    const speechUnavailable =
      !this.#readAloud && options.speechUnavailable && (options.profile?.voice ?? null) !== 'off'
        ? options.speechUnavailable
        : undefined;
    this.#spoken.autoSend = options.dictationAutoSend !== false;
    this.#dictation = dictationOffered(options.dictation?.transcriber, options.profile?.voice ?? null)
      ? pushToTalk({
          downloadConsent: this.#downloadConsent,
          recorder: options.dictation!.recorder,
          // Bound to this chat, as the conversation below is.
          transcriber:
            options.dictation!.transcriber.bind?.({
              voice: options.profile?.voice ?? null,
              onNotice: (message) => {
                this.#onNotice(message);
                this.#briefHint(message, 8000);
              },
              onChange: () => this.#renderDictation(),
              onStuck: async (reason, signal) => {
                const close = (): void => this.#modelDialogs.close();
                signal?.addEventListener('abort', close, { once: true });
                const again = await this.#modelDialogs.confirm(stuckNotice(reason), this);
                signal?.removeEventListener('abort', close);
                return again;
              },
            }) ?? options.dictation!.transcriber,
          agree: (service) => this.#modelDialogs.confirm(firstServiceNotice(service), this),
          voice: options.profile?.voice ?? null,
          ...(options.dictation!.terms ? { terms: options.dictation!.terms } : {}),
          ...(options.dictation!.lang ? { lang: options.dictation!.lang } : {}),
          ...(options.dictation!.onCapturing ? { onCapturing: options.dictation!.onCapturing } : {}),
          onState: (state) => {
            // The clock belongs to a recording the person sees: a press that may be a tap has none.
            this.#clockRecording(state.kind === 'recording' && state.held);
            this.#spoken.state(state.kind);
            this.#renderDictation();
          },
          onAvailability: () => this.#renderDictation(),
          // Dictating over Lotsman's own voice would type that voice into the entry: a press silences it.
          silenceSpeech: () => {
            const audible = this.#readAloud?.audible === true;
            if (audible) this.#readAloud?.stop();
            return audible;
          },
          // A hold that brought no text says why, in the line under the bar: a recording that
          // vanishes without a word reads as a message that was sent and lost.
          onMiss: (miss) => this.#briefHint(missSentence(miss)),
          onText: (text) => {
            // A dictation is the person's own message as much as a typed one (`followEnd`).
            this.#transcript.followEnd();
            this.#spoken.text(text);
          },
        })
      : null;
    const hearing = options.conversation?.engine;
    this.#handsFree = handsFreeOffered(hearing, options.profile?.voice ?? null)
      ? handsFree({
          downloadConsent: this.#downloadConsent,
          // Bound to this chat as the voice is: whether a service may hear is its profile's `voice` policy.
          engine:
            hearing.bind?.({
              voice: options.profile?.voice ?? null,
              onNotice: (message) => {
                this.#onNotice(message);
                this.#briefHint(message, 8000);
              },
              onChange: () => this.#renderDictation(),
            }) ?? hearing,
          // What was heard when it broke off stands in the entry, to be sent or finished by hand.
          onLost: (text) => this.#composer.insertAtCursor(text),
          voice: options.profile?.voice ?? null,
          // Half duplex: the microphone reopens only after the last sentence has been spoken.
          whenQuiet: () =>
            options.conversation!.whenQuiet?.() ?? this.#readAloud?.whenQuiet(sleep) ?? Promise.resolve(),
          // Asked for every chunk heard: Lotsman's own voice never comes back as the person's turn.
          speaking: () => this.#readAloud?.audible === true,
          // Barge-in, only where the engine cancels the echo: the person talked over the answer, so
          // the rest of it is not read.
          interruptVoice: () => this.#readAloud?.interrupt(),
          // The safety net behind the microphone's own echo handling: an utterance that repeats what
          // was just read aloud is dropped, and the line under the bar says so.
          spoken: () => this.#readAloud?.recent ?? [],
          onEcho: (text) => this.#briefHint(fmt(_('Ignored my own voice: “{text}”'), { text })),
          ...(options.conversation!.silenceSeconds !== undefined
            ? { silenceSeconds: options.conversation!.silenceSeconds }
            : {}),
          ...(options.conversation!.endOfTurnMs !== undefined
            ? { endOfTurnMs: options.conversation!.endOfTurnMs }
            : {}),
          ...(options.conversation!.patience ? { patience: options.conversation!.patience } : {}),
          // The microphone stays open while the agent works; silence does not count then.
          busy: () => turnRunning(this.#agent.snapshot.state) || this.#queue.next !== null,
          // Said through read-aloud's own gate, and only when the turn goes out now: a queued
          // message waits behind a running turn, and a filler word there would talk over the answer.
          // Only into a real wait (ADR 0061): before a quick answer it would cost half a second. Not while the
          // person is speaking again.
          acknowledge: () => {
            if (!turnRunning(this.#agent.snapshot.state) && this.#queue.next === null)
              void this.#readAloud?.fillSilence(
                this.#waitingWords.turn(options.conversation?.fillers?.() ?? true),
                sleep,
                () => this.#silenceNow(),
              );
          },
          // A spoken utterance never touches what is typed in the entry.
          // Marked as dictated: one that leaves the queue after the conversation ended has lost the
          // conversation's own marker, and `#startTurn` drops this one while the conversation is on.
          onSend: (text) => {
            if (this.#unavailable !== undefined) return;
            const running = turnRunning(this.#agent.snapshot.state);
            this.#queue.submit(text, this.#agent.snapshot.state, [], true);
            // "Nein, die andere Sitzung" is of no use after the turn it corrects.
            if (running && isCorrection(text)) this.sendNow();
          },
          onCommand: (command) => this.#obeyVoice(command),
          onHeard: (text, sinceVoiceMs) => this.#questions?.hear(text, sinceVoiceMs) === true,
          onWaitOver: () => {
            this.#readAloud?.release();
            this.#speakUp();
          },
          onHush: () => this.#speakUp(),
          ...(options.talkView ? { onLevel: (level: number) => this.#talk?.setLevel(level) } : {}),
          onState: (state) => {
            // Answers are spoken for exactly as long as the conversation is on; leaving it (tap, Esc,
            // silence) silences what is still being spoken. The toggle is not involved.
            this.#readAloud?.setConversation(
              state.kind === 'starting' ||
                state.kind === 'installing' ||
                state.kind === 'listening' ||
                state.kind === 'speaking',
            );
            if (this.#handsFree?.active === false) {
              this.#questions?.rest();
              this.#spokenNotices?.rest();
            } else this.#speakUp();
            this.#renderDictation();
            // Which chat the person talks to is what a host's notices and other chats' questions go by.
            if (this.#talked !== this.listening) {
              this.#talked = this.listening;
              this.#hostActivity?.();
            }
          },
        })
      : null;
    const aloud = this.#readAloud;
    const conversation = this.#handsFree;
    const questions = options.conversation?.questions;
    this.#questions =
      aloud && conversation && questions
        ? new SpokenQuestions({
            mode: () => (aloud.muted ? null : questions()),
            // The agent that asks here waits; one that asks elsewhere must not cut this one's answer in two.
            quiet: () =>
              conversation.state.kind === 'listening' &&
              !conversation.hearing &&
              !aloud.audible &&
              !(this.#elsewhere.size > 0 && this.#answerFlows()),
            say: (text) => {
              // The talk view shows the question the voice is at.
              this.#askedFor = null;
              this.#talk?.render();
              return aloud.line(text);
            },
            settle: (id, optionId) => {
              const elsewhere = this.#elsewhere.get(id);
              if (elsewhere) elsewhere.answer(optionId);
              else this.#permissions.settle(id, optionId);
            },
            show: (id) => {
              const card = this.#permissions.card(id);
              if (card) this.#transcript.revealCard(card);
            },
            onUnclear: (text) => this.#briefHint(fmt(_('Neither yes nor no: “{text}”'), { text })),
          })
        : null;
    const notices = options.conversation?.notices;
    this.#spokenNotices =
      aloud && conversation && notices
        ? new SpokenNotices({
            take: notices,
            quiet: () =>
              conversation.state.kind === 'listening' &&
              !conversation.hearing &&
              !aloud.audible &&
              !aloud.muted &&
              !aloud.waiting &&
              this.#questions?.open !== true &&
              !this.#answerFlows(),
            say: (text) => aloud.line(text),
          })
        : null;
    if (options.conversation?.textOnly === true) aloud?.setMuted(true);
    if (this.#handsFree && options.conversation?.fastModel) {
      this.#talkModel = new TalkModel({
        host: options.conversation.fastModel,
        parent: this,
        view: () => this.#agent.configRow,
        fresh: () => this.#agent.snapshot.startsConversation,
        used: () => this.#agent.usage.contextUsed ?? null,
        choose: (controlId, value) =>
          this.#agent
            .setConfigOption(controlId, value)
            .catch((error: unknown) =>
              this.#onNotice(
                `the model was not changed: ${error instanceof Error ? error.message : String(error)}`,
              ),
            ),
        record: (text) => {
          if (this.#agent.snapshot.sessionId === null) return false;
          this.appendHostItem({ type: 'talk-model', text }).catch((error: unknown) =>
            this.#onNotice(String(error)),
          );
          return true;
        },
        onChange: () => this.#renderTalkModel(),
      });
    }
    if (this.#questions) {
      this.#agent.confirmations.subscribe(({ id, status }) => {
        if (status === 'pending') this.#questions?.tell(`confirmation ${id}`, waitsSentence());
        else this.#questions?.drop(`confirmation ${id}`);
      });
    }
    if (options.talkView) this.#agent.confirmations.subscribe(() => this.#talk?.render());
    this.#composer = new Composer({
      // **From the controller's own `snapshot`, not from a hand-written initial value.** A literal
      // `idle / none / null` here would be a second source of truth for the composer's inputs that
      // has to be kept in step with the controller's defaults by hand. Reading the snapshot cannot
      // be stale, because it is the thing itself.
      input: composerInput(this.#agent.snapshot, this.#unavailable),
      // **The config row's widget, into the composer's own card.** `Adw.ToolbarView` has exactly one
      // bottom bar and that one belongs to the composer. The *row* is still this file's (`#config`,
      // its own clock); only its widget travels.
      config: this.#config,
      scrollArea: options.scrollArea,
      onSend: (text, images) => this.#onSend(text, images),
      onDraftEmptied: () => this.#draftDictations.emptied(),
      acceptsImages: () => this.#agent.acceptsImages,
      onNotice: (text) => this.#briefHint(text),
      onQueueRemove: (id) => this.#spoken.remove(id),
      onQueueEdit: (id) => this.#spoken.edit(id),
      onQueueSend: (id) => {
        if (this.#unavailable !== undefined) return;
        this.#transcript.followEnd();
        this.#queue.sendUnsent(id, this.#agent.snapshot.state);
      },
      onQueueClear: () => this.#spoken.clear(),
      onQueueSendNow: () => void this.sendNow(),
      onStopTask: (id) => void this.#stopTask(id),
      ...(options.onOpenSubagent ? { onOpenSubagent: options.onOpenSubagent } : {}),
      ...(this.#dictation && options.onDictationAutoSend
        ? {
            dictationAutoSend: this.#spoken.autoSend,
            onDictationAutoSend: (on: boolean) => {
              this.#spoken.autoSend = on;
              options.onDictationAutoSend?.(on);
            },
          }
        : {}),
      // Only the button is guarded: the second tap of a double tap on Send now finds Stop there.
      onStop: () => {
        if (!this.#sendNow.guarding) this.#cancelTurn();
      },
      // **Only when there is something to toggle.** `Composer` reads an absent callback as "do not
      // build the control", which is why the gate is checked once, above, rather than in two files.
      ...(this.#readAloud
        ? {
            onReadAloud: (on: boolean) => void this.#voice?.request(on),
            onReadAloudShown: () => this.#checkVoiceSoon(),
            ...(options.conversation?.onTextOnly
              ? {
                  textOnly: options.conversation.textOnly === true,
                  onTextOnly: (on: boolean) => {
                    this.setTextOnly(on);
                    options.conversation?.onTextOnly?.(on);
                  },
                }
              : {}),
          }
        : {}),
      ...(speechUnavailable ? { readAloudUnavailable: speechUnavailable } : {}),
      // Two independent gates, not one: a host can offer push to talk without hands-free, or
      // hands-free without push to talk, and the voice button offers only what has a callback.
      ...(this.#dictation
        ? {
            onDictationPress: () => this.#dictationDown(),
            onDictationRelease: () => void this.#dictation?.release(),
            // The press was a tap (it selected the other mode) or was taken away: throw away what
            // `#dictationDown()` already started.
            onDictationCancel: () => this.#dictation?.cancel(),
            onDictationInterrupted: () => this.#dictation?.interrupt(),
            onDictationDownloading: () => this.#dictation?.downloading === true,
          }
        : {}),
      ...(this.#handsFree
        ? {
            onHandsFreeToggle: () => this.toggleListening(),
            onSendHeard: () => this.#sendHeard(),
            onConversationTap: () => this.#handsFree?.keepAlive(),
          }
        : {}),
    });
    this.#reset = new ChatReset({
      parent: this,
      backend: () => this.#agent,
      items: () => this.#transcript.items,
      sessionId: () => this.openSessionId,
      surroundings: () => ({
        working: this.#agent.turnRunning || this.#agent.tasksRunning,
        queued: this.#queue.personWaiting,
        children: options.runningChildren?.(this.openSessionId ?? '') ?? [],
      }),
      startOver:
        options.startOverWith &&
        ((text) => {
          const id = this.openSessionId;
          if (id !== null) options.startOverWith?.(id, text);
        }),
      restore: (text, pictures) => {
        if (text !== '') this.#insert(text);
        if (pictures > 0) this.#attachAgain(pictures);
      },
      hint: (text) => this.#briefHint(text),
    });
    new RowMenu(this.#transcript, {
      anchor: this,
      scrollArea: options.scrollArea,
      offersReset: () => this.#unavailable === undefined && this.openSessionId !== null,
      resetRow: (index) => this.#reset.row(index),
      reset: (index) => void this.#reset.reset(index),
    });
    this.#composer.setCommands(this.#agent.commands);
    if (this.#handsFree) void this.#askHearing();
    if (this.#dictation) {
      this.add_controller(this.#dictationKeys());
      void this.#dictation.refresh();
    }
    // Once for whichever of the two is offered: each renders its own half independently now.
    if (this.#dictation || this.#handsFree) this.#renderDictation();
    // Esc silences it. On `this` rather than on the composer, so it works wherever the focus is in
    // the conversation — see `#escapeToStop`.
    this.add_controller(this.#escapeToStop());
    // Off, the check waits for the row: it loads the speech engine, about 0.35 s in a run's first chat.
    if (options.readAloud === true) void this.#restoreReadAloud(true);
    // The two TypeScript-built widgets into the template's hosts, and the host's two pages into its
    // slots. Each `Adw.Bin` is a placeholder with exactly one child, so this is a substitution
    // rather than a nesting — the tree that renders is the tree `chat.blp` draws.
    // A confirmation card opening or closing moves no turn state, so a host's list hears it here.
    this.#agent.confirmations.subscribe(() => this.#hostActivity?.());
    this._transcriptHost.child = this.#transcript.widget;
    this._composerHost.child = this.#composer.widget;
    this.#talk = options.talkView && this.#handsFree ? this.#buildTalk(options.talkView) : null;
    if (this.#talk) {
      const row = new Gtk.Box({ spacing: 6 });
      this.#talk.switchButton.marginEnd = 6;
      row.append(this.#usage.widget);
      row.append(this.#talk.switchButton);
      this._usageHost.child = row;
    } else this._usageHost.child = this.#usage.widget;
    this._stack.connect('notify::visible-child-name', () => this.#renderFreeModelNotice());
    this._freeModelDismiss.connect('clicked', () => {
      this.#freeModelDismissed = this.#agent.snapshot.freeModel;
      this.#renderFreeModelNotice();
    });
    this.#renderFreeModelNotice();
    for (const button of [this._freeModelConnect, this._limitConnect])
      button.connect('clicked', () => void this.#connectChatAgent());
    this._limitChooseModel.connect('clicked', () => void this.#chooseModel());
    this._limitAccount.connect('clicked', () => {
      const offer = accountToGoOnWith(this.#accounts());
      if (offer) void this.#accountChosen(offer.account, true);
    });
    this._steerStop.connect('clicked', () => this.#stopAndSend());
    this._writeToParent.connect('clicked', () => this.#onWriteToParent?.(this.openSessionId!));
    this._setupStart.connect('clicked', () => this.#agent.startNow());
    this._adapterRestart.connect('clicked', () => {
      // Between turns only: `restartAgent` leaves a running turn alone and answers false.
      this.#agent
        .restartAgent({ reattach: true })
        .then(() => this.#renderAdapterNotice())
        .catch((error: unknown) =>
          this.#onNotice(
            `could not restart the agent: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    });
    this._talkModelBack.connect('clicked', () => void this.#talkModel?.back());
    this._talkModelDismiss.connect('clicked', () => this.#talkModel?.dismiss());
    this._folderCreate.connect('clicked', () => this.#createFolder());
    this._folderChoose.connect('clicked', () => this.#chooseOtherFolder());
    this._folderWithout.connect('clicked', () => void this.restoreFolder(null, 'without'));
    this._limitDismiss.connect('clicked', () => {
      const at = this.#limitNow?.at;
      if (at) this.#limitDismissed.add(at);
      this.#renderLimitNotice();
    });
    if (options.closedPage) this._closedHost.child = options.closedPage;
    if (options.noAgentPage) this._noAgentHost.child = options.noAgentPage;
    if (this.#providerOnboarding && !this.#unavailable) {
      this.#probing = true;
      this._checkingHost.child = waitingPage(_('Starting the assistant…'));
      this.#probe = probeConnections(options.agent, { signal: this.#probeAbort.signal }).then((facts) => {
        this.#probing = false;
        if (this.#probeAbort.signal.aborted) return;
        this.#connection = facts;
        this.#refreshOnboarding();
      });
    }
  }

  // ─── the talk view (ADR 0061, point 8.2) ────────────────────────────────────────────────────

  /** The face that is shown; `null` when the host asked for no talk view, or it cannot be offered. */
  get face(): ChatFace | null {
    return this.#talk?.shown ?? null;
  }

  /** Show the talk view or the text. A conversation that is on goes on. */
  showFace(face: ChatFace): void {
    this.#talk?.show(face, false);
  }

  /** Whether anybody can see this chat; `false` while the screen is locked, say. The talk view then draws nothing. */
  setSeen(seen: boolean): void {
    this.#talk?.setSeen(seen);
  }

  /** The talk view, for the headless probe. */
  get talkParts(): TalkFace['view']['parts'] | null {
    return this.#talk?.view.parts ?? null;
  }

  /** A hold is shown as a recording, or its words are being worked out. */
  #dictating(): boolean {
    const state = this.#dictation?.state;
    return state?.kind === 'transcribing' || (state?.kind === 'recording' && state.held);
  }

  /** Who hears was chosen anew: what a press and a tap would do is asked again. */
  hearingChanged(): void {
    void this.#dictation?.refresh();
    if (this.#hearingKnown) void this.#askHearing();
  }

  /** Whether this computer can hear, asked again: a microphone may have been plugged in since. */
  async #askHearing(): Promise<void> {
    await this.#handsFree?.refresh();
    this.#hearingKnown = true;
    this.#talk?.render();
  }

  #buildTalk(options: TalkViewOptions): TalkFace {
    const hearing = this.#handsFree!;
    const state = () => this.#agent.snapshot.state;
    return new TalkFace(options, {
      toolbar: this.child as Adw.ToolbarView,
      pages: this._stack,
      bars: this._composerHost.get_parent() as Gtk.Box,
      textBars: [this._composerHost, this._usageHost],
      facts: () => ({
        conversation: hearing.state,
        // Until the engine has answered nothing is missing: a warning that goes away again is worse than a wait.
        availability: this.#hearingKnown ? hearing.availability : { kind: 'ready', local: true },
        dictation: this.#dictation?.state ?? null,
        busy: turnRunning(state()),
        questions: this.#waits.size + this.#agent.confirmations.pending().length + this.#elsewhere.size,
        closed: this.#unavailable ?? null,
        textOnly: this.textOnly,
        service: this.#dictating() ? (this.#dictation?.service ?? null) : hearing.service,
        // A press must record, never begin a second download beside the conversation's own.
        canHold: this.#dictation?.availability.kind === 'ready',
        quiet: hearing.active || this.recording,
      }),
      words: () => ({
        items: this.#transcript.items,
        pending: hearing.state.kind === 'listening' ? hearing.state.partial : '',
        busy: turnRunning(state()),
      }),
      line: () => this.#talkLine(hearing),
      questions: () => this.#talkQuestions(),
      current: () => this.#askedFor ?? this.#questions?.current ?? null,
      onText: (shown) => this.#transcript?.setShown(shown && !this.#background),
      onLeft: (text) => this.#composer.insertAtCursor(text),
      onTap: (action) => this.#tapTalk(action),
      onWrite: (text) => this.#write(text),
      onStop: () => this.#cancelTurn(),
      onSendAgain: () => this.#sendAgain(),
      hold: this.#dictation
        ? {
            press: () => this.#dictationDown(),
            release: () => void this.#dictation?.release(),
            cancel: () => this.#dictation?.cancel(),
            interrupted: () => this.#dictation?.interrupt(),
          }
        : null,
    });
  }

  #tapTalk(action: TalkAction): void {
    switch (action) {
      case 'send':
        this.#sendHeard();
        return;
      case 'write':
        if (this.#unavailable !== undefined) this.#talk?.show('text', true);
        else this.#talk?.view.setTyping(true);
        void this.#askHearing();
        return;
      case 'none':
        return;
      default:
        this.toggleListening();
    }
  }

  /** From the talk view's entry. The composer's own draft is not touched: it is another one. */
  #write(text: string): void {
    if (this.#unavailable) return;
    const heard = this.#handsFree?.takePending() ?? '';
    this.#queue.submit(heard === '' ? text : `${text} ${heard}`, this.#agent.snapshot.state);
  }

  /** The line under the words: what passes by, what waits, or why there is no conversation. */
  #talkLine(hearing: HandsFree): TalkLine {
    const running = turnRunning(this.#agent.snapshot.state);
    const why =
      hearing.state.kind === 'error' || hearing.state.kind === 'ended'
        ? (handsFreeView(hearing.state)?.status ?? '')
        : this.#hearingKnown && hearing.availability.kind === 'unavailable'
          ? hearing.availability.reason
          : '';
    return {
      text: this.#hint || talkQueueLine(this.#queue.items.length) || why,
      button: running ? 'stop' : null,
    };
  }

  #talkQuestions(): TalkAsking[] {
    const asking = (one: WaitingQuestion, title: string | null, from?: SpokenSession | null): TalkAsking => ({
      id: one.id,
      title,
      sentence: one.question
        ? speakQuestion(one.question.view, one.cwd, from).text
        : one.card
          ? // The card says it all.
            null
          : _('A question waits on the screen.'),
      card: one.card ?? (() => new Adw.Bin()),
    });
    return [
      ...this.waitingQuestions.map((one) => asking(one, null)),
      ...[...this.#elsewhere.values()].map((one) => asking(one, one.title ?? _('Another session'), one.from)),
    ];
  }

  // ─── what a host opens, closes and asks about ───────────────────────────────────────────────

  /**
   * Show a session.
   *
   * **The record is the host's, read as the host wants it read.** lotsman's window re-reads its store
   * first, because its own list was loaded at startup and a session that streamed since is longer on
   * disk; a host with a live store hands over what it already has. Either way this takes the record
   * as given and never looks a session up — the widget has no opinion about where sessions live.
   *
   * **`record.turns` is handed over unchanged.** `TranscriptView.setEntries` takes exactly what the
   * store holds and projects it through `@lotsman/core`; a surface that filtered first would be
   * re-deriving history the agent's own `session/load` is the authority on (`AGENTS.md` § Privacy:
   * the transcript is a record of what happened, not a re-derivation of it).
   *
   * **Opening a session spawns nothing.** This calls `AgentSession.bind`, which records the session
   * and emits a snapshot; the process starts on the first prompt. That is what lets this stay a pure
   * view operation — no await, no failure path, no process to leak when a person clicks through a list.
   */
  open(record: SessionRecord): void {
    this.#talkModel?.reset();
    // A login dialog is about the agent as it was; leaving for another session closes it.
    this.#login.close();
    this.#reset.close();
    // And the voice stops with it: an answer read on over the conversation that replaced it is the
    // same lie the stale failure dialog below is closed for, with no way to see where it came from.
    this.#readAloud?.stop();
    this.#openRecord = record;
    this.#folderProblem = null;
    this.#folderTap = null;
    this.#waitingCwd = null;
    this.#freeModelDismissed = null;
    // **A session switch takes the failure dialog down, and keeps `#shownFailure`.** The dialog is
    // about the widget, not about the session — but a person who opened another conversation while a
    // modal sentence about the last one was up is now looking at a *different* conversation, and a
    // modal that no longer describes what is on screen points at nothing. `bind` then emits, and
    // `failureToShow` answers `null` for the failure already shown, so closing it here does not buy
    // it back on the next state move.
    this.#failures.close();
    // The recorded agent travels with the session, so the first prompt reattaches it on the copy
    // that holds its history (`resolveRecorded`) rather than on the widget's single agent.
    this.#agent.bind(boundSession(record));
    // Its chat may have held another session before.
    this.#isSubagent = isAgentChild(record);
    this.#onSnapshot(this.#agent.snapshot);
    this.#config.setReadOnly(this.#isSubagent);
    this.#config.refresh();
    // `bind` stopped a turn that belongs to another chat; its question, if any, is already settled.
    this.#permissions.close();
    this.#asks.close('the chat moved to another session');
    this.#transcript.setAgentName(this.#nameOf(agentRefOf(record)));
    this.#lastPrompt = [...record.turns].reverse().find(startsTurn) ?? null;
    this.#turnFailed = endsUnanswered(record.turns);
    // A picture belongs to the session it was sent in.
    this.#lastSent = null;
    this.#lastEarlier = [];
    this.#recordedNotice = noticeOnRecord(record.turns, Date.now());
    this.#renderLimitNotice();
    this.#transcript.setEntries(record.turns);
    this.#silence.seed(record.turns);
    // Named, not indexed: `'empty'`/`'open'` read at the assignment and a `Gtk.Stack` is a map, so
    // an index would be a second naming scheme for the same states. `'empty'` is its own state and
    // not the host's idle page reused — see `chat.blp`.
    this._stack.visibleChildName = record.turns.length === 0 ? 'empty' : 'open';
    this.#talk?.render();
  }

  /**
   * The empty composer: no session is open and the first prompt makes one. **Starts nothing** — the
   * agent and `session/new` wait for the prompt, so a chat nobody types in owns no process.
   *
   * The draft is left alone: a person who was writing something and reached for New chat has not
   * asked to lose it. Does nothing when no directory could be found at all — `hasNewChat` is what a
   * host asks before offering the control.
   */
  newChat(): void {
    const chat = this.#newChat;
    if (!chat) return;
    this.#talkModel?.reset();
    this.#failures.close();
    this.#readAloud?.stop();
    this.#openRecord = null;
    this.#config.refresh();
    this.#freeModelDismissed = null;
    // The agent stops a running turn itself (`startConversation`), settling any open question
    // `cancelled`; the dialog widget goes down after it, like Stop's.
    // Every new chat starts on the default again: a choice is for one chat, not for the window.
    const last = this.#lastCwd !== null && !folderGone(this.#lastCwd) ? this.#lastCwd : null;
    const cwd = typeof chat.cwd === 'function' ? chat.cwd() : (last ?? chat.cwd);
    this.#cwdChosen = false;
    this.#filledIn = false;
    this.#waitingCwd = cwd;
    this.#agent.startConversation(cwd);
    this.#lookForOwnFolder();
    this.#card.setProposal(null);
    // The card starts on what New chat remembered: the agent used last (while it is still offered)
    // and that agent's model and effort, which the agent's answer still has to confirm.
    const memory = this.#newSessionMemory();
    const agents = (this.#newChatAgents = this.#agentsNow());
    this.#newChatAgentIndex = defaultAgentIndex(agents, memory);
    const chosen = agents[this.#newChatAgentIndex];
    if (chosen) {
      this.#agent.chooseNewChatAgent(chosenAgent(chosen));
      // The caption names who answers this chat, not the window's own agent.
      this.#transcript.setAgentName(this.#nameOf(chosen));
    }
    this.#agent.chooseNewChatOptions(rememberedFor(memory, chosen?.id ?? this.#loginAgent.id));
    this.#card.setAgents(
      agents.length > 0 ? agents.map((entry) => entry.label) : [agentLabel(this.#loginAgent.id)],
      this.#newChatAgentIndex,
    );
    this.#card.setAdapters(this.#adapterOffers);
    this.#card.setNotOffered(this.#notOffered);
    this.#renderCard();
    this.refreshNewChatDevices();
    this.#permissions.close();
    this.#asks.close('the chat started a new session');
    this.#lastPrompt = null;
    this.#lastSent = null;
    this.#turnFailed = false;
    this.#recordedNotice = null;
    this.#renderLimitNotice();
    this.#transcript.setEntries([]);
    this.#silence.reset();
    this._stack.visibleChildName = this.#unavailable ? 'no-agent' : this.#newPage();
    this.#talk?.render();
  }

  /**
   * A new chat filled from a main session's spec (ADR 0021): agent, model, effort, folder and mode
   * on the card, the first message in the entry. With `send` false **nothing runs**: the card says
   * the main session proposed it and the person starts it by sending, or changes anything first.
   * With `send` true the first message goes at once; the host only does that when no question was
   * needed. The mode is this chat's only (`chooseNewChatMode`), never the next new chat's default.
   *
   * `asksFor` names the MCP servers the proposing session does not have itself (ADR 0052): the card says so.
   *
   * `false` when no new chat can be made here, or the spec names an agent this chat does not offer;
   * then nothing changed beyond what `newChat` itself does.
   */
  proposeNewChat(
    spec: NewSessionSpec,
    prompt: string,
    send: boolean,
    asksFor: readonly string[] = [],
  ): boolean {
    if (!this.#newChat || this.#unavailable) return false;
    const index = findNewChatAgent(this.#newChatAgents, spec.agent);
    // An account that is not offered is no reason to start on another one.
    if (index < 0 && (spec.agent.id !== this.#loginAgent.id || spec.agent.account !== undefined))
      return false;
    this.newChat();
    if (this.#waitingCwd === null) return false;
    this.#filledIn = true;
    if (index >= 0) {
      const chosen = this.#newChatAgents[index]!;
      this.#newChatAgentIndex = index;
      this.#agent.chooseNewChatAgent(chosenAgent(chosen));
      // The caption names who answers this chat, not the window's own agent.
      this.#transcript.setAgentName(this.#nameOf(chosen));
      this.#card.setAgents(
        this.#newChatAgents.map((entry) => entry.label),
        index,
      );
    }
    this.#agent.chooseNewChatOptions({
      ...(spec.model !== undefined ? { model: spec.model } : {}),
      ...(spec.effort !== undefined ? { effort: spec.effort } : {}),
    });
    this.#waitingCwd = spec.cwd;
    this.#agent.chooseNewChatFolder(spec.cwd);
    this.#lookForOwnFolder(spec.worktree);
    this.#agent.chooseNewChatMode(spec.mode);
    // Exactly the spec's servers; the person can still switch any of them before sending.
    if (spec.mcp !== undefined) this.#agent.chooseNewChatServers(spec.mcp);
    this.#renderCard();
    if (send) {
      this.prompt(prompt);
      return true;
    }
    // What is proposed is on the card of the new chat, and starts from the entry under it.
    this.#talk?.show('text', false);
    this.#card.setProposal(proposalCaption(asksFor));
    this.#clearEntry();
    this.restoreDraft(prompt);
    return true;
  }

  /**
   * `proposeNewChat` for a start that wants a worktree of its own (ADR 0060). `false` also when the host behind this
   * chat makes none, or does not know what it is told about it: then nothing was sent, and nothing may run in the
   * folder itself.
   */
  async proposeInWorktree(
    spec: NewSessionSpec,
    prompt: string,
    send: boolean,
    asksFor: readonly string[] = [],
  ): Promise<boolean> {
    if (!spec.worktree || !this.proposeNewChat(spec, send ? '' : prompt, false, asksFor)) return false;
    try {
      // `ChatBackend` types the in-process call; a remote one hands back the host's answer.
      const kept = await (this.#agent.chooseNewChatOwnFolder(spec.worktree) as
        | OwnFolderWish
        | null
        | Promise<OwnFolderWish | null>);
      if (kept?.common !== spec.worktree.common || kept?.from !== spec.worktree.from) return false;
    } catch {
      return false;
    }
    if (send) {
      this.#card.setProposal(null);
      this.prompt(prompt);
    }
    return true;
  }

  /**
   * Start `spec` as a supervised chat (ADR 0053) with `prompt` as its first message. `false` when it could not be
   * filled in, or the host behind it knows no supervised chat; then nothing was sent.
   */
  async startSupervised(spec: NewSessionSpec, prompt: string): Promise<boolean> {
    if (!this.proposeNewChat(spec, '', false)) return false;
    this.#card.setProposal(null);
    try {
      await (this.#agent.superviseNewChat() as void | Promise<void>);
    } catch (error) {
      this.#onNotice(error instanceof Error ? error.message : String(error));
      return false;
    }
    this.prompt(prompt);
    return true;
  }

  /**
   * A new chat that takes a session's place (the host's "Start Over"): the card filled from `spec` like
   * a proposal, without the proposal's line, because the person or the session itself asked for it.
   * `false` when `proposeNewChat` would be.
   */
  startOver(spec: NewSessionSpec): boolean {
    const face = this.#talk?.wanted;
    if (!this.proposeNewChat(spec, '', false)) return false;
    this.#card.setProposal(null);
    if (face) this.#talk?.show(face, false);
    return true;
  }

  /** What a host reads to start a session over with the settings this one has. */
  get permissionMode(): PermissionMode {
    return this.#agent.permissionMode;
  }

  /** The permission mode of the open session only, never the next chat's default (`AgentSession.setSessionMode`).
   *  Resolves once it is set: a session in a host answers over its link, and one that refuses rejects. */
  async setSessionMode(mode: PermissionMode): Promise<void> {
    // `ChatBackend` types the in-process call; a remote one hands back the host's answer.
    await (this.#agent.setSessionMode(mode) as void | Promise<void>);
  }

  /** The MCP servers the waiting new chat starts with; does nothing once it has a session. */
  chooseNewChatServers(names: readonly string[]): void {
    this.#agent.chooseNewChatServers(names);
  }

  /** The MCP servers switched on in this conversation. */
  get mcpServersOn(): string[] {
    const { toggles, alsoOn = [] } = this.#agent.mcpToggles;
    return [...toggles.filter((toggle) => toggle.on).map((toggle) => toggle.name), ...alsoOn];
  }

  /** A changed server list waits until the work in the background has ended. */
  get mcpChangeWaits(): boolean {
    return this.#agent.mcpToggles.waiting === true;
  }

  /**
   * Switch an MCP server for this conversation, from its next message, as the person's own switch does.
   * `false` when the agent cannot change them while it holds the session.
   */
  switchMcpServer(name: string, on: boolean): boolean {
    if (!this.#agent.mcpToggles.selectable) return false;
    this.#agent.setMcpServer(name, on);
    return true;
  }

  /** Hands-free is on: the microphone belongs to this chat. */
  get listening(): boolean {
    return this.#handsFree?.active === true;
  }

  /** An answer is being spoken, by read-aloud or in hands-free. */
  get speaking(): boolean {
    return this.#readAloud?.speaking === true || this.#handsFree?.state.kind === 'speaking';
  }

  /** Who answers, as the caption over an answer says it: the agent, and which of its accounts. */
  #nameOf(agent: AgentRef): string {
    const { id, account } = agent;
    if (account === undefined) return id;
    const label = this.#newChatAgents.find((entry) => entry.id === id && entry.account === account)?.label;
    return label ?? `${id} · ${account}`;
  }

  /** The person picked another agent on the card: its own remembered model and effort come with it. */
  #chooseNewChatAgent(index: number): void {
    const chosen = this.#newChatAgents[index];
    if (!chosen || this.#waitingCwd === null) return;
    this.#filledIn = false;
    this.#newChatAgentIndex = index;
    this.#agent.chooseNewChatAgent(chosenAgent(chosen));
    // The caption names who answers this chat, not the window's own agent.
    this.#transcript.setAgentName(this.#nameOf(chosen));
    this.#agent.chooseNewChatOptions(rememberedFor(this.#newSessionMemory(), chosen.id));
    this.#renderCard();
  }

  /**
   * An account came, went or got another name (ADR 0056). A waiting new chat keeps its choice while that is
   * offered; else it is back on the default, never quietly on another account of the same agent.
   */
  refreshNewChatAgents(): void {
    const before = this.#newChatAgents[this.#newChatAgentIndex];
    const agents = (this.#newChatAgents = this.#agentsNow());
    if (this.#waitingCwd !== null && agents.length > 0) {
      const kept = before ? findNewChatAgent(agents, before) : -1;
      this.#newChatAgentIndex = Math.max(0, kept);
      this.#card.setAgents(
        agents.map((entry) => entry.label),
        this.#newChatAgentIndex,
      );
      if (kept < 0) this.#chooseNewChatAgent(0);
      else this.#renderCard();
    }
    this.#config.refresh();
    this.#renderLimitNotice();
  }

  /**
   * A login on `account` of `agentId` went through outside this chat. An agent that does nothing starts again, so
   * that it reads it; one that works is left alone.
   */
  accountSignedIn(agentId: string, account: string | null): void {
    const own = this.#openRecord ? agentRefOf(this.#openRecord) : null;
    if (own?.id !== agentId || (own.account ?? null) !== account) return;
    if (this.#agent.agentRunning && !this.turnRunning && !this.#agent.tasksRunning)
      void this.#agent.restartAgent({ loginOf: agentKey(agentId, account ?? undefined) });
  }

  /** The cache of what agents offer changed outside this chat: redraw the row and the card. */
  refreshOffered(): void {
    this.#config.setView(this.#agent.configRow);
    this.#composer.setInput(composerInput(this.#agent.snapshot, this.#unavailable));
    this.#renderFreeModelNotice();
  }

  /**
   * The host looked at this computer again: what the card says besides the agents it offers. Those come from
   * `newChatAgents`, asked anew here as long as nothing was written yet.
   */
  setAgents(offers: Pick<LotsmanChatOptions, 'adapterOffers' | 'notOffered'>): void {
    this.#adapterOffers = offers.adapterOffers ?? [];
    this.#notOffered = offers.notOffered ?? [];
    this.#card.setAdapters(this.#adapterOffers);
    this.#card.setNotOffered(this.#notOffered);
    this.refreshNewChatAgents();
  }

  /** Redraw the card's *Device* row from `newChatDevices`, *this device* selected. */
  refreshNewChatDevices(): void {
    this.#card.setDevices(this.#devices.newChatDevices?.() ?? [], 0);
  }

  /**
   * The agents and adapters with a newer version (ADR 0054), offered on the new-chat card with Update…. Set
   * by the host whenever its check answers, which is after the window is drawn: it may go to the network.
   */
  setUpdates(updates: readonly ProgramState[]): void {
    this.#card.setUpdates(updates);
  }

  /** Redraw the card from the composer's sheet as it stands. Only while a new chat is waiting. */
  #renderCard(): void {
    // Called from the config row's own constructor, before the card exists.
    if (this.#card === undefined || this.#waitingCwd === null || !this.#newChat) return;
    const chosen = this.#newChatAgents[this.#newChatAgentIndex];
    this.#card.update(
      newChatCard({
        settings: this.#config.settings(),
        agentLabel: chosen?.label ?? agentLabel(this.#loginAgent.id),
        folder: this.#hostOnly ? null : displayCwd(this.#waitingCwd, this.#newChat.home),
        shortLived: shortLivedFolder(this.#waitingCwd),
      }),
    );
    this.#renderStartFolder();
  }

  /** Not on a card an agent filled: its folder is for that one session. */
  #renderStartFolder(): void {
    const keeper = this.#filledIn ? undefined : this.#startFolder;
    if (!keeper || this.#waitingCwd === null || !this.#newChat) return this.#card.setStartFolder(null);
    const fixed = keeper.get();
    this.#card.setStartFolder({
      on: fixed === this.#waitingCwd,
      detail:
        fixed === null
          ? _('New chats start in the folder used last.')
          : fmt(_('New chats start in {folder}.'), { folder: displayCwd(fixed, this.#newChat.home) }),
    });
  }

  #keepStartFolder(on: boolean): void {
    try {
      this.#startFolder?.keep(on ? this.#waitingCwd : null);
    } catch (error) {
      this.#onNotice(
        `could not keep the starting folder: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.#renderStartFolder();
  }

  /**
   * Whether the waiting chat's folder can have a worktree of its own. Off at first, and on only for the person's
   * own new chat in a repository where the last one had it: a start somebody proposed says what it wants, `asked`.
   */
  #lookForOwnFolder(asked?: OwnFolderWish): void {
    const host = this.#ownFolderHost;
    this.#ownFolder = null;
    this.#renderOwnFolder();
    const cwd = this.#waitingCwd;
    if (!host || cwd === null) return;
    const waiting = (this.#ownFolderLook = {});
    void host.look(cwd, asked?.from).then(
      (offer) => {
        // Another chat, another folder, or it began meanwhile.
        if (offer === null || this.#ownFolderLook !== waiting || this.#waitingCwd !== cwd) return;
        if (this.#agent.turnRunning) return;
        this.#wantOwnFolder(
          asked
            ? { offer, on: true, branch: asked.branch ?? '', setup: host.setup(offer), asked }
            : { offer, on: !this.#filledIn && host.remembered(offer), branch: '', setup: host.setup(offer) },
        );
      },
      () => undefined,
    );
  }

  #wantOwnFolder(own: OwnFolderChoice): void {
    const before = this.#ownFolder;
    this.#ownFolder = own;
    // An older session host does not know the wish. It says so by its snapshot, and then the switch is not there.
    if (this.#makesOwnFolder && (own.on || before?.on))
      this.#agent.chooseNewChatOwnFolder(own.on ? { ...own.asked, branch: own.branch.trim() || null } : null);
    this.#renderOwnFolder();
  }

  #renderOwnFolder(): void {
    const own = this.#makesOwnFolder ? this.#ownFolder : null;
    this.#card.setOwnFolder(
      own && {
        on: own.on,
        branch: own.branch,
        setup: this.#agent.snapshot.setsUpFolder ? own.setup : null,
        detail: [
          own.asked && ownFolderElsewhere(own.offer),
          ownFolderLine(own.offer, new Date()),
          this.#ownFolderHost?.goesWithArchive?.() && ownFolderGoesLine(),
        ]
          .filter(Boolean)
          .join(' '),
        wrongName: own.branch.trim() !== '' && !isBranchName(own.branch.trim()),
      },
    );
  }

  /** Ask for a folder through `Gtk.FileDialog` (a portal inside a Flatpak) and move the waiting chat there. */
  #chooseFolder(): void {
    if (!this.#newChat || this.#waitingCwd === null) return;
    this.#askFolder((path) => {
      if (this.#waitingCwd === null) return;
      this.#waitingCwd = path;
      this.#cwdChosen = true;
      this.#agent.chooseNewChatFolder(path);
      this.#lookForOwnFolder();
      this.#renderCard();
    });
  }

  /** `chosen` is not called when the person closes the dialog. */
  #askFolder(chosen: (path: string) => void): void {
    const dialog = new Gtk.FileDialog({ title: _('Choose the working folder') });
    const root = this.get_root();
    dialog.select_folder(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
      let path: string | null = null;
      try {
        path = dialog.select_folder_finish(result)?.get_path() ?? null;
      } catch {
        return;
      }
      if (path) chosen(path);
    });
  }

  // ─── a folder that is gone (ADR 0045) ───────────────────────────────────────────────────────────

  /** The open session's folder is gone, and this chat may do something about it. */
  get #missingFolder(): MissingFolder | null {
    return this.#unavailable || this.#isSubagent ? null : (this.#agent.snapshot.missingFolder ?? null);
  }

  /** What the first button of the card does. */
  #createFolder(): void {
    void (this.#missingFolder?.lost ? this.restoreFolder(null, 'again') : this.restoreFolder());
  }

  #renderMissingFolder(): void {
    const missing = this.#missingFolder;
    this._folderNotice.visible = missing !== null;
    if (missing === null) return;
    this._folderBody.label = missingFolderBody(missing);
    this._folderProblem.label = this.#folderProblem ?? '';
    this._folderProblem.visible = this.#folderProblem !== null;
    const { saved, lost, elsewhere } = missing;
    const isComing = (saved ?? lost)?.coming === true;
    const stuck = isComing ? undefined : (saved ?? lost)?.stuck;
    this._folderHeading.label = missingFolderTitle(missing);
    this._folderCreate.label = folderBackLabel(missing);
    this._folderChoose.visible = saved ? stuck === 'repository' : elsewhere;
    this._folderChoose.label = saved ? _('Choose the Repository…') : _('Choose Another Folder…');
    this._folderWithout.visible = stuck !== undefined;
    // By the state on screen: a turn that failed is still counted as running while its last snapshot is drawn.
    const isBusy = turnRunning(this.#agent.snapshot.state);
    const free = !this.#restoringFolder && !isBusy && !isComing;
    for (const button of [this._folderCreate, this._folderChoose, this._folderWithout])
      button.sensitive = free;
  }

  #chooseOtherFolder(): void {
    const session = this.openSessionId;
    this.#askFolder((path) => {
      const missing = this.openSessionId === session ? this.#missingFolder : null;
      if (missing?.saved) void this.restoreFolder(path, 'repository');
      else if (missing?.elsewhere) void this.restoreFolder(path);
    });
  }

  /**
   * "Create the Folder and Go On", or the same in the folder `to`. **Only for a tap of the person's**, here or on
   * a card of the host's. What they wrote and never got an answer to goes out right after it.
   */
  async restoreFolder(to: string | null = null, how?: 'repository' | 'without' | 'again'): Promise<void> {
    if (this.#missingFolder === null || this.#restoringFolder || this.turnRunning) return;
    const session = this.openSessionId;
    this.#restoringFolder = true;
    this.#folderProblem = null;
    this.#renderMissingFolder();
    try {
      await (how === undefined ? this.#agent.restoreFolder(to) : this.#agent.restoreFolder(to, how));
    } catch (error) {
      if (this.openSessionId === session)
        this.#folderProblem = error instanceof Error ? error.message : String(error);
      return;
    } finally {
      this.#restoringFolder = false;
      this.#renderMissingFolder();
    }
    if (session !== null && this.openSessionId === session && !this.turnRunning) this.#goOnInFolder(session);
  }

  /**
   * The person tapped the button on a card of the host's, which has just opened this chat. One that runs in
   * another process knows only a moment later whether its folder is there; the tap waits for that, and counts
   * for this session and this once.
   */
  goOnWithFolder(): void {
    this.#folderTap = this.openSessionId;
    this.#takeFolderTap();
  }

  #takeFolderTap(): void {
    const session = this.#folderTap;
    if (session === null || this.#agent.snapshot?.sessionId !== session) return;
    this.#folderTap = null;
    // Deferred: a prompt would move the state inside the snapshot callback this may be called from.
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      if (this.openSessionId !== session || this.#unavailable || this.turnRunning) return GLib.SOURCE_REMOVE;
      if (this.#missingFolder) this.#createFolder();
      else this.#goOnInFolder(session);
      return GLib.SOURCE_REMOVE;
    });
  }

  #goOnInFolder(session: string): void {
    const waiting = this.#withPictures(waitingToGoOn(this.#transcript.undelivered), 0);
    if (waiting.ats.length > 0) this.#promptEarlier(waiting);
    else if (this.#onFolderBack?.(session) !== true) {
      if (this.#turnFailed && this.#lastPrompt !== null) this.#sendAgain();
      else this.#briefHint(_('The chat can go on. Write a message.'));
    }
  }

  /** Whether a new chat has a directory to run in. A host with `false` disables its own control. */
  get hasNewChat(): boolean {
    return this.#newChat !== null;
  }

  /**
   * Show the host's nothing-found page.
   *
   * A call rather than something the constructor does on its own, because the host fills that page's
   * labels first — the widget decides *when* the state is shown and the host decides what it says.
   */
  showNoAgent(): void {
    this._stack.visibleChildName = 'no-agent';
  }

  // ─── the turn ───────────────────────────────────────────────────────────────────────────────

  /**
   * Send: record the prompt, clear the entry, start the turn.
   *
   * **The prompt is written down before the turn starts, and by this file rather than by the
   * controller.** The controller's `prompt()` appends it too — through the same `append` the stream
   * uses, so a crash cannot lose the message — and the widget draws it, because the widget that will
   * show it is the one that has to decide it is shown. The draft is cleared here: sending is a
   * person clearing their own message, and no state change clears it.
   */
  #onSend(text: string, images: readonly PromptImage[] = []): void {
    if ((text.trim() === '' && images.length === 0) || this.#unavailable) return;
    // The person's own act: they see what they sent, also after scrolling up (`followEnd`).
    this.#transcript.followEnd();
    // What a conversation heard and has not sent goes with it, after the typed text: one message,
    // not a typed one and a spoken one a few seconds apart that the agent reads as two requests.
    const heard = this.#handsFree?.takePending() ?? '';
    const message = heard === '' ? text : text.trim() === '' ? heard : `${text.trimEnd()} ${heard}`;
    // What was heard counts as a dictation of its own: `message` is the entry's text and the heard words.
    // Asked before the entry is cleared: clearing forgets the draft's dictations.
    const dictated = this.#draftDictations.sent(message, heard);
    this.#clearEntry();
    this.#queue.submit(message, this.#agent.snapshot.state, images, dictated);
  }

  /** "Stopp" and "Warte" in a conversation (ADR 0061 point 3); `false`: there was nothing to stop. */
  #obeyVoice(command: VoiceCommand): boolean {
    if (command === 'wait') {
      this.#readAloud?.hold();
      this.#briefHint(_('Waiting. Go on when you are ready.'));
      return true;
    }
    if (!turnRunning(this.#agent.snapshot.state)) return false;
    this.#cancelTurn();
    this.#briefHint(_('Stopped.'));
    return true;
  }

  /** Not inside the voice loop's own step: saying something may close the microphone it is reading. */
  #speakUp(): void {
    if (!this.#questions && !this.#spokenNotices) return;
    void Promise.resolve().then(() => {
      this.#questions?.next();
      this.#spokenNotices?.next();
    });
  }

  /** Text of an answer came a moment ago, so more of the sentence may: look again when it would have. */
  #answerFlows(): boolean {
    if (this.#answerText === 0) return false;
    const left = ANSWER_PAUSE_MS - (GLib.get_monotonic_time() - this.#answerText) / 1000;
    if (left <= 0) return false;
    if (!this.#pauseDue) {
      this.#pauseDue = true;
      void sleep(Math.ceil(left)).then(() => {
        this.#pauseDue = false;
        this.#speakUp();
      });
    }
    return true;
  }

  /** Whether a waiting phrase may be said now. */
  #silenceNow(): 'say' | 'skip' | 'over' {
    if (!this.listening || !turnRunning(this.#agent.snapshot.state)) return 'over';
    const quiet = this.#handsFree?.hearing !== true && this.#readAloud?.audible !== true;
    // Not into a question, and not behind one: a "ja" counts only right after it.
    return quiet && !this.awaitingPerson && this.#questions?.open !== true ? 'say' : 'skip';
  }

  /** A conversation is on and answers in a voice. */
  get #speaksAnswers(): boolean {
    return this.#handsFree?.active === true && this.#readAloud?.muted !== true;
  }

  /** A name for something that waits and has none of its own. */
  #newWait(): string {
    return `told ${++this.#told}`;
  }

  /** A question no voice answers waits until `done`. */
  async #tellWhile<T>(
    sentence: string,
    done: Promise<T>,
    id = this.#newWait(),
    card?: () => Gtk.Widget,
  ): Promise<T> {
    this.#waits.set(id, card ? { card } : {});
    this.#talk?.render();
    this.#questions?.tell(id, sentence);
    try {
      return await done;
    } finally {
      this.#waits.delete(id);
      this.#questions?.drop(id);
      this.#talk?.render();
    }
  }

  /** What waits for the person here (`setQuestionsElsewhere` of the chat they are talking to). */
  get waitingQuestions(): readonly WaitingQuestion[] {
    const cwd = this.#openRecord?.cwd ?? null;
    const book = this.#agent.confirmations;
    const decide = (id: string, approve: boolean): void => void book.answer(id, approve);
    return [
      ...[...this.#waits].map(([id, waits]) => ({
        id,
        cwd,
        ...waits,
        answer: (optionId: string | null) => this.#permissions.settle(id, optionId),
      })),
      ...book.pending().map((confirmation) => ({
        id: `confirmation ${confirmation.id}`,
        cwd,
        answer: () => {},
        card: () => buildConfirmationCard(confirmation, new Date(), decide, true),
      })),
    ];
  }

  /**
   * The questions that wait in other chats and belong to this conversation, all of them as they are now: said
   * here with `conversation.questions`, where a "ja" that counts goes there, and shown on the talk view. The host
   * decides which belong here, and makes the ids unique.
   */
  setQuestionsElsewhere(questions: readonly QuestionElsewhere[]): void {
    const spoken = this.#questions;
    if (!spoken && !this.#talk) return;
    for (const id of [...this.#elsewhere.keys()]) {
      if (questions.some((one) => one.id === id)) continue;
      this.#elsewhere.delete(id);
      spoken?.drop(id);
    }
    for (const one of questions) {
      const known = this.#elsewhere.has(one.id);
      this.#elsewhere.set(one.id, one);
      if (known) continue;
      if (one.said) spoken?.askHost(one.id, one.said);
      else if (one.question) spoken?.askFor(one.id, one.question, one.cwd, one.from);
      else spoken?.tell(one.id, sessionWaits(one.from));
    }
    this.#talk?.render();
  }

  /** A question waits for a word of the person in this conversation: nothing else should be said now. */
  get questionSaid(): boolean {
    return this.listening && this.#questions?.open === true;
  }

  /** The host has something to tell (`conversation.notices`): now, or in the next pause. */
  speakNotices(): void {
    this.#speakUp();
  }

  /**
   * Say one sentence although no conversation is on: what was promised in one (ADR 0061, point 2.2). Only with a
   * voice that is here already, and not while anything else is heard or said. `false`: it was not said.
   */
  async sayOnce(text: string): Promise<boolean> {
    if (!this.#readAloud || !this.#voice || this.listening || this.speaking || this.recording) return false;
    if ((await this.#voice.refresh()).kind !== 'ready') return false;
    if (this.listening || this.recording) return false;
    return this.#readAloud.once(text, sleep);
  }

  /** Push to talk records now. */
  get recording(): boolean {
    return this.#dictation?.state.kind === 'recording';
  }

  /** *Text only*, from the host's side; the options sheet shows it when it opens. */
  setTextOnly(on: boolean): void {
    if (!this.#readAloud || this.#readAloud.muted === on) return;
    this.#readAloud.setMuted(on);
    this.#composer.setTextOnly(on);
    if (on) {
      this.#questions?.rest();
      this.#spokenNotices?.rest();
    } else this.#speakUp();
    this.#renderDictation();
  }

  get textOnly(): boolean {
    return this.#readAloud?.muted === true;
  }

  /** Send while listening: what was heard so far goes out now, and the conversation goes on. */
  #sendHeard(): void {
    if (this.#unavailable) return;
    const heard = this.#handsFree?.takePending() ?? '';
    if (heard !== '') this.#queue.submit(heard, this.#agent.snapshot.state, [], true);
  }

  /**
   * Stop, and the interrupt of "Send now": one way to end a turn, so the two cannot drift.
   *
   * **Stop takes the dialog down with it, and names the reason before it does.** This widget
   * contributes only the ordering — `agent.stop()` settles the question itself.
   * `turn-cancelled` rather than the vaguer `dismissed`: the person did not walk away from this
   * question, they ended the turn it belonged to.
   */
  #cancelTurn(): void {
    this.#agent.dismissPermission('turn-cancelled');
    this.#permissions.close();
    this.#asks.close('the person stopped the turn');
    this.#agent.stop();
    // Silence with it: the answer being read is the answer the person just ended.
    this.#readAloud?.stop();
  }

  /**
   * Start one turn. **A message that waited does not silence the answer before it**: the queue sends
   * the moment the turn ends, while the last sentence may still be spoken. A fresh one silences the
   * last answer: a person who has started the next thing has stopped listening to the previous one.
   */
  #startTurn(
    text: string,
    queued: boolean,
    images: readonly PromptImage[] = [],
    dictated = false,
    again: readonly string[] = [],
    along: readonly Undelivered[] = [],
    answers: FragmentAnswer | null = null,
  ): void {
    // Whatever reached the queue by another road (a spoken line, a message queued before the lock): a
    // read-only chat starts no turn.
    if (this.#unavailable !== undefined) return;
    const notNow = this.#isSubagent ? this.#onWriteToSubagent?.(this.openSessionId!) : undefined;
    if (notNow !== undefined) {
      this.#insert(text);
      this.#briefHint(notNow);
      return;
    }
    if (!queued) this.#readAloud?.stop();
    if (!this.#keepSetup()) {
      this.#insert(text);
      this.#restoreImages(images);
      return;
    }
    this.#lastSent = { text, images };
    this.#steered = [];
    const earlier =
      again.length > 0 || isCommandText(text)
        ? { ats: [], images: [] }
        : this.#withPictures(along, images.length);
    const all = [...earlier.images, ...images];
    if (answers) this.#transcript.sendingAnswer(answers);
    const sent = this.#agent.prompt(text, all, this.#dictatedNote(dictated), again, earlier.ats, answers);
    sent
      .catch((error: unknown) => {
        if (answers && (error as { code?: unknown } | null)?.code === 'answered') {
          // Another window or device was faster. No turn began here, so nothing else sends what waits behind it.
          this.#briefHint(new FragmentAnsweredError().message);
          this.#queue.unblocked(this.#agent.snapshot.state);
          return;
        }
        // Reset from another window in the same moment: the message was not taken, so it is not lost here.
        if ((error as { code?: unknown } | null)?.code !== 'rewinding') throw error;
        this.#insert(text);
        this.#restoreImages(images);
      })
      .finally(() => {
        if (answers) this.#transcript.answerSettled(answers);
      });
  }

  /**
   * The setup command the person typed on the card, stored before the first message goes out: the session host runs
   * only what the settings file says, so it takes none from here. `false`: it could not be stored, and was said.
   */
  #keepSetup(): boolean {
    const own = this.#ownFolder;
    if (!own?.on || !own.setupTyped || this.#waitingCwd === null) return true;
    try {
      this.#ownFolderHost?.saveSetup(own.offer, own.setup);
      this.#ownFolder = { ...own, setupTyped: undefined } as OwnFolderChoice;
      return true;
    } catch (error) {
      this.#briefHint(
        fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    }
  }

  /** `messages` as `prompt` takes them, without those whose pictures are not here or do not fit any more. */
  #withPictures(messages: readonly Undelivered[], count: number): EarlierMessages {
    const ats: string[] = [];
    const images: PromptImage[] = [];
    for (const { at, pictures } of messages) {
      const own = pictures === 0 ? [] : this.#heldPictures.get(at);
      if (own?.length !== pictures || count + images.length + pictures > IMAGE_MAX_COUNT) continue;
      if (pictures > 0 && this.#agent.acceptsImages === false) continue;
      ats.push(at);
      images.push(...own);
    }
    return { ats, images };
  }

  /** "Send again" under a message that never reached the agent, or has no answer. */
  #sendEarlier(at: string): void {
    if (this.#unavailable !== undefined || this.#isSubagent || this.turnRunning || this.#rewinding) return;
    const all = this.#transcript.undelivered;
    const one = all.find((each) => each.at === at);
    if (one === undefined) return;
    const earlier = this.#withPictures(sentTogether(all, at), 0);
    if (!earlier.ats.includes(at)) {
      if (one.text !== '') this.#insert(one.text);
      this.#attachAgain(one.pictures);
      return;
    }
    this.#promptEarlier(earlier);
  }

  /** A turn of earlier messages only. */
  #promptEarlier(earlier: EarlierMessages): void {
    this.#transcript.followEnd();
    this.#readAloud?.stop();
    this.#lastSent = null;
    this.#steered = [];
    void this.#agent.prompt('', earlier.images, null, [], earlier.ats);
  }

  /**
   * The first message of a new chat could not be sent, so there is no conversation yet: the chat is new
   * again, with everything written so far in the entry.
   */
  #onNotStarted(text: string): void {
    const waiting = this.#queue.items
      .filter((item) => !item.pending)
      .map((item) => this.#queue.takeMessage(item.id))
      .filter((item) => item !== null);
    const sent = this.#lastSent;
    const pictures = sent?.text.trim() === text ? sent.images : [];
    this.#lastSent = null;
    const words = [text, ...waiting.map((item) => item.text)].filter((part) => part !== '').join('\n\n');
    this.#insert(words);
    this.#restoreImages([...pictures, ...waiting.flatMap((item) => item.images ?? [])]);
    // Another chat may be open by now: its rows are none of this message's.
    if (!this.#agent.snapshot.startsConversation) return;
    this.#lastPrompt = null;
    this.#turnFailed = false;
    this.#transcript.setEntries([]);
    this.#silence.reset();
    this._stack.visibleChildName = this.#newPage();
  }

  /** A conversation says "spoken aloud" for every turn already (`turnContext`); one marker is enough. */
  #dictatedNote(dictated: boolean): string | null {
    return dictated && !this.#speaksAnswers ? DICTATED_TURN_CONTEXT : null;
  }

  /** The unread messages this chat sent. Another surface's are not its own to send again. */
  #ownUnread(): { id: string; message: QueuedMessage }[] {
    const unread = this.#agent.snapshot.steerWait?.unread ?? [];
    return this.#steered
      .map((message) => ({ id: this.#steerId(message), message }))
      .filter(({ id }) => unread.includes(id));
  }

  async #stopTask(id: string): Promise<void> {
    const stopped = await this.#agent.stopTask(id).catch(() => false);
    if (!stopped) this.#briefHint(_('The agent did not stop it.'));
  }

  /** A message that went into the turn and is not read yet: say so, and offer the other way. */
  #renderSteerWait(): void {
    const wait = this.#unavailable ? null : (this.#agent.snapshot.steerWait ?? null);
    const line = steerWaitLine(wait);
    const own = this.#ownUnread().length > 0;
    const lost = wait?.for === 'lost';
    // Once the turn is over the transcript says it; the line is there for its button.
    this._steerNotice.visible = line !== null && (own || !lost);
    if (line === null) return;
    this._steerLabel.label = line;
    this._steerStop.visible = own && wait?.for !== 'background';
    this._steerStop.label = lost ? sendAgainLabel() : stopAndSendLabel();
    this._steerStop.tooltipText = lost ? sendAgainHint() : stopAndSendHint();
  }

  /** "Stop and send", or "Send again" once the turn is over: what the agent had not read goes out again. */
  #stopAndSend(): void {
    const unread = this.#ownUnread();
    if (unread.length === 0) return;
    this.#steered = [];
    this.#queue.putBack(unread);
    if (!turnRunning(this.#agent.snapshot.state)) {
      this.#queue.sendNext(this.#agent.snapshot.state);
      return;
    }
    this.#cancelTurn();
    this.#handsFree?.interruptSpeech();
  }

  /** After a stop for memory: the agent keeps its session, so it is told to go on, not asked again. */
  #goOn(): void {
    if (this.#unavailable !== undefined || this.turnRunning) return;
    this.#submitOwn(continueAfterMemory());
  }

  /** The person tapped an answer in a fragment (ADR 0065): a message of theirs, sent or queued like a typed one. */
  #onAnswer(answer: FragmentAnswer, text: string): void {
    if (this.#unavailable !== undefined) return;
    this.#transcript.followEnd();
    this.#queue.submit(text, this.#agent.snapshot.state, [], false, 'person', answer);
  }

  /** A message of Lotsman's own words in the person's name, after they pressed for it. */
  #submitOwn(text: string): void {
    this.#transcript.followEnd();
    this.#queue.submit(text, this.#agent.snapshot.state);
  }

  /**
   * The message of the failed turn, once more. A picture is kept only while this chat lives (the record
   * holds a preview), so after that the words go back to the entry for the person to attach it again.
   */
  #sendAgain(): void {
    const prompt = this.#lastPrompt;
    if (prompt === null || this.#unavailable !== undefined || this.turnRunning) return;
    const undelivered = this.#transcript.undelivered;
    // The failed turn was one of earlier messages only: they are marked themselves.
    if (undelivered.some((one) => one.at === prompt.at)) return this.#sendEarlier(prompt.at);
    const pictures = picturesToResend(prompt, this.#lastSent);
    if (pictures === null) {
      if (prompt.text !== '') this.#insert(prompt.text);
      this.#attachAgain(pictureCount(prompt));
      return;
    }
    this.#transcript.followEnd();
    const along = undelivered.filter((one) => goesAlong(one) || this.#lastEarlier.includes(one.at));
    this.#startTurn(prompt.text, false, pictures, false, [], along);
  }

  #attachAgain(count: number): void {
    this.#briefHint(_n('Attach the picture again.', 'Attach the pictures again.', count));
  }

  /**
   * The conversation went back to an earlier message (ADR 0044), from here or from another window: its
   * rows go, and with them everything on screen that was about them.
   */
  #onRewound(sessionId: string, result: RewindResult): void {
    if (sessionId !== this.openSessionId) return;
    this.#rewound = true;
    this.#readAloud?.stop();
    this.#permissions.close();
    this.#asks.close('the chat was reset to an earlier message');
    this.#transcript.cutAt(result.point.at);
    const { items } = this.#transcript;
    // Their files went with the lines.
    const shown = new Set(items.map((item) => (item.kind === 'agent' ? item.fragment?.id : undefined)));
    this.#pages?.close((card) => card.session === sessionId && !shown.has(card.fragment));
    this.#turnFailed =
      endsInFailure(items) ||
      this.#transcript.undelivered.some((one) => one.state === 'missed' && one.index === items.length - 1);
    this.#recordedNotice = null;
    this.#lastPrompt = this.#transcript.lastPrompt;
    this.#lastSent = null;
    this.#steered = [];
    this.#silence.seed([]);
    this._stack.visibleChildName = items.length === 0 ? 'empty' : 'open';
  }

  /** Whether the last turn brought no answer and nobody has spoken since. */
  get lastTurnFailed(): boolean {
    return this.#turnFailed;
  }

  /**
   * A new snapshot: hand it to the composer, and act on a state that changed the draft's fate.
   *
   * **A `gone` snapshot also takes the dialog down**, and it is the only place that does. The agent
   * dying mid-question is a state the controller settles (`#reportFailure` cancels the desk with
   * `agent-gone`, so the answer is `cancelled` rather than a hang), but the *widget* is this file's,
   * and a modal left up over an agent that has exited is a question about work that can no longer
   * happen. Reading it off the snapshot rather than off a separate callback is what keeps this from
   * having two sources of truth about whether the agent is alive.
   */
  #onSnapshot(snapshot: AgentSnapshot): void {
    const input = composerInput(snapshot, this.#unavailable);
    this.#composer.setInput(input);
    this.#transcript.setCanSendAgain(this.#unavailable === undefined);
    this.#transcript.setClosed(this.#unavailable ?? notSendable(composerView(input)));
    this._writeToParent.visible =
      this.#isSubagent && this.#onWriteToParent !== undefined && composerView(input).writeToParent === true;
    // What waits is held from the first moment of a reset, the stopped turn's end included.
    if (snapshot.rewinding && !this.#rewinding) {
      this.#rewound = false;
      this.#queue.rewinding();
    }
    const rewindOver = this.#rewinding && !snapshot.rewinding;
    this.#rewinding = snapshot.rewinding === true;
    // The turn's sentence sits under the newest bubble now, not under the entry.
    // A new turn starts with the person's prompt (`#onEntries`), an opened session from its history
    // (`open`); back from a question, only the count starts again.
    if (snapshot.state === 'thinking' && this.#noteState === 'waiting-for-you') this.#silence.resumed();
    this.#noteState = snapshot.state;
    this.#noteBase = snapshot.rewinding
      ? _('Resetting the chat…')
      : snapshot.changingAccount
        ? _('Taking the chat to the other account…')
        : snapshot.changingFolder
          ? _('Taking the chat to the other folder…')
          : snapshot.makingFolder
            ? _('Making the working folder…')
            : snapshot.settingUp || snapshot.waitsForSetup
              ? _('Setting up the working folder…')
              : composerView(input).turnNote;
    // On another device the command is that one's own business, and so is not to wait for it.
    this._setupNotice.visible = snapshot.settingUp !== undefined || snapshot.waitsForSetup === true;
    this._setupCommand.label = snapshot.settingUp?.command ?? '';
    this._setupCommand.visible = snapshot.settingUp !== undefined;
    this._setupStart.visible = snapshot.settingUp !== undefined;
    this.#renderTurnNote();
    this.#transcript.setStreaming(turnRunning(snapshot.state));
    if (snapshot.attachment.status === 'gone') {
      this.#permissions.close();
      this.#asks.close('the agent is gone');
    }
    this.#endOrStopReading(snapshot.state);
    this.#sendNow.turnMoved(snapshot.state);
    this.#renderDictation();
    if (!turnRunning(snapshot.state)) this.#clearHint();
    // Deferred: draining sends a prompt, which moves the state inside this very snapshot callback.
    const state = snapshot.state;
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      if (rewindOver) this.#queue.rewindEnded(this.#rewound, state);
      this.#queue.turnEnded(state);
      return GLib.SOURCE_REMOVE;
    });
    this.#showFailure(snapshot);
    this.#renderFreeModelNotice();
    this.#renderLimitNotice();
    this.#renderAdapterNotice();
    this.#renderMissingFolder();
    if ((snapshot.makesOwnFolder === true) !== this.#makesOwnFolder) {
      this.#makesOwnFolder = !this.#makesOwnFolder;
      if (this.#ownFolder) this.#wantOwnFolder(this.#ownFolder);
    }
    this.#takeFolderTap();
    // `?? null`: a host process from before the field sends a snapshot without it.
    this.#renderCompaction(snapshot.compaction ?? null);
    this.#renderSteerWait();
    this.#hostActivity?.();
  }

  /**
   * What the turn state means for a voice: an ended turn has a tail to speak, an ended *agent* does
   * not.
   *
   * `idle` is the reply being over, and the chunker holds whatever had no sentence end of its own —
   * flushing it is the difference between the last sentence being read and being swallowed.
   * `stopped` and `gone` are the two endings nobody listened through to the end, so the queue goes
   * rather than plays on over a conversation that has moved. `thinking` and `waiting-for-you` are
   * the middle of a turn and change nothing — in particular a question does not interrupt the
   * sentence that led to it.
   */
  #endOrStopReading(state: AgentSnapshot['state']): void {
    switch (state) {
      case 'idle':
        this.#readAloud?.end();
        this.#answerText = 0;
        this.#speakUp();
        return;
      case 'stopped':
      case 'gone':
        this.#readAloud?.stop();
        if (state === 'gone') this.#handsFree?.agentGone();
        return;
      case 'thinking':
      case 'waiting-for-you':
        return;
    }
  }

  /**
   * Show or hide the free-model warning. Called on both clocks — a state move and a config answer —
   * because a model change arrives on the config one only (see `onConfig`).
   */
  #renderCompaction(compaction: Compaction | null): void {
    const line = compactionLine(compaction);
    this._compactionNotice.visible = line !== null && !this.#unavailable;
    if (line === null) {
      this._compactionSpinner.spinning = false;
      return;
    }
    const running = compaction?.state === 'running';
    this._compactionSpinner.visible = running;
    this._compactionSpinner.spinning = running;
    this._compactionFailed.visible = !running;
    this._compactionLabel.label = line;
  }

  /**
   * The note under the newest bubble: the snapshot's, or, once a thinking turn has said nothing for
   * minutes, how long and that Stop is there (`core/turn-silence.ts`). A timer re-checks while the turn
   * thinks, because silence is exactly the case in which no event comes to re-check it.
   */
  #renderTurnNote(): void {
    const minutes = this.#silence.silentMinutes(this.#noteState);
    this.#silenceShown = minutes !== null;
    const kind = this.#noteState !== 'thinking' ? 'still' : minutes === null ? 'working' : 'silent';
    this.#transcript.setTurnNote(minutes === null ? this.#noteBase : silenceNote(minutes), kind);
    if (this.#noteState !== 'thinking' || this.#silenceTimer || this.#silenceEnded) return;
    this.#silenceTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
      if (this.#noteState !== 'thinking') {
        this.#silenceTimer = 0;
        return GLib.SOURCE_REMOVE;
      }
      this.#renderTurnNote();
      return GLib.SOURCE_CONTINUE;
    });
  }

  /**
   * Show, update or hide the rate-limit / model-refusal banner (`core/limit-notice.ts`). The core
   * keeps one per session and drops it on a model change or an answered turn; this adds the person's
   * dismissal and the end of the limit, for which it arms one timer.
   */
  #renderLimitNotice(): void {
    if (this.#limitTimer) GLib.source_remove(this.#limitTimer);
    this.#limitTimer = 0;
    const notice = this.#limitNow;
    const due = !this.#unavailable && limitNoticeDue(notice, this.#limitDismissed, Date.now());
    this._limitNotice.visible = due;
    this.#renderFreeModelNotice();
    if (!due || notice === null) return;
    this._limitHeading.label = notice.heading;
    this._limitBody.label = notice.body;
    const offer = notice.usage ? accountToGoOnWith(this.#accounts()) : null;
    this._limitAccount.visible = this._limitAccountNote.visible = offer !== null;
    if (offer !== null) {
      this._limitAccountLabel.label = goOnWithLabel(offer);
      this._limitAccount.sensitive = !this.#agent.snapshot.changingAccount && !this.turnRunning;
      this._limitAccountNote.label =
        offer.allowance === 'unknown'
          ? `${accountConsequence()} ${_('How much it has left is not known.')}`
          : accountConsequence();
    }
    this._limitConnect.visible = notice.free === true && this.#canConnect;
    // Without a running agent there is no model list yet: the button loads the session first.
    this._limitChooseModel.visible = this.#config.hasModelControl() || !this.#agent.agentRunning;
    if (notice.until !== null) {
      // At least a second, at most a day: GLib takes a 32-bit interval, and a stale wake-up only re-checks.
      const ms = Math.min(Math.max(Date.parse(notice.until) - Date.now(), 1000), 86_400_000);
      this.#limitTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        this.#limitTimer = 0;
        this.#renderLimitNotice();
        return GLib.SOURCE_REMOVE;
      });
    }
  }

  /** The agent the model list is about: the open session's, else the one chosen for the new chat. */
  get #agentIdNow(): string {
    const chosen = this.#openRecord?.agent ?? this.#newChatAgents[this.#newChatAgentIndex]?.id;
    return chosen ?? this.#loginAgent.id;
  }

  /** The accounts the open session can be on, as they stand now; empty when there is nothing to choose. */
  #accounts(): readonly AccountChoice[] {
    const record = this.#openRecord;
    if (record === null || this.#unavailable !== undefined || this.#isSubagent) return [];
    return this.#accountsFor?.(agentRefOf(record), this.#rowModel) ?? [];
  }

  /**
   * Go on with another account of the session's agent (ADR 0056). **Only for a person's choice.** Sends
   * nothing. Whether it is there now; a failure is said in a dialog, and the chat is where it was.
   */
  async changeAccount(account: string | null): Promise<boolean> {
    const session = this.openSessionId;
    if (session === null) return false;
    // Only where a person can see it: a host that moves chats out of sight hears why this one stays.
    const asks =
      this.get_mapped() &&
      this.#agent.tasksRunning &&
      !this.turnRunning &&
      !this.#agent.permissionWaiting &&
      this.#runningTasks.length > 0;
    if (asks && !(await this.#mayEndTasks())) return false;
    if (this.openSessionId !== session) return false;
    try {
      await this.#agent.changeAccount(account, asks);
      return true;
    } catch (error) {
      const body = error instanceof Error ? error.message : String(error);
      if (this.openSessionId !== session || !this.get_mapped()) {
        this.#onNotice(`could not change the account: ${body}`);
        return false;
      }
      const dialog = new Adw.AlertDialog({ heading: _('The account was not changed'), body });
      dialog.add_response('close', _('Close'));
      dialog.present(this);
      return false;
    }
  }

  /** Why this chat cannot go on in another folder now, `null` when it can (ADR 0068). */
  get folderFixed(): string | null {
    const record = this.#openRecord;
    if (record === null || this.#isSubagent) return folderFixedText('agent');
    const { missingFolder, changesFolder } = this.#agent.snapshot;
    if (missingFolder?.saved || missingFolder?.lost) return folderFixedText('own');
    if (!loadsElsewhere(agentRefOf(record).id)) return folderFixedText('agent');
    if (this.turnRunning || this.awaitingPerson)
      return _(
        'The agent is still working or waits for your answer. Change the folder when it has finished.',
      );
    // The process that runs the chats is from before this version.
    return changesFolder
      ? null
      : _('Restart the app first: the part that runs the chats is still an older version.');
  }

  /**
   * Go on in the folder `to` (ADR 0068). **Only for a person's choice.** Whether it is there now; a failure is said
   * in a dialog, and the chat is where it was. Where its folder is gone, it is the choice the card offers.
   */
  async changeFolder(to: string): Promise<boolean> {
    const session = this.openSessionId;
    if (session === null) return false;
    if (this.#missingFolder) {
      await this.restoreFolder(to);
      return this.openSessionId === session && this.#missingFolder === null;
    }
    const isIdle = !this.turnRunning && !this.#agent.permissionWaiting;
    const asks = isIdle && this.#agent.tasksRunning && this.#runningTasks.length > 0;
    if (asks && !(await this.#mayEndTasks('folder'))) return false;
    if (this.openSessionId !== session) return false;
    try {
      await this.#agent.changeFolder(to, asks);
      return true;
    } catch (error) {
      const body = error instanceof Error ? error.message : String(error);
      if (this.openSessionId !== session) {
        this.#onNotice(`could not change the folder: ${body}`);
        return false;
      }
      const dialog = new Adw.AlertDialog({ heading: _('The folder was not changed'), body });
      dialog.add_response('close', _('Close'));
      dialog.present(this);
      return false;
    }
  }

  /**
   * Go on in the folder `to`, which the person chose on a card the agent asked for (ADR 0068). The turn that asked
   * ends for it. Throws why the chat stayed.
   */
  async moveToFolder(to: string): Promise<void> {
    const session = this.openSessionId;
    const asks = this.#agent.tasksRunning && this.#runningTasks.length > 0;
    // Answered from another device, nobody may be here to see a dialog.
    const isRefused = asks && (!this.get_mapped() || !(await this.#mayEndTasks('folder')));
    if (isRefused)
      throw new Error(_('Work still runs in the background. Change the folder when it has ended.'));
    if (session === null || this.openSessionId !== session)
      throw new Error(_('Another chat was opened meanwhile.'));
    await this.#agent.changeFolder(to, asks, true);
  }

  /** Whether the person lets what runs in the background end for the change. Cancel is what Escape means. */
  #mayEndTasks(change: 'account' | 'folder' = 'account'): Promise<boolean> {
    const { heading, body, confirm } = endTasksQuestion(this.#runningTasks, change);
    const dialog = new Adw.AlertDialog({ heading, body, defaultResponse: 'cancel', closeResponse: 'cancel' });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('end', confirm);
    dialog.set_response_appearance('end', Adw.ResponseAppearance.DESTRUCTIVE);
    return new Promise((resolve) => {
      dialog.connect('response', (_dialog, response) => resolve(response === 'end'));
      dialog.present(this);
    });
  }

  /** The move alone, for a host: throws why the chat stayed where it was. */
  moveToAccount(account: string | null): Promise<void> {
    return this.#agent.changeAccount(account);
  }

  /** The person's press, in the menu or the banner. */
  async #accountChosen(account: string | null, goOn: boolean): Promise<void> {
    const from = this.#openRecord;
    const limit = this.#limitNow;
    const moved = await (goOn ? this.goOnWithAccount(account) : this.changeAccount(account));
    if (moved && from !== null && limit?.usage) this.#onLeftLimit?.(agentRefOf(from), account);
  }

  /** `changeAccount`, and then on with what the used-up limit stopped. */
  async goOnWithAccount(account: string | null): Promise<boolean> {
    const session = this.openSessionId;
    if (!(await this.changeAccount(account))) return false;
    if (this.openSessionId === session && !this.turnRunning && this.#unavailable === undefined)
      this.#goOnAfterLimit();
    return true;
  }

  #goOnAfterLimit(): void {
    // A message that waited goes out by itself now, and one that never went out does so instead.
    if (this.#queue.next !== null) return;
    const waiting = this.#withPictures(waitingToGoOn(this.#transcript.undelivered), 0);
    if (waiting.ats.length > 0) this.#promptEarlier(waiting);
    else this.#submitOwn(continueAfterLimit());
  }

  /** The controller says it moved, from here or from another viewer. */
  #onAccount(sessionId: string, account: string | null): void {
    if (this.#openRecord?.id === sessionId) {
      this.#openRecord = withAccount(this.#openRecord, account);
      this.#recordedNotice = null;
      this.#config.refresh();
      this.#renderLimitNotice();
    }
    this.#onAccountChanged?.(sessionId, account);
  }

  /** The banner this conversation is due: the controller's, or the one its record ends in. */
  get #limitNow(): LimitNotice | null {
    const notice = this.#agent.snapshot.limitNotice ?? (this.#turnFailed ? this.#recordedNotice : null);
    return notice && !this.#freeModels ? withoutFreeModels(notice) : notice;
  }

  /** The person picked an option. Another model settles the banner, which was about the one they left. */
  async #pickOption(controlId: string, value: string): Promise<void> {
    const notice = this.#limitNow;
    // Off the row, not the agent's list: a pick that waits for the next prompt settles the banner too.
    const before = this.#rowModel;
    await this.#agent.setConfigOption(controlId, value);
    if (notice === null || this.#rowModel === before) return;
    this.#limitDismissed.add(notice.at);
    this.#renderLimitNotice();
  }

  /** The banner's way on. An opened conversation has no agent until its first message, so it is loaded now. */
  async #chooseModel(): Promise<void> {
    if (!this.#config.hasModelControl() && !this.#agent.agentRunning) {
      this._limitChooseModel.sensitive = false;
      try {
        await this.#agent.restartAgent({ reattach: true });
      } catch (error) {
        this.#onNotice(
          `could not load the session: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        this._limitChooseModel.sensitive = true;
      }
    }
    this.openModelDropdown();
  }

  /**
   * A program of `agentId` changed at `at` (ISO): installed, updated here, or found changed on disk. A
   * chat whose agent process is older says so (`staleAdapterNotice`) until its agent restarts.
   */
  markAdapterChanged(agentId: string, at: string): void {
    this.#adapterChanges.set(agentId, at);
    this.#renderAdapterNotice();
  }

  #renderAdapterNotice(): void {
    const snapshot = this.#agent.snapshot;
    const view = this.#unavailable
      ? null
      : staleAdapterNotice(snapshot.agentProcess, this.#adapterChanges, this.#agent.tasksRunning);
    this._adapterNotice.visible = view !== null;
    if (view === null) return;
    this._adapterHeading.label = view.heading;
    this._adapterBody.label = view.body;
    this._adapterRestart.label = view.button;
    // A running turn would be left alone by `restartAgent`, so the button waits for it. Background work is
    // not waited for, a watcher may run for ever: the text says that it ends.
    this._adapterRestart.sensitive = snapshot.state !== 'thinking' && snapshot.state !== 'waiting-for-you';
  }

  #renderFreeModelNotice(): void {
    const { freeModel, modelBlock } = this.#agent.snapshot;
    // Nothing to dismiss there: without a provider no message can go.
    const needsProvider = modelBlock?.needsProvider === true;
    // The page in front of the first chat asks for the same, larger.
    const page = this._stack.visibleChildName;
    const asked = needsProvider && (page === 'onboarding' || page === 'checking');
    this._freeModelLabel.label = _(needsProvider ? FREE_MODELS_NOT_USED : FREE_MODEL_WARNING);
    this._freeModelDismiss.visible = !needsProvider;
    this._freeModelNotice.visible =
      !this.#unavailable &&
      !asked &&
      // One at a time: at the limit of the free models the other notice says what to do.
      !(this._limitNotice.visible && this.#limitNow?.free === true) &&
      (needsProvider || freeModelWarningDue(freeModel, this.#freeModelDismissed));
    this._freeModelConnect.visible =
      (needsProvider || this.#connectInWarning) && this._freeModelNotice.visible && this.#canConnect;
  }

  /** After a conversation: the chat still has the model it got for talking, and one button takes it back. */
  #renderTalkModel(): void {
    const left = this.listening || this.#unavailable ? null : (this.#talkModel?.leftover ?? null);
    this._talkModelNotice.visible = left !== null;
    if (!left) return;
    this._talkModelLabel.label = talkModelStays(left);
    this._talkModelBack.label = talkModelBack(left);
  }

  /** A quick model answers here, so what needs more thought is for another session (ADR 0061, point 1.2). */
  get onQuickModel(): boolean {
    return onQuickModel(this.#agent.configRow);
  }

  /**
   * Put up the dialog a failure has earned — **once per failure, and never a stale one.**
   *
   * Three decisions, all of them made in `@lotsman/core`'s `failure.ts`:
   *
   * - `failureToShow(attachment, shown)` — is this failure still owed a dialog? It is `null` for a
   *   failure already shown (identity, not "is one open": a dismissal closes the dialog and the
   *   *next* snapshot would otherwise re-open it) and `null` for a `start` failure, which earns no
   *   modal at all.
   * - `staleDialog(shown, attachment)` — is a dialog that is up now about something the widget has
   *   moved on from? A dialog is modal, so one left up over an attached agent or another session
   *   both lies and blocks the surface around it.
   * - `failureAction(notice, …)` — may the dialog carry its button? The `'model'` notice offers
   *   "Choose another model", and only if the agent reported a model option at all; `auth` offers
   *   "Log in…", and only where a login could work.
   *
   * **`#shownFailure` is only forgotten when a dialog is genuinely closed as stale.** Clearing it on
   * every session switch would put the *same* auth dialog straight back up, because the attachment is
   * still the same object.
   */
  #showFailure(snapshot: AgentSnapshot): void {
    // A modal about a chat the person is not looking at would lie about the one they are; it waits
    // for `setForeground(true)`.
    if (this.#background) return;
    const attachment = snapshot.attachment;
    if (staleDialog(this.#shownFailure, attachment)) this.#failures.close();
    const notice: FailureNotice | null = failureToShow(attachment, this.#shownFailure, this.#loginAgent);
    if (notice === null) return;
    this.#shownFailure = attachment;
    // The notice above the entry says it, with the button that helps. "Pick another model" would not.
    if (snapshot.modelBlock?.needsProvider) return;
    const action = failureAction(notice, {
      modelChoice: this.#config.hasModelControl(),
      login: this.hasLogin,
      signIn: this.canSignIn,
    });
    this.#failures.show(notice, this, {
      ...(action === 'choose-model' ? { onChooseModel: () => this.openModelDropdown() } : {}),
      ...(action === 'login' ? { onLogin: () => this.openLogin() } : {}),
      ...(action === 'sign-in' ? { onSignIn: () => this.openSignIn() } : {}),
    });
  }

  /**
   * Lines that just arrived. Handed to the view as they come; it folds them at once and redraws a
   * streaming bubble on its own throttle (`TranscriptView.appendEntries`).
   *
   * **Appended, never re-projected from the store.** Re-reading the file per chunk would mean a JSON
   * parse and a full rebuild of a thirty-session file for every token, and it would draw the *stored*
   * transcript rather than the one being streamed.
   */
  #onEntries(entries: TranscriptEntry[]): void {
    for (const entry of entries) {
      if (!startsTurn(entry)) continue;
      this.#lastPrompt = entry;
      this.#lastSent = sentAfter(this.#lastSent, entry);
      this.#lastEarlier = [];
      if (this.#lastSent && this.#lastSent.images.length > 0)
        this.#heldPictures.set(entry.at, this.#lastSent.images);
    }
    for (const { delivery } of entries) if (delivery?.state === 'sent') this.#lastEarlier = delivery.of;
    this.#turnFailed = endsUnanswered(entries, this.#turnFailed);
    this.#transcript.appendEntries(entries);
    // Pictures are megabytes: an answered message needs them no more.
    if (this.#heldPictures.size > 0 && entries.some((entry) => entry.kind === 'agent')) {
      const open = new Set(this.#transcript.undelivered.map((one) => one.at));
      for (const at of this.#heldPictures.keys()) if (!open.has(at)) this.#heldPictures.delete(at);
    }
    this.#silence.heard(entries);
    if (this.#silenceShown) this.#renderTurnNote();
    // The record keeps the English line; the person gets the sentence in their language as well.
    if (entries.some((entry) => entry.kind === 'system' && entry.text === IMAGES_REFUSED_PREFIX)) {
      this.#briefHint(_('This agent does not accept images.'));
    }
    // **Only `'agent'`, and that is a decision about what reading aloud *is*.** A thought card, a
    // tool line and a system notice are all things to look at — ADR 0009 point 11 — and a voice that
    // narrated them would read a tool's arguments out over the answer they were for. Each chunk is
    // its own entry and entries are appended rather than mutated (`core/transcript.ts`), so the
    // texts of a batch, in order, are exactly the deltas as they arrived.
    if (!this.#background)
      for (const entry of entries) {
        if (entry.kind !== SPOKEN_KIND) continue;
        this.#answerText = GLib.get_monotonic_time();
        this.#readAloud?.feed(spokenEntry(entry));
      }
    this.#talk?.render();
    // Neither the person's own lines nor the host's: `streamed` counts what the *agent* said.
    this.#streamed += entries.filter((entry) => entry.kind !== 'user' && entry.kind !== 'host').length;
    // A session that was showing `'empty'` has just said something. Left as it is, the pane keeps
    // the "Nothing here yet" status page *underneath* the new bubble, and the sentence contradicts
    // what is on top of it. The same for a new chat, whose first line is drawn before its session
    // exists.
    const visible = this._stack.visibleChildName;
    if (visible === 'empty' || visible === 'new' || visible === 'onboarding' || visible === 'checking')
      this._stack.visibleChildName = 'open';
  }

  /**
   * A new conversation has its session and its record.
   *
   * **The host is told first.** A host that lists conversations adds the row and names the pane, and
   * it does so in the order a person reads: the list first, then the view. This does not go through
   * `open()`, which would replace the transcript on screen with the (empty) stored copy.
   */
  #onConversation(record: SessionRecord, current: boolean): void {
    // Before the host is told, so a host that reads `openSessionId` for its list sees this session.
    if (current) {
      this.#openRecord = record;
      this.#config.refresh();
    }
    this.#hostConversation?.(record, current);
    if (!current) return;
    // Nothing of a session Lotsman filled in is what the person wants next time.
    if (record.supervised) {
      this.#waitingCwd = null;
      this._stack.visibleChildName = 'open';
      return;
    }
    const own = this.#ownFolder;
    // The next new chat starts where this one's worktree came from, not in it.
    const chosen = own?.on && this.#waitingCwd !== null ? this.#waitingCwd : record.cwd;
    this.#waitingCwd = null;
    this.#ownFolder = null;
    // A worktree belongs to one piece of work, so the next chat starts where the one before did (ADR 0068).
    if (this.#cwdChosen && !isLinkedWorktree(chosen)) {
      this.#lastCwd = chosen;
      this.#onFolderUsed?.(chosen);
    }
    if (own && !this.#filledIn) this.#ownFolderHost?.remember(own.offer, own.on);
    this.#talkModel?.write();
    // Nor is a model that was taken for talking.
    if (!this.#filledIn && !this.#talkModel?.forTalking)
      this.#onNewSessionUsed?.({
        agent: agentRefOf(record),
        ...this.#agent.startedWith,
        mode: this.#agent.permissionMode,
        cwd: chosen,
      });
    this._stack.visibleChildName = 'open';
  }

  /**
   * A line from the agent that is not a transcript entry.
   *
   * **Collected, logged, and handed on.** An auth advertisement, a `SIGTERM` from a killed tool, a
   * cancellation that could not be sent: all real, all things a person wants to know, none of them
   * belonging in the conversation. The widget has nowhere to put them — a notice area is the host's
   * — so they go to stderr with the host's own callback beside them, which is honest: they are
   * reported, and nothing claims they are on screen.
   */
  #onNotice(message: string): void {
    this.#notices.push(message);
    console.log(`lotsman: ${message}`);
    this.#hostNotice?.(message);
  }

  /**
   * One question, through the host's gate and then the dialog.
   *
   * **The gate may only narrow.** `'ask'` is the one answer that lets the question reach a person;
   * everything else — `'decline'`, a throw, a rejected promise, a value from a host that returned
   * something else entirely — resolves `null`, which `@lotsman/core` reads as the dismissal and
   * answers `cancelled`. A host whose policy code broke has not approved anything (guardrail 2).
   */
  async #ask(question: PermissionQuestion): Promise<string | null> {
    // A question outside a turn moves no turn state, so the host hears of it here: the sidebar marks the
    // chat as waiting and the pool keeps it alive until it is answered.
    this.#hostActivity?.();
    try {
      return await this.#askSurface(question);
    } finally {
      this.#hostActivity?.();
    }
  }

  /**
   * An agent's question to the person (`lotsman_ask_person`, ADR 0032): a card in this chat, published to
   * other devices when the host says so, and the first answer wins. No answer is `not-answered`, never a
   * guessed one.
   */
  async askPerson(ask: PersonAsk): Promise<PersonAskOutcome> {
    const shown = this.#asks.show(ask);
    this.#hostActivity?.();
    let published: PublishedAsk | null = null;
    try {
      published = this.#publishAsk?.(ask, this.#agent.snapshot.sessionId ?? '') ?? null;
    } catch {
      published = null;
    }
    const wait = this.#newWait();
    const stop = published?.watch(
      (answer, where) => shown.settle({ answer, where }),
      (why) => shown.settle({ why }),
    );
    if (published) this.#targets.set(published.id, { wait, card: () => shown.card });
    try {
      const end = await this.#tellWhile(waitsSentence(), shown.done, wait, () =>
        buildAskCard(ask, (answer) => shown.settle({ answer, where: null })),
      );
      if ('answer' in end) {
        if (end.where === null) published?.settle(end.answer);
        return { kind: 'answered', answer: end.answer, where: end.where };
      }
      published?.settle('cancelled');
      return { kind: 'not-answered', why: end.why };
    } finally {
      stop?.();
      if (published) this.#targets.delete(published.id);
      this.#hostActivity?.();
    }
  }

  /**
   * Show another device's `lotsman_ask_person` as a card here (#358): the origin's card lives in its own
   * window, so a viewer gets the mirror instead. An answer on the card goes to `onAnswer` (back through the
   * mirror, to the origin); `settle` closes it when the question was answered or closed elsewhere.
   * `questionId` is the origin's id, the one a `QuestionTarget` names.
   */
  showMirrorAsk(
    questionId: string,
    ask: PersonAsk,
    onAnswer: (answer: AskAnswer) => void,
  ): { settle(end: { answer: AskAnswer; where: string | null } | { why: string }): void } {
    const shown = this.#asks.show(ask);
    const wait = this.#newWait();
    this.#targets.set(questionId, { wait, card: () => shown.card });
    const card = () => buildAskCard(ask, (answer) => shown.settle({ answer, where: null }));
    void this.#tellWhile(waitsSentence(), shown.done, wait, card).then((end) => {
      this.#targets.delete(questionId);
      if ('answer' in end && end.where === null) onAnswer(end.answer);
    });
    return { settle: (end) => shown.settle(end) };
  }

  /**
   * Scroll to the open card of a published question (`W3`) and focus it: the end of a jump from a
   * notification or the question list (ADR 0034). `false` when this chat holds no such open card.
   */
  revealQuestion(questionId: string): boolean {
    const target = this.#targets.get(questionId);
    if (!target) return false;
    if (this.#talk?.shown === 'talk') {
      this.#askedFor = target.wait;
      this.#talk.render();
      return true;
    }
    const card = target.card();
    return card ? this.#transcript.revealCard(card) : false;
  }

  /** Whether this chat holds the open card of a published question. */
  holdsQuestion(questionId: string): boolean {
    return this.#targets.has(questionId);
  }

  async #askSurface(question: PermissionQuestion): Promise<string | null> {
    const gate = this.#gate;
    if (gate !== undefined) {
      let answer: HostGateAnswer | null = null;
      try {
        answer = await gate(question);
      } catch {
        answer = null;
      }
      if (answer !== 'ask') return null;
    }
    let published: PublishedQuestion | null = null;
    try {
      published = this.#publish?.(question, this.#agent.snapshot.sessionId ?? '') ?? null;
    } catch {
      published = null;
    }
    if (published === null) return this.#showPermission(question);
    // A remote answer settles the card with the agent's own option: the token is minted here.
    const stop = published.watch((answer) =>
      this.#permissions.settle(question.id, remoteChoice(question.view, answer)),
    );
    this.#targets.set(published.id, {
      wait: question.id,
      card: () => this.#permissions.card(question.id),
    });
    let chosen: string | null = null;
    try {
      chosen = await this.#showPermission(question);
    } finally {
      stop();
      this.#targets.delete(published.id);
    }
    published.settle(localAnswer(question.view, chosen));
    return chosen;
  }

  /** The card, and the voice for it where there is one. The card alone holds the question. */
  async #showPermission(question: PermissionQuestion): Promise<string | null> {
    const shown = this.#permissions.show(question);
    this.#waits.set(question.id, { question, card: () => this.#permissions.talkCard(question) });
    this.#talk?.render();
    this.#questions?.ask(question, this.#openRecord?.cwd ?? null);
    try {
      return await shown;
    } finally {
      this.#waits.delete(question.id);
      this.#questions?.drop(question.id);
      this.#talk?.render();
    }
  }

  /**
   * One question, to the host's own dialog — for a tool the host confirms itself.
   *
   * **lotsman's `gate` is not consulted and lotsman's dialog is not shown.** Both would be lotsman putting
   * itself between the host and a decision the host said was its own; the host's dialog is the gate
   * for this call. A `true` is the only answer that approves, and it approves one call.
   */
  async #confirm(question: PermissionQuestion): Promise<boolean> {
    const confirm = this.#confirmTool;
    if (confirm === undefined) return false;
    const sentence = _('You confirm that in the window.');
    return (await this.#tellWhile(sentence, Promise.resolve(confirm(question)))) === true;
  }

  // ─── provider onboarding ─────────────────────────────────────────────────────────────────────

  /** The page a new chat shows: the onboarding offer where `onboardingView` says so, else "New chat". */
  #newPage(): 'new' | 'onboarding' | 'checking' {
    if (this.#probing) return 'checking';
    const input: OnboardingInput = {
      enabled: this.#providerOnboarding,
      noAgent: this.#unavailable !== undefined,
      loginAvailable: this.#onboardingStaged || this.hasLogin,
      // The agent said what it offers and nothing of it may be used: whatever the login server knows, or could not
      // say, only a provider helps.
      connection:
        this.#connection.kind !== 'none' && this.#agent.snapshot.modelBlock?.needsProvider
          ? { kind: 'none', browser: 0, key: 0 }
          : this.#connection,
      dismissed: this.#onboardingDismissed,
      freeModels: this.#freeModels,
    };
    // **Built through the same factory an embedding host calls**, so the `null` that means "show the
    // ordinary chat instead" is `onboardingView`'s answer in both places rather than two readings of
    // the same five facts. Once the page exists it is kept and only the answer is re-read.
    if (this.#onboardingPage === null) {
      const page = createOnboardingPage(input, {
        onConnect: () => this.openLogin(),
        onContinue: () => {
          this.#onboardingDismissed = true;
          this.#refreshOnboarding();
        },
      });
      if (page === null) return 'new';
      this.#onboardingPage = page;
      this._stack.add_named(page.widget, 'onboarding');
      return 'onboarding';
    }
    return onboardingView(input) === null ? 'new' : 'onboarding';
  }

  /** Re-decide the page — only if the person is on one of the two it chooses between. */
  #refreshOnboarding(): void {
    const visible = this._stack.visibleChildName;
    if (visible === 'new' || visible === 'onboarding' || visible === 'checking')
      this._stack.visibleChildName = this.#newPage();
  }

  /**
   * For a host's dev hook: show the onboarding page as if the probe had found no provider and a login
   * could run, so it can be photographed against the stand-in agent. Never used outside a fixture.
   */
  stageOnboarding(): void {
    this.#onboardingStaged = true;
    this.#probing = false;
    this.#providerOnboarding = true;
    this.#connection = { kind: 'none', browser: 10, key: 228 };
    this.#refreshOnboarding();
  }

  // ─── the login ──────────────────────────────────────────────────────────────────────────────

  /** Whether a login could work at all. A host with `false` leaves its own entry insensitive. */
  get hasLogin(): boolean {
    return loginUnavailableReason(this.#loginAgent) === null;
  }

  /** Whether the agent has its own login the window can start (ADR 0031). */
  get canSignIn(): boolean {
    return windowCanSignIn(this.#loginAgent);
  }

  /**
   * Start the agent's own login (`claude auth login`) and wait for it: the agent opens the browser, and the
   * window sees only the exit code. The agent is restarted after a zero exit.
   */
  openSignIn(): void {
    void this.#signInAgent().then(
      (agent) =>
        this.#signIn.show(this, agent, {
          onSignedIn: () => this.#agent.restartAgent({ loginOf: agentKey(agent.id, agent.account) }),
          onHint: (line) => this.#briefHint(line),
        }),
      (error: unknown) => this.#onNotice(error instanceof Error ? error.message : String(error)),
    );
  }

  /** The agent of the chat on screen, where it may be another one than the host's default. */
  get #chatAgent(): AgentRef | undefined {
    return this.#openRecord ? agentRefOf(this.#openRecord) : this.#newChatAgents[this.#newChatAgentIndex];
  }

  /** Whether the notices above the entry can offer a login. For an agent picked by hand only opencode has one. */
  get #canConnect(): boolean {
    const agent = this.#chatAgent;
    if (agent === undefined || agent.id === this.#loginAgent.id) return this.hasLogin;
    return this.#resolveAgent !== undefined && agent.id === OPENCODE_COMMAND.id;
  }

  /** The login their button opens: that of the chat's own agent. */
  async #connectChatAgent(): Promise<void> {
    const agent = this.#chatAgent;
    if (agent === undefined || agent.id === this.#loginAgent.id || !this.#resolveAgent)
      return this.#openLogin();
    const found = await this.#resolveAgent(agent.id, agent.source, agent.account);
    if ('problem' in found) return this.#onNotice(found.problem);
    this.#openLogin(undefined, found.agent.command);
  }

  /**
   * The agent a sign-in is for: on the account of the chat on screen, because a login anywhere else would
   * replace the one that is there.
   */
  async #signInAgent(): Promise<AgentCommand> {
    const agent = this.#chatAgent;
    if (agent?.account === undefined || agent.id !== this.#loginAgent.id || !this.#resolveAgent)
      return this.#loginAgent;
    const found = await this.#resolveAgent(agent.id, agent.source, agent.account);
    if ('problem' in found) throw new Error(found.problem);
    return found.agent.command;
  }

  /**
   * Open the login dialog. The controller starts a private server and stops it when the dialog goes
   * away; after a login the agent is restarted, because it reads its credentials once at start and
   * the process that hit the login trap would keep saying "log in".
   */
  openLogin(): void {
    this.#openLogin();
  }

  /** `done` runs after a successful login — the settings page reads its list again then. */
  #openLogin(done?: () => void, agent = this.#loginAgent): void {
    const policy = this.#modelPolicy;
    const controller = new LoginController({
      openSession: () => openLoginSession(agent),
      unavailableReason: () => loginUnavailableReason(agent),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      // A provider the host's policy rules out (`allowsProvider`) is not offered for a login at all.
      ...(policy ? { offers: (provider) => providerOffered(policy, provider.id) } : {}),
      // The login is stored either way, so the settings page reads it even when the restart waits.
      ...(done ? { onStored: () => done() } : {}),
      onConnected: async () => {
        // A turn in flight is left alone, so say so instead of claiming a restart that did not happen.
        if (!(await this.#agent.restartAgent({ loginOf: agent.id })))
          throw new Error('a turn is still running — send again once it ends');
        if (agent === this.#loginAgent) this.#connection = { kind: 'connected' };
        this.#refreshOnboarding();
        this.#onSignedIn?.(agent.id);
      },
    });
    this.#login.show(this, controller);
  }

  // ─── the provider settings ──────────────────────────────────────────────────────────────────

  /**
   * A new provider settings page (#45) for a host's own `Adw.PreferencesDialog`: the connected providers,
   * the custom ones (when `allowCustomProviders`) and what each means for the person's data.
   *
   * The page starts its private server when it is shown and stops it when it is hidden, so a host may
   * build it with its dialog. A change the agent has to pick up restarts it, as a login does.
   */
  providerSettingsPage(): Adw.PreferencesPage {
    const policy = this.#modelPolicy;
    // **Through the same factory a host calls.** `createProviderSettingsPage` owns the controller's
    // wiring, so lotsman's page and an embedding host's page cannot read the provider file differently.
    return createProviderSettingsPage({
      agent: this.#loginAgent,
      ...(policy ? { modelPolicy: policy } : {}),
      allowCustomProviders: this.#allowCustomProviders,
      connect: (done) => this.#openLogin(done),
      onChanged: async () => {
        if (!(await this.#agent.restartAgent({ loginOf: this.#loginAgent.id })))
          throw new Error('a turn is still running — it uses the change from the next start');
        this.#onSignedIn?.(this.#loginAgent.id);
      },
    }).page;
  }

  /**
   * Restart this chat's agent between turns, so it starts again with what changed (a context limit,
   * ADR 0020). `false` while a turn runs: it is left alone and picks the change up on its next start.
   */
  restartAgent(): Promise<boolean> {
    return this.#agent.restartAgent();
  }

  /** What the usage indicator shows now; a host reads the reported window off it (`contextSize`). */
  get usage(): UsageView {
    return this.#agent.usage;
  }

  /** The same page in a dialog of its own, for a host without a preferences dialog to put it in. */
  openProviderSettings(): void {
    const dialog = new Adw.PreferencesDialog({ title: _('Providers') });
    dialog.add(this.providerSettingsPage());
    dialog.present(this);
  }

  // ─── session info ───────────────────────────────────────────────────────────────────────────

  /**
   * A new "Session info" page for a host's own `Adw.PreferencesDialog`: this conversation's MCP
   * servers and, once connected, the tools each one offers (`session-info-view.ts`).
   *
   * Built fresh every call, the same as `providerSettingsPage()` — the page connects to the
   * servers only once it is shown, so one nobody opens never reaches a server at all.
   */
  sessionInfoPage(): Adw.PreferencesPage {
    const page = new SessionInfoPage(this.#agent.activeMcpServers);
    this.#sessionInfo = page;
    return page.page;
  }

  /** Open one server's tools in Session info without a pointer — `LOTSMAN_APP_SESSION_INFO_SERVER`. */
  openSessionInfoServer(name: string): boolean {
    return this.#sessionInfo?.openServer(name) ?? false;
  }

  /** Open one page of the composer's menu without a pointer — `LOTSMAN_APP_MENU`. */
  openComposerMenu(page: string): boolean {
    if (page === 'options') return this.#config.openOptions();
    if (page === 'usage') return this.#usage.open();
    const known = COMPOSER_PAGES.find((one) => one === page);
    return known !== undefined && this.#config.openPage(known);
  }

  /**
   * Open the model dropdown, for the failure dialog's "Choose another model".
   *
   * **Through the row's own method and nothing else** — no `set_selected`, no request, no value. A
   * dialog that picked a model on the person's behalf would be lotsman deciding configuration for the
   * agent, which is the "always allow" mistake in different clothes; what this does is put the list
   * in front of them.
   *
   * **One line in the log either way, and that is deliberate.** The pointer cannot press that button
   * (`scripts/probes/alert-dialog-close.mjs`), so a screenshot run has to be able to say afterwards
   * whether it reached the dropdown or whether there was no model option to open — and "no log line"
   * would not distinguish "worked" from "never ran".
   */
  openModelDropdown(): boolean {
    // The list opens from the options button in the text's entry.
    this.#talk?.show('text', false);
    const opened = this.#config.openModelMenu();
    console.log(`lotsman: the model dropdown is ${opened ? 'open' : 'not on the row — nothing to open'}`);
    return opened;
  }

  // ─── what a host's own controls and dev hooks reach ──────────────────────────────────────────

  /**
   * Send a prompt as the composer would, draft cleared first.
   *
   * For a host control that is not the entry — lotsman's `LOTSMAN_APP_THINKING`, a `lotsman listen` task.
   * The guard `#onSend` applies is the *entry's* (an empty line is not a prompt); a caller that has
   * a sentence in hand has already passed it.
   */
  prompt(text: string): void {
    this.#clearEntry();
    this.#readAloud?.stop();
    void this.#agent.prompt(text);
  }

  /**
   * Record a line of the host's own into the conversation on screen, and draw it.
   *
   * For something the host did that belongs in the transcript beside the agent's lines — an order
   * placed from a tool call, a draft saved. Persisted through `appendTurns` before it is drawn, so it
   * comes back on resume in the order it happened; `type` and `data` are stored for the host and
   * never read by lotsman, `icon` is a themed icon name drawn before `text`.
   *
   * **Rejects when no session exists yet** — nothing open, or a new chat whose first prompt has not
   * been answered — because there is no record to file the line in, and a line drawn but never
   * stored would silently vanish on the next resume. Also rejects when the host passed no
   * `appendTurns` (nothing would store it), for an empty `type` or `text`, for `data` that is not
   * JSON or is over the size cap, or when the host's `appendTurns` throws. A promise so a host can await the write and catch either.
   */
  appendHostItem(item: { type: string; text: string; data?: unknown; icon?: string }): Promise<void> {
    try {
      this.#agent.appendHostEntry(item);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return Promise.resolve();
  }

  /**
   * Send `text` as the entry would: now when no turn runs, queued behind the running one otherwise.
   * For a host sending on someone's behalf (a main session's `lotsman_session_send`, ADR 0021); the
   * person's own draft is left alone. `'ignored'` for an empty text or an agent that is gone.
   */
  send(text: string): 'sent' | 'queued' | 'ignored' {
    if (this.#unavailable) return 'ignored';
    return this.#queue.submit(text, this.#agent.snapshot.state, [], false, 'session');
  }

  /**
   * Send what is queued now. An agent that can takes it into the running turn (ADR 0037, `'steering'`);
   * for any other the turn is interrupted like Stop does, and the queue goes out
   * in its order, the first message at once (ADR 0010, point 12). The button above the entry, the
   * shortcut, and a host sending on someone's behalf (`lotsman_session_send` with `interrupt`).
   * `'ignored'`: nothing is queued. `'sent'`: no turn was in the way.
   */
  sendNow(): 'ignored' | 'sent' | 'waiting' | 'steering' | 'interrupting' {
    if (this.#unavailable) return 'ignored';
    const result = this.#sendNow.request();
    return result === 'idle' ? 'sent' : result;
  }

  /** Empty the entry. */
  clearDraft(): void {
    this.#clearEntry();
    this.#talk?.view.takeText();
  }

  /**
   * What the person queued or typed and has not sent, oldest first, one per paragraph; `''` when
   * nothing. Read before a restart, so it can come back into the next copy's entry.
   */
  get unsent(): string {
    // The first message of a new chat is on no record until its session exists.
    const first = this.#agent.snapshot.startsConversation && this.turnRunning ? this.#lastSent?.text : '';
    const typed = [this.#composer.text(), this.#talk?.view.text ?? ''];
    return [first ?? '', ...this.#queue.items.map((item) => item.text), ...typed]
      .filter((text) => text !== '')
      .join('\n\n');
  }

  /** The texts waiting in the queue, oldest first; the entry's own text is not among them. */
  get queuedTexts(): readonly string[] {
    return this.#queue.items.map((item) => item.text);
  }

  /** How many pictures wait unsent in the queue and the entry; they are not part of `unsent`. */
  get unsentImageCount(): number {
    return unsentImageCount(this.#queue.items, this.#composer.images);
  }

  /** Empty the queue and the entry, so nothing is drained into an agent that is being shut down. */
  dropUnsent(): void {
    this.#logUnsentImages();
    this.#spoken.clear();
    this.clearDraft();
  }

  /** What was not sent, out of the queue and the entry, for the chat that takes this one's place at once. */
  takeUnsent(): { readonly text: string; readonly images: readonly PromptImage[] } {
    const { unsent } = this;
    const images = [...this.#queue.items.flatMap((item) => item.images ?? []), ...this.#composer.images];
    this.#spoken.clear();
    this.clearDraft();
    return { text: unsent, images };
  }

  /**
   * Say in the log that pictures are being dropped. **Only the text of a draft is kept** over a
   * restart or a close (`unsent`): a pasted picture is megabytes of what was on a screen, and it
   * is written nowhere. Without the line it would vanish with no trace (ADR 0028).
   */
  #logUnsentImages(): void {
    const line = unsentImagesLine(this.unsentImageCount);
    if (line !== null) console.warn(line);
  }

  /** Attach a picture from a file to the entry. **Never sends.** False, with a sentence, when it is not one. */
  attachImageFile(path: string): boolean {
    return this.#composer.attachImageFile(path);
  }

  /** The beginning of a message in place of what the entry holds; the person goes on behind it. */
  startDraft(text: string): void {
    this.#composer.startDraft(text);
  }

  /** Put text and pictures back into the entry for review. **Never sends.** */
  restoreDraft(text: string, images: readonly PromptImage[] = []): void {
    if (text.trim() !== '') this.#insert(text);
    this.#restoreImages(images);
  }

  /** How much of the chat's lower end the composer and its notices take. */
  get bottomBarHeight(): number {
    return (this.child as Adw.ToolbarView).bottomBarHeight;
  }

  /**
   * What a window's keyboard inset helper moves for this chat: the composer, and the transcript it keeps
   * anchored (`keyboardInsetFor`). The host owns the helper, because there is one per window.
   */
  get keyboardTargets(): KeyboardInsetTargets {
    if (this.#talk?.shown === 'talk') return this.#talk.keyboardTargets;
    return { bottom: this.#composer.widget, scroller: this.#transcript.scroller };
  }

  /**
   * Whether the chat offers reading aloud at all: a host gave an engine and the `voice` policy allows
   * it. A host with its own menu item asks this before drawing one.
   */
  get readAloudOffered(): boolean {
    return this.#readAloud !== null;
  }

  /** Whether it is on right now. `false` when it is not offered. */
  get readAloudOn(): boolean {
    return this.#readAloud?.enabled ?? false;
  }

  /**
   * Turn reading aloud on or off from the host's side — a restored preference, a control of its own.
   * Moves the composer's toggle with it, so the two can never disagree. Does nothing when the feature
   * is not offered: a host cannot switch on an engine it did not pass.
   */
  setReadAloud(on: boolean): void {
    if (!this.#voice) return;
    void this.#voice.request(on);
  }

  /** The gate's verdict, applied: the driver, the toggle and the host's memory move together. */
  #applyReadAloud(on: boolean): void {
    if (!this.#readAloud) return;
    const changed = this.#readAloud.enabled !== on;
    this.#readAloud.setEnabled(on);
    this.#composer.setReadAloud(on);
    if (changed) this.#onReadAloudChanged?.(on);
  }

  /** Once per chat, after the options sheet has opened: the check would hold up its first frames. */
  #checkVoiceSoon(): void {
    if (this.#voiceChecked) return;
    this.#voiceChecked = true;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, VOICE_CHECK_DELAY_MS, () => {
      void this.#restoreReadAloud(false);
      return GLib.SOURCE_REMOVE;
    });
  }

  /**
   * Say whether the voice is usable (an insensitive toggle with the reason otherwise) and restore the
   * remembered choice — **only when the voice is already there**; a start never downloads.
   */
  async #restoreReadAloud(wanted: boolean): Promise<void> {
    const gate = this.#voice;
    if (!gate) return;
    this.#voiceChecked = true;
    const availability = await gate.refresh();
    this.#composer.setReadAloudUnavailable(
      availability.kind === 'unavailable' && availability.reason !== '' ? availability.reason : null,
    );
    if (wanted && availability.kind === 'ready') this.#applyReadAloud(true);
  }

  /**
   * Esc silences the voice.
   *
   * **On `LotsmanChat` itself and in the CAPTURE phase**, because the key has to work wherever the
   * focus is in the conversation — in the entry, on a tool card, on the Send disc — and a controller
   * on the composer would only answer for one of them. Capture is what gets it before a child, which
   * at the bubble phase would already have been the entry.
   *
   * **`EVENT_PROPAGATE`, never `EVENT_STOP`.** Esc is the toolkit's own key for closing a dialog, and
   * this widget raises three of them (approval, failure, login). Swallowing it would make a modal
   * un-dismissable by keyboard whenever a voice happened to be on — a trap that no screenshot shows.
   * So this is a *side effect* on the way past, not a handler.
   *
   * Guarded on `enabled` rather than on "is something playing": `ReadAloud.stop` is the one that
   * knows whether there is a queue, and `speaking` is false for an utterance that is merely pending.
   */
  #escapeToStop(): Gtk.EventControllerKey {
    const controller = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    controller.connect('key-pressed', (_controller, keyval) => {
      if (keyval === Gdk.KEY_Escape) this.#onEscape();
      return Gdk.EVENT_PROPAGATE;
    });
    return controller;
  }

  /**
   * One Esc, four meanings (`EscapeArbiter`, ADR 0010): stop the speech only; arm the cancel and show
   * the hint; cancel the turn on the second press (the queue then continues); end the conversation.
   * Dictation in progress is dropped first, as before.
   */
  #onEscape(): void {
    // The command suggestions are the nearest thing Esc can close; then it means nothing more.
    if (this.#composer.dismissCommands()) return;
    this.#dictationKeyHeld = false;
    const wasRecording = this.#dictation?.state.kind === 'recording';
    this.#dictation?.cancel();
    if (wasRecording) return;
    const action = this.#escape.press({
      speaking: this.#readAloud?.speaking === true || this.#handsFree?.state.kind === 'speaking',
      turn: this.#agent.snapshot.state,
      conversation: this.#handsFree?.active === true,
    });
    switch (action) {
      case 'stop-speech':
        this.#readAloud?.stop();
        this.#handsFree?.interruptSpeech();
        return;
      case 'arm':
        this.#setHint(_('Press Esc again to cancel'));
        if (this.#hintTimer) GLib.source_remove(this.#hintTimer);
        this.#hintTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ESCAPE_ARM_MS, () => {
          this.#hintTimer = 0;
          this.#clearHint();
          return GLib.SOURCE_REMOVE;
        });
        return;
      case 'cancel-turn':
        this.#clearHint();
        // Idle callback: the cancel moves the state, and this runs inside a key event.
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          this.stop();
          return GLib.SOURCE_REMOVE;
        });
        return;
      case 'end-conversation':
        this.#handsFree?.stop('cancelled');
        return;
      case 'none':
        if (this.#talk?.shown === 'talk') this.#talk.view.setTyping(false);
        return;
    }
  }

  #clearHint(): void {
    this.#escape.disarm();
    if (this.#hintTimer) {
      GLib.source_remove(this.#hintTimer);
      this.#hintTimer = 0;
    }
    this.#setHint('');
  }

  /** A line under the bar that goes away by itself. */
  #briefHint(text: string, ms = 3000): void {
    this.#setHint(text);
    if (this.#briefHintTimer) GLib.source_remove(this.#briefHintTimer);
    this.#briefHintTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      this.#briefHintTimer = 0;
      this.#setHint('');
      return GLib.SOURCE_REMOVE;
    });
  }

  /** A press on the microphone: install the model it asked for, else start recording. */
  #dictationDown(): void {
    const ptt = this.#dictation;
    if (!ptt) return;
    // A press while the download runs records nothing; `press` notes that, and the release says it.
    if (ptt.availability.kind === 'needs-model' && ptt.state.kind !== 'installing') void ptt.install();
    else ptt.press();
  }

  /**
   * The power-key hold, down (`HoldGesture`, core). Same as F9 down, with two differences: it waits for
   * the engine's first answer, since a hold can arrive before the window has asked, and it never starts a
   * model download. `stillHeld` is asked after the wait, so a hold released meanwhile records nothing.
   */
  async holdPress(stillHeld: () => boolean): Promise<void> {
    const ptt = this.#dictation;
    if (!ptt) return;
    if (ptt.availability.kind !== 'ready') await ptt.refresh();
    if (stillHeld()) ptt.press();
  }

  /** The hold, up: like F9 up. The text is queued or goes into the entry, as for the button. */
  holdRelease(): void {
    void this.#dictation?.release();
  }

  /** The hold given up: like Esc. */
  holdCancel(): void {
    this.#dictation?.cancel();
  }

  /** Whether a tap on the microphone enters hands-free. */
  get handsFreeOffered(): boolean {
    return this.#handsFree !== null;
  }

  /**
   * The one switch behind `app.listen`, the mic tap and a later hardware key. `goesOn`: a conversation moves
   * here from another chat, so there is nothing to ask before it.
   */
  toggleListening(goesOn = false): void {
    if (!this.#handsFree) return;
    // A recording from a hold is not a conversation: drop it before the mode takes the microphone.
    this.#dictation?.cancel();
    if (this.#talkModel?.asking) {
      this.#talkModel.notNow();
      return;
    }
    if (!this.#handsFree.active) {
      // The agent starts while the person reads or speaks: about two seconds the first words need not wait for.
      // An older host does not know it, and what fails is the prompt's to tell.
      if (!this.#unavailable) this.#agent.warmUp().catch(() => undefined);
      const offer = goesOn || this.#unavailable ? null : (this.#talkModel?.offer() ?? null);
      if (offer) {
        void this.#talkModel!.ask(offer).then((goes) => {
          if (goes && this.#handsFree?.active === false) this.#listen(this.#handsFree);
        });
        return;
      }
    }
    this.#listen(this.#handsFree);
  }

  #listen(handsFree: HandsFree): void {
    try {
      this.#switchListening(handsFree);
    } finally {
      // And push to talk's model with it: a conversation has one of its own, and both together are
      // about 1.3 GB on a phone. After the switch, because freeing it must not delay the tap's answer.
      this.#dictation?.unload();
    }
  }

  #switchListening(handsFree: HandsFree): void {
    if (handsFree.state.kind === 'speaking') {
      // A tap while Lotsman speaks: silence the voice and listen at once; what is said is queued.
      this.#readAloud?.stop();
      handsFree.interruptSpeech();
      return;
    }
    if (handsFree.active || !this.#voice || !this.#readAloud || this.#readAloud.muted) {
      handsFree.toggle();
      return;
    }
    // **The mode reacts to the tap at once; the voice is confirmed after.** Gating the toggle on
    // `ensure()` made the button wait on the availability check before showing anything. A missing
    // voice still answers in text — the notice below, once, never holds up the mic's own feedback.
    handsFree.toggle();
    void this.#voice.ensure().then((ready) => {
      if (!ready) this.#onNotice(_('The answers will not be spoken: there is no voice on this computer.'));
    });
  }

  /**
   * Render push to talk and hands-free from their own state, independently: each is offered, or not,
   * on its own (`#dictation`/`#handsFree` are two separate `null`-able fields), and a host can offer
   * either without the other. **No single blended "mic" view any more** — that is what made hands-free
   * unreachable on a host without push to talk (`#renderDictation` used to return before rendering
   * anything, on `!this.#dictation` alone).
   */
  #renderDictation(): void {
    if (this.#dictation) {
      this.#composer.setMic(micView({ dictation: this.#dictation.state }));
      const recorded = this.#recordingSince
        ? (GLib.get_monotonic_time() - this.#recordingSince) / 1_000_000
        : undefined;
      this.#composer.setDictation(
        dictationView(
          this.#dictation.state,
          this.#dictation.availability,
          recorded,
          this.#dictation.service ?? null,
        ),
      );
    }
    if (this.#handsFree) {
      const handsState = this.#handsFree.state;
      this.#composer.setHandsFree(handsFreeView(handsState, this.textOnly));
      this.#composer.setConversation(
        conversationView(handsState, turnRunning(this.#agent.snapshot.state), this.#handsFree.service),
      );
      this.#renderTalkModel();
    }
    this.#talk?.render();
  }

  /**
   * The recording's clock under the entry: started with the recording, redrawn twice a second so the
   * seconds never skip, stopped the moment the recording ends by any road.
   */
  #clockRecording(on: boolean): void {
    if (on === (this.#recordingSince !== 0)) return;
    if (this.#recordingTick) GLib.source_remove(this.#recordingTick);
    this.#recordingTick = 0;
    this.#recordingSince = on ? GLib.get_monotonic_time() : 0;
    if (!on) return;
    this.#recordingTick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
      this.#renderDictation();
      return GLib.SOURCE_CONTINUE;
    });
  }

  /**
   * Hold F9 to talk, Esc to cancel. Capture phase on the chat like `#escapeToStop`, so it works from the
   * entry; F9 is bound nowhere else in the app (Ctrl+N and Ctrl+, are). Key repeat re-sends the press
   * while held, hence the flag. Esc propagates, so it still closes dialogs.
   */
  #dictationKeys(): Gtk.EventControllerKey {
    const controller = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    controller.connect('key-pressed', (_c, keyval) => {
      if (keyval === Gdk.KEY_F9) {
        if (!this.#dictationKeyHeld) {
          this.#dictationKeyHeld = true;
          this.#dictationDown();
        }
        return Gdk.EVENT_STOP;
      }
      return Gdk.EVENT_PROPAGATE;
    });
    controller.connect('key-released', (_c, keyval) => {
      if (keyval !== Gdk.KEY_F9) return;
      this.#dictationKeyHeld = false;
      void this.#dictation?.release();
    });
    return controller;
  }

  /**
   * End the running turn, as Stop does and whatever the button shows; what is queued goes out after it.
   * For Escape and for a host that cancels on someone's behalf.
   */
  stop(): void {
    if (turnRunning(this.#agent.snapshot.state)) this.#cancelTurn();
  }

  /** Press the composer's button while a turn runs, Stop or Send now, as a pointer does. For hooks and probes. */
  pressAction(): void {
    this.#composer.stop();
  }

  /** What the composer's one button shows right now, for the headless probe. */
  get composerAction(): BarAction | null {
    return this.#composer.action;
  }

  /** The running turn's sentence under the newest bubble, for the headless probe; `''` while none. */
  get turnNote(): string {
    return this.#transcript.turnNote;
  }

  /** Name an ending nobody chose, before the dialog goes down. See `AgentSession.dismissPermission`. */
  dismissPermission(reason: NotAnsweredReason): void {
    this.#agent.dismissPermission(reason);
  }

  /** Take the permission dialog down. Call `dismissPermission` first, so the reason is on the record. */
  closePermission(): void {
    this.#permissions.close();
  }

  /** Take the failure dialog down. */
  closeFailure(): void {
    this.#failures.close();
    // The limit banner is a failure's notice too: its own Close, the same as a person's click.
    if (this._limitNotice.visible) this._limitDismiss.emit('clicked');
  }

  /** Take the login dialog down. */
  closeLogin(): void {
    this.#login.close();
  }

  /**
   * Press the failure dialog's "Choose another model", for a host's own hook. `false` when the dialog
   * is not up or carries no such response — a state a screenshot has to be recognisable in.
   */
  chooseModelInDialog(): boolean {
    if (this._limitNotice.visible) {
      if (!this._limitChooseModel.visible) return false;
      this._limitChooseModel.emit('clicked');
      return true;
    }
    return this.#failures.chooseModel();
  }

  /** Whether a failure is on screen: its dialog, or the limit banner (`core/limit-notice.ts`). */
  get failureShown(): boolean {
    return this.#shownFailure !== null || this._limitNotice.visible;
  }

  /** Whether the agent reported a model option at all. */
  hasModelControl(): boolean {
    return this.#config.hasModelControl();
  }

  /** Put a fixture question through the real gate. `AgentSession.stagePermissionRequest`. */
  stagePermissionRequest(): Promise<Awaited<ReturnType<AgentSession['stagePermissionRequest']>>> {
    return this.#agent.stagePermissionRequest();
  }

  /**
   * Ask the person in the transcript and run `run` only after a yes (`AgentSession.confirm`).
   * Fails closed: with no session to show the card in, nothing runs.
   */
  confirm<T>(action: ConfirmationAction, run: () => T | Promise<T>): Promise<ConfirmedRun<T>> {
    return this.#agent.confirm(action, run);
  }

  /** Whether a confirmation card can be put up yet. `AgentSession.confirmationReady`. */
  get confirmationReady(): boolean {
    return this.#agent.confirmationReady;
  }

  /** Put a fixture confirmation through the real `confirm`. `AgentSession.stageConfirmation`. */
  stageConfirmation(action: ConfirmationAction): ReturnType<AgentSession['stageConfirmation']> {
    return this.#agent.stageConfirmation(action);
  }

  /** The id of the confirmation card open in this chat, or `null`: what a device's answer settles. */
  pendingConfirmationId(): string | null {
    return this.#agent.confirmations.pendingIn(WINDOW_SCOPE)?.id ?? null;
  }

  /** Answer or expire a staged confirmation the way a click or a new message would. */
  settleConfirmation(id: string, how: 'approved' | 'declined' | 'expired'): void {
    const book = this.#agent.confirmations;
    if (how === 'expired') book.expire(id, 'new-message');
    else book.answer(id, how === 'approved');
  }

  /** Set a config option through the real path, starting the agent if there is none. */
  stageConfigOption(controlId: string, value: string, prompt?: string): Promise<void> {
    return this.#agent.stageConfigOption(controlId, value, prompt);
  }

  /**
   * Whether this chat is the one on screen, for a host that shows several (ADR 0015). A hidden chat
   * keeps its turn running but does not speak, listen or raise a failure dialog; shown again, it puts
   * up a failure it held back.
   */
  setForeground(on: boolean): void {
    if (this.#background === !on) return;
    this.#background = !on;
    this.#transcript.setShown(on && this.#talk?.shown !== 'talk');
    if (on) {
      this.#showFailure(this.#agent.snapshot);
      this.#renderLimitNotice();
      return;
    }
    this.#talkModel?.close();
    this.#readAloud?.stop();
    this.#dictation?.cancel();
    this.#handsFree?.stop('cancelled');
    this.#clearHint();
  }

  /**
   * A failure dialog this chat held back while hidden: it is shown on `setForeground(true)`, so a host must
   * not drop the chat before then. A banner is no reason: the record holds it (`noticeOnRecord`).
   */
  get failureUnseen(): boolean {
    return this.#background && failureToShow(this.#agent.snapshot.attachment, this.#shownFailure) !== null;
  }

  /** Messages queued behind the running turn. */
  get queued(): number {
    return this.#queue.size;
  }

  /** A permission, question or confirmation waits for the person. */
  get awaitingPerson(): boolean {
    // `permissionWaiting` too: a background subagent asks after its turn answered, when the turn state
    // is idle and says nothing about the card on screen (ADR 0016).
    return (
      this.#agent.snapshot.state === 'waiting-for-you' ||
      this.#agent.permissionWaiting ||
      this.#agent.confirmations.pending().length > 0 ||
      this.#asks.open > 0
    );
  }

  /** What it asks the person, in one line, for the record a restart reads (ADR 0045); `null` for nothing. */
  get waitingQuestion(): string | null {
    const ask = this.#asks.first;
    const [confirmation] = this.#agent.confirmations.pending();
    // An older host sends no `waitingQuestion`; its viewer then knows none.
    return (
      this.#agent.waitingQuestion ??
      (ask ? questionLine([ask.question]) : null) ??
      (confirmation ? questionLine([confirmation.action.summary]) : null)
    );
  }

  /** End the agent and what it runs in the background; the conversation stays, the next message starts one. */
  endAgent(): Promise<boolean> {
    return this.#agent.restartAgent();
  }

  /** What still runs in the background, as the strip names it. */
  get runningTasks(): readonly string[] {
    return this.#runningTasks;
  }

  /** Background jobs or subagents of this chat's agent still run; see `AgentSession.tasksRunning`. */
  get tasksRunning(): boolean {
    return this.#agent.tasksRunning;
  }

  /** Whether the gate has been asked anything at all. */
  get permissionAsked(): boolean {
    return this.#agent.permissionAsked;
  }

  get turnRunning(): boolean {
    return this.#agent.turnRunning;
  }

  /** The session of the running turn, or `null`; see `AgentSession.turnSessionId`. */
  get turnSessionId(): string | null {
    return this.#agent.turnSessionId;
  }

  get agentRunning(): boolean {
    return this.#agent.agentRunning;
  }

  /** The agent's options as it last reported them, raw; `null` before it said. */
  get configOptions(): AgentSession['configOptions'] {
    return this.#agent.configOptions;
  }

  get snapshot(): AgentSnapshot {
    return this.#agent.snapshot;
  }

  /** Lines from the agent drawn so far — not the person's own. A mid-turn hook waits for one. */
  get streamed(): number {
    return this.#streamed;
  }

  /** A session is open, or a new chat is waiting for its first prompt — either way a prompt has somewhere to go. */
  get hasChat(): boolean {
    return this.#openRecord !== null || this.#agent.snapshot.startsConversation;
  }

  /** The session on screen, or `null` while none is. */
  get openSessionId(): string | null {
    return this.#openRecord?.id ?? null;
  }

  /** Whether the open session is a subagent that its agent runs: it has no turn, no queue and no agent here. */
  get isSubagent(): boolean {
    return this.#isSubagent;
  }

  /** The sessions of the subagents that work in this chat now. */
  get runningSubagents(): readonly string[] {
    return this.#runningSubagents;
  }

  /** Why no prompt can be sent at all, or `undefined`. `LotsmanChatOptions.noAgent`'s own sentence. */
  get sendReason(): string | undefined {
    return this.#unavailable;
  }

  /**
   * Make this chat read-only with `reason` (a session another device took over), or give it back its
   * composer with `undefined`. The transcript stays; the composer says why it cannot send.
   */
  setSendReason(reason: string | undefined): void {
    if (this.#offReason === reason) return;
    this.#offReason = reason;
    // What waited to be sent was meant for a session that is no longer this chat's to speak to.
    if (reason !== undefined) this.#queue.clear();
    this.#onSnapshot(this.#agent.snapshot);
  }

  /**
   * End the agent: cancel the turn, wait, terminate.
   *
   * **The order is not interchangeable.** Cancelling first gives the agent the chance to answer
   * `cancelled` and flush; terminating first would SIGTERM it out of the turn it is in the middle of,
   * which is the one ordering that loses work. The spawn-time closer runs afterwards as the backstop
   * for a process that existed while nothing had awaited a turn — `AcpClient.close` and
   * `StdioChannel.terminate` are both idempotent, so a second call costs nothing.
   */
  async shutdown(): Promise<void> {
    this.#leavePages();
    this.#talkModel?.close();
    // First, and not awaited: a voice outlives the widget that started it — the engine is the
    // host's — so a chat torn down mid-sentence would otherwise keep talking with nothing on screen.
    this.#readAloud?.stop();
    this.#logUnsentImages();
    // A Send held for a picture still being read does not go out into an agent that is stopping.
    this.#composer.cancelPaste();
    this.#spoken.dispose();
    this.#sendNow.dispose();
    if (this.#briefHintTimer) GLib.source_remove(this.#briefHintTimer);
    this.#briefHintTimer = 0;
    if (this.#limitTimer) GLib.source_remove(this.#limitTimer);
    this.#limitTimer = 0;
    this.#silenceEnded = true;
    if (this.#silenceTimer) GLib.source_remove(this.#silenceTimer);
    this.#silenceTimer = 0;
    this.#dictation?.cancel();
    this.#dictation?.unload();
    this.#handsFree?.stop('cancelled');
    this.#probeAbort.abort();
    await this.#probe;
    await this.#agent.shutdown();
    this.#agentClose?.();
    this.#usage.dispose();
    this.#talk?.dispose();
  }

  /**
   * Let go of the widgets, after `shutdown` and once this chat is out of the window: without it, a chat stays in
   * memory with its transcript for as long as the process runs (`release.ts`). Nothing works on it afterwards.
   */
  release(): void {
    this.#transcript.release();
    releaseWidgets(this);
  }
}

/** Why the composer's button would not send now, or `undefined`. */
function notSendable({ action, buttonEnabled, reason }: ComposerView): string | undefined {
  return action === 'send' && !buttonEnabled ? reason : undefined;
}

/**
 * The composer's render inputs from a snapshot.
 *
 * **A function rather than an object literal at the call site**, because it is the *only* place that
 * knows `AgentSnapshot` and `ComposerInput` are two views of one thing: `agentStatus` turns the
 * attachment into the two fields the composer needs, and `composerView` turns those into a button.
 * Assembled inline, the join between the two core modules would be a second implementation of it.
 */
function composerInput(snapshot: AgentSnapshot, unavailable?: string): ComposerInput {
  return {
    ...(unavailable ? { unavailable } : {}),
    state: snapshot.state,
    agent: agentStatus(snapshot.attachment),
    sessionId: snapshot.sessionId,
    startsConversation: snapshot.startsConversation,
    // `null` for every host that set no `modelPolicy`, so this changes nothing for lotsman's own window.
    modelBlock: snapshot.modelBlock,
    ...(snapshot.subagent ? { subagent: snapshot.subagent } : {}),
  };
}

GObject.registerClass(
  {
    GTypeName: LotsmanChat.GTypeName,
    Template,
    // **The ids `chat.blp` declares, written out.** The generated `chat.d.blp.ts` sidecar names
    // them too, but nothing in this repo imports a `.blp` by name: `tsc` would need
    // `allowArbitraryExtensions` to resolve a sidecar at all, and without it the ambient
    // `declare module '*.blp'` answers first with a default-only module (TS2614). So this is the
    // shape `PermissionBody` already uses in `permission-dialog.ts` and the one `window.ts` uses for
    // the shell — one convention for every template here, with the `declare readonly _x` fields
    // above as the typed half.
    InternalChildren: [
      'stack',
      'closedHost',
      'checkingHost',
      'noAgentHost',
      'transcriptHost',
      'usageHost',
      'composerHost',
      'newChatCardHost',
      'freeModelNotice',
      'freeModelLabel',
      'freeModelConnect',
      'freeModelDismiss',
      'talkModelNotice',
      'talkModelLabel',
      'talkModelBack',
      'talkModelDismiss',
      'limitNotice',
      'limitHeading',
      'limitBody',
      'limitAccountNote',
      'limitAccount',
      'limitAccountLabel',
      'limitConnect',
      'limitChooseModel',
      'limitDismiss',
      'folderNotice',
      'folderHeading',
      'folderBody',
      'folderProblem',
      'folderCreate',
      'folderChoose',
      'folderWithout',
      'steerNotice',
      'steerLabel',
      'steerStop',
      'writeToParent',
      'setupNotice',
      'setupCommand',
      'setupStart',
      'adapterNotice',
      'adapterHeading',
      'adapterBody',
      'adapterRestart',
      'compactionNotice',
      'compactionSpinner',
      'compactionFailed',
      'compactionLabel',
    ],
  },
  LotsmanChat,
);
