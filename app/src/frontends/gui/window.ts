/**
 * The window: the app around a conversation, and the wiring between the shell and `LotsmanChat`.
 *
 * **The tree is in `window.blp`; this file is what happens to it.** Every pane, header bar and
 * status page that does not depend on a running agent is declared once, in the template, and read
 * back here as an internal child. What stays in TypeScript is the session list — whose content is a
 * running agent's — the chat widget, and every decision the window makes about the two.
 *
 * **The conversation is no longer this file's.** `@lotsman/widget`'s `LotsmanChat` owns the
 * transcript, the composer, the config row, the three dialogs and the agent behind them;
 * `docs/adr/0001-lotsman-as-an-embeddable-widget.md` draws the line and this window is now one host
 * among possible others. What is left here is what names *lotsman*: the sidebar and its list, the
 * primary menu, Preferences, the privacy banner, the window's own actions and the dev hooks that
 * photograph them. Every one of those reaches the conversation through the widget's own methods
 * rather than around them, which is the same rule the hooks already followed for the composer.
 *
 * **This file decides nothing.** Every question it answers — may Send be pressed, what does the
 * status line say, where does the scroll go — is answered by `@lotsman/core`, and the window's job is
 * to pass the answer to a widget and to hand the widget's events back.
 *
 * **Two panes, two header bars, and that is not the thing being avoided.** An
 * `Adw.NavigationSplitView` gives each pane its own `Adw.HeaderBar`. The reference apps this surface
 * is being compared against get minimalism wrong in a different way
 * — Alpaca stacks two header rows of four icons each, LibreChat adds an icon rail *next to* a text
 * sidebar. The rule this window follows is not "fewer controls" but "no control that points at
 * nothing": every element is here because something in the kernel produced it.
 *
 * **The shell is declared here rather than taken from `createNavShell`.** That is a real decision with
 * a measured reason, not a preference: the packaged shell takes a `readonly NavItem[]` and hands
 * back a plain `Gtk.Stack` with no `Gtk.ListBox` in it, so the list cannot grow when a session
 * arrives, has no handle for `Gtk.ListBox`'s `set_header_func` (which is how "Today" / "Yesterday"
 * groups work), and has no bottom bar — and the composer *has to* be in a bottom bar, because it is
 * the one control that belongs under the conversation rather than in it. The breakpoint is copied
 * from it verbatim.
 *
 * The gap is upstream, and the honest move is both: build the shell lotsman needs, and file the
 * feature request — https://github.com/gjsify/gjsify/issues/1911. A slice is not hostage to somebody
 * else's release train, and a workaround that ossifies is worse than a small local one that is
 * honestly labelled.
 *
 * **The vertical line between the two panes is wanted. Do not "fix" it.** It is
 * `AdwNavigationSplitView`'s own separator — `strings libadwaita-1.so.0` names
 * `adw-navigation-split-view.c` and `adw_flap_set_separator` — and it runs the full window height,
 * header row included. That looked wrong until the pixels said why: the header bars are transparent
 * by design (libadwaita >= 1.4), so one pane is one surface from top to bottom. The two panes really
 * are two surfaces, and the hairline is what says so. A tonal step alone reads as a rendering seam;
 * the line reads as structure — the better of the two.
 *
 * The pane shape decides how that line looks, and this file once claimed the opposite — that a bare
 * `Adw.HeaderBar` in a `Gtk.Box` and an `Adw.ToolbarView` top bar render pixel-identical. They do
 * not, and `scripts/probes/headerbar-ab.mjs` is where the numbers come from; it renders both shapes
 * and prints columns 255–263 at four heights, dark style, GTK 4.22.5 / libadwaita 1.9.3:
 *
 * - At y=20 and again below the header row, both shapes give the sidebar pane (46,46,50) and the
 *   content pane (34,34,38) — two surfaces, and that is the whole reason the separator is wanted.
 * - Shape A, the bare header bar: the header row is a surface of its own and a (77,77,81) column
 *   sits at x=260, and at y=46 a (29,29,34) border runs across it with (63,63,67) at x=260.
 * - Below that, at y >= 47, both shapes show one unbroken (29,29,34) column at x=259.
 *
 * So `ToolbarView` is the shape, and the template says so where the shape is. There is no public
 * property on `AdwNavigationSplitView` to hide the separator at all — only `collapsed`, `content`,
 * `min_/max_sidebar_width`.
 *
 * **One `LotsmanChat` per live conversation, each with its own agent (ADR 0015).** Switching shows
 * another chat in `#stack` and never cancels a turn; the one that is not on screen keeps running and
 * its sidebar row says so. A hidden chat with nothing running, asked or queued is shut down
 * (`chat-pool.ts` decides which), so clicking through thirty sessions still leaves at most the
 * running ones and the visible one alive. Everything the window does with "the chat" goes to the
 * visible one; only the close path speaks to all of them.
 */

import { refreshedList, type OwnSessions } from '../../core/own-sessions.ts';
import { REMOTE_SEEN_MS, inSight, remoteDue, type RemoteView } from '../../core/remote-pace.ts';
import { keepListedRecord, nestTree } from '../../core/session-groups.ts';
import { rowMatches, searchWords, untouchedSince } from '../../core/session-archive.ts';
import { ShelfActions } from '../../core/shelf-actions.ts';
import { TranscriptSearch } from '../../core/transcript-search.ts';
import { descendantsOf } from '../../core/tree-collapse.ts';
import type { AgentCallLimits } from '../../core/agent-calls.ts';
import { _, _n, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
// The no-agent page's widgets are the template's; the one `Gtk` this file builds is the stack that
// holds the chats and the two idle pages.
import Gtk from '@girs/gtk-4.0';
import { hostname } from 'node:os';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  archivedIds,
  agentRefOf,
  childrenOf,
  isAgentChild,
  isMoved,
  forList,
  labelOf,
  listedOf,
  needsNaming,
  withAccount,
  type AgentRef,
  type AgentSource,
  type SessionRecord,
  type TranscriptEntry,
  type SessionHead,
} from '@lotsman/session';

import {
  PERSON_NEEDED_OFF,
  CommandMemory,
  displayCwd,
  LimitMemory,
  limitNoticeDue,
  noticeOnRecord,
  loginUnavailableReason,
  windowCanSignIn,
  parseConfigOptionSpec,
  type AccountChoice,
  type AdapterOffer,
  type AgentCommand,
  type ConfirmationAction,
  type ConversationEngine,
  type AgentLook,
  type AgentSetup,
  type EmptyStateView,
  OWN_MCP_AGENTS,
  ownMcpMark,
  type McpOffer,
  type McpServer,
  type ModelPolicy,
  type NewChatAgent,
  type NewChatAgents,
  type NewSessionMemory,
  type NewSessionSpec,
  EMPTY_NEW_SESSION_MEMORY,
  rememberNewSession,
  type NoticeView,
  type ResolveAgent,
  type SkillTask,
  type AgentSessionOptions,
  type HostedSession,
  type PageDesk,
  type SessionService,
  type ChatBackendFactory,
  type LiveEntry,
  MEMORY_FINE,
  type MemoryWatchState,
  diskNotice,
  type LowDisk,
  liveActivity,
  parseOrigin,
  PERSON_LINE,
  type Naming,
  agentKey,
  agentsNow,
  agentLabel,
  findNewChatAgent,
  TICKET_MS,
  noWindow,
  stateAgentOf,
  type DeviceRight,
  type OfferAnswer,
  type OfferOutcome,
  type OfferSource,
  type SessionOffer,
  type TakeOverRequest,
  type TakeOverResult,
  type TakeOverTarget,
  type TranscriptHistory,
  folderFixedText,
  folderGone,
  isLinkedWorktree,
  folderTitle,
  parseArchivedFolder,
  type ArchivedFolderView,
  type ShelfOp,
  encodeTarget,
  nameSession,
  type SessionToName,
  HOST_YES,
  controlFor,
  projectConfigOptions,
  resolveOffered,
} from '@lotsman/core';
import {
  modelInUse,
  type ConfigCache,
  type HoldGesture,
  type ListenSwitch,
  type Patience,
  type PermissionMode,
  type PermissionQuestion,
  type PersonAsk,
  type QuestionTarget,
  routeTarget,
  type WindowQuestions,
  unsentImagesLine,
} from '@lotsman/core';
import {
  FirstRun,
  keyboardInsetFor,
  LotsmanChat,
  type LotsmanChatOptions,
  type KeyboardInset,
  type ScrollAreaOptions,
  type SpeechEngine,
  type VoiceSetup,
  type McpDefaultsKeeper,
  type StartFolderKeeper,
  type OwnFolderHost,
  type QuestionElsewhere,
  type ChatFace,
  type TalkViewOptions,
} from '@lotsman/widget';
import {
  APP_ID,
  APP_NAME,
  COLLAPSE_WIDTH_PX,
  WINDOW_HEIGHT,
  WINDOW_MIN_WIDTH_PX,
  WINDOW_WIDTH,
} from './constants.ts';
import { noConversation, type AppDictation } from './dictation-hook.ts';
import type { LotsmanHooks } from './hooks.ts';
import { notRunText, runAction } from '../cli/task-commands.ts';
import { MemoryAgent, type MemoryAgentPorts } from '../../core/memory-agent.ts';
import { memoryNotice, type TitleOf } from '../../core/memory-notice.ts';
import { processorNotice } from '../../core/processor-notice.ts';
import { moveOthersConfirmation } from '../../core/account-state.ts';
import { ContinuationQueue } from '../../core/continuation-queue.ts';
import { roomForSession } from '../../core/memory-watch.ts';
import { usedLately, type SessionFolder } from '../../core/worktree-desk.ts';
import type { McpRequest } from '../../core/mcp-inbox.ts';
import type { RequestHost, RunRequestHost } from './run-requests.ts';
import { deskHost } from '../../core/desk-host.ts';
import { listenPaths } from '../../core/paths.ts';
import { quotaStore } from '../../core/quota.ts';
import { ChatPool, type ChatFacts, type RowActivity } from './chat-pool.ts';
import {
  beginIn,
  ContinueSessions,
  stopAllConfirmation,
  type ContinuePorts,
} from '../../core/continue-sessions.ts';
import { withoutMessages } from '../../core/continuation-text.ts';
import {
  DEFAULT_QUIET_HOURS,
  maySpeakUp,
  noticeText,
  QUICK_TALK_CONTEXT,
  VOICE_NOTICES_CONTEXT,
  VoiceNotices,
  type QuietHours,
  type VoiceNotice,
} from '../../core/voice-notices.ts';
import { pageSessions } from '../../core/page-sessions.ts';
import { knownFolder, speakStart } from '../../core/spoken-start.ts';
import { otherWays } from './other-ways.ts';
import { PageList } from './page-list.ts';
import { buildStartCard } from './start-card.ts';
import { DiedAtWork } from '../../core/died-at-work.ts';
import type { HandedOver, HostWatcher } from '../../core/host-relink.ts';
import {
  AGENT_GONE_GRACE_MS,
  agentDied,
  type DeskState,
  type Interruption,
  type LiveWork,
} from '../../core/interrupted.ts';
import { ArchivedFolderLine } from './archived-folder-line.ts';
import { button, Card, ContinueStrip } from './continue-strip.ts';
import { agedText } from '../../core/shelf-words.ts';
import {
  restartLotsman,
  serveSelfControl,
  type SelfControlHost,
  type SelfControlSurface,
  recordUnfinished,
  type Unfinished,
} from './self-control-host.ts';
import {
  agentModeOf,
  MAIN_SESSION_ROLE,
  mainSessionCwd,
  mintMainToken,
  noticeDelivery,
  readMainPins,
  withMainToken,
  withSessionToken,
  writeMainPin,
} from '../../core/main-session.ts';
import { SHOW_TOOL } from '../../core/own-mcp.ts';
import {
  carryOverContext,
  resetConfirmation,
  resetDue,
  resetSlot,
  resetSpec,
  type ResetSlot,
} from '../../core/session-reset.ts';
import { endAgentConfirmation } from '../../core/end-agent.ts';
import { restartAgent, restartConfirmation, restartProblem } from '../../core/restart-agent.ts';
import {
  DEFAULT_MAIN_SESSION_KEY,
  type MainSessionSettings,
  type SessionToolsScope,
  type Settings,
} from '../../core/settings.ts';
import { COPY_CARD_MS, type CopyCard, type CopyYes } from '../../core/settings-copy-desk.ts';
import {
  isDeskNotice,
  mainSessionLimits,
  SessionDesk,
  type DeskDevice,
  type LiveSession,
  type SessionHost,
} from '../../core/session-desk.ts';
import { APP_VERSION } from './constants.ts';
import { PreferencesDialog, type PreferencesActions } from './preferences.ts';
import type { ProgramUpdates } from './program-updates.ts';
import type { PrielKit } from './priel.ts';
import { RemoteQuestionStrip, type RemoteQuestionHost } from './remote-questions.ts';
import { RemoteSessionsPane, type RemoteSessionsHost } from './remote-sessions.ts';
import { RemotePages } from '../../core/remote-pages.ts';
import { isRemoteKey, RemoteRows, remoteKey, type RemoteOrigin } from '../../core/remote-rows.ts';
import { NEW_CHAT, UnsentDrafts } from '../../core/unsent-store.ts';
import { remoteRowActionsOf } from './row-actions.ts';
import { fileAgentState, unfileAgentState, type AgentStateRoots } from '../../core/agent-state-files.ts';
import { takeOverTarget } from '../../core/take-over-target.ts';
import { OfferGate, answerOffer, moveTargets } from '../../core/session-offer.ts';
import {
  askFolderAllowed,
  askServersAllowed,
  askMoveAway,
  askMoveTarget,
  askOffered,
  askTakeOver,
  chooseLocalFolder,
  showMoving,
} from './take-over-dialogs.ts';
import type { DeviceLooks } from '../../core/device-looks.ts';
import type { FolderUser } from '../../core/folder-keeper.ts';
import { deviceChoices, type DeviceChoice } from '../../core/device-choice.ts';
import { askForCopy } from './copy-dialogs.ts';
import { doNotDisturb } from './do-not-disturb.ts';
import { watchScreenLock, type ScreenLock } from './screen-lock.ts';
import { isPictureName, type FileInbox } from '../../core/file-inbox.ts';
import { showDiskUse, type DiskHost } from './disk-page.ts';
import { showMemoryUse, type MemoryUseHost } from './memory-page.ts';
import { showProcessorUse, type ProcessorHost } from './processor-page.ts';
import { showReceivedFiles } from './received-files.ts';
import { showDeleteDialog, showDeleteLeftovers } from './delete-dialog.ts';
import { showTidyDialog } from './tidy-dialog.ts';
import { showRenameDialog } from './rename-dialog.ts';
import { showFolderDialog } from './folder-dialog.ts';
import { folderChoices } from '../../core/folder-choices.ts';
import { showResetDialog, showRestartProblem } from './reset-dialog.ts';
import { SessionLists } from './session-lists.ts';
import Template from './window.blp';

/** What a chat takes to speak and listen (`#voiceOptions`). */
type VoiceOptions = Pick<
  LotsmanChatOptions,
  | 'speech'
  | 'speechSetup'
  | 'speechUnavailable'
  | 'readAloud'
  | 'onReadAloud'
  | 'dictation'
  | 'dictationAutoSend'
  | 'onDictationAutoSend'
  | 'conversation'
>;

/**
 * How often `LOTSMAN_APP_PERMISSION` reconsiders, and how long it waits for a real request before it
 * stages one of its own.
 *
 * **A poll, not a single timeout, because "has a real request arrived yet" is not knowable in
 * advance.** The agent's own question lands somewhere after the prompt goes out, and where depends on
 * the agent: against the stand-in it is `LOTSMAN_STANDIN_DELAY_MS × (chunks + the opening beats)` — over
 * three seconds at the defaults, and longer the moment somebody sets `LOTSMAN_STANDIN_DELAY_MS=900`. A
 * fixed delay either fires before the real question (and the fixture is what gets photographed) or
 * far after it. Polling is what makes "the agent's question wins" true rather than approximately true,
 * and the cost is one timer that says nothing.
 *
 * **Two different waits, because there are two different situations.** With no turn running there is
 * no agent that could ask, so the fixture is staged at the first tick — a screenshot run does not sit
 * through a deadline to get its dialog. With a turn running, the wait is the deadline, and it exists
 * so the hook cannot hang forever against an agent that never asks.
 */
const PERMISSION_STAGE_POLL_MS = 250;
const PERMISSION_STAGE_DEADLINE_MS = 8_000;
/** `LOTSMAN_APP_CONFIRM`: how often to ask whether a session is filed yet, how long to wait, and the pause before settling. */
const CONFIRM_STAGE_POLL_MS = 500;
const CONFIRM_STAGE_DEADLINE_MS = 30_000;
const CONFIRM_SETTLE_DELAY_MS = 2_000;
/** How often the window looks in the run inbox. A request waits for a conversation to show its card in. */
const RUN_REQUEST_POLL_SECONDS = 1;
/** How often a reset a session asked for looks whether its turn and its spoken answer are over. */
const RESET_POLL_MS = 300;

/**
 * How often the failure-dialog hooks reconsiders, and what one step buys them.
 *
 * **A step, not a deadline, because there is nothing here to wait *for* except the failure.** Both
 * hooks photograph the same moment — a dialog about session A while the person moves to session B —
 * and that moment is defined by the failure, which arrives when the agent's `session/load` answers and
 * not before. A deadline would have to be long enough for the slowest agent in reach and short enough
 * that a screenshot run does not sit through it, which is the same false choice `PERMISSION_STAGE_*`
 * documents.
 *
 * **250 ms is long enough to be sure the dialog is on screen and short enough not to matter.** The
 * dialog for the failure has just been presented when the first tick that finds it runs, and a
 * screenshot taken afterwards shows the state the hook set out to create.
 */
const FAILURE_HOOK_STEP_MS = 250;
/** Finer than the failure hooks: the stand-in's chunks are ~900 ms apart, and the hook must land between two. */
const MIDTURN_HOOK_STEP_MS = 50;
/** `LOTSMAN_APP_SESSION_INFO_SERVER`: the row it names is not there until its server has answered. */
const SESSION_INFO_POLL_MS = 100;
/** Past one server's own deadline (15 s) and a turn in the queue of two: a healthy third still opens. */
const SESSION_INFO_DEADLINE_MS = 45_000;

/**
 * What the window needs in order to host a conversation.
 *
 * **Flat, and it stays flat on purpose.** Most of these fields are the widget's — the agent, the
 * callbacks, the no-agent view — and the window could have taken a `LotsmanChatOptions` whole and
 * passed it through. It does not, because `main.ts` is what fills this in and a nested shape would
 * make the app's one composition root know the widget's option names in order to pass them along. The
 * window assembles `LotsmanChatOptions` itself, in its constructor, which is the one place that knows
 * both halves.
 *
 * **`appendTurns` is a separate argument from `loadSessions` rather than one store passed whole**,
 * because the two uses of it have nothing to do with each other: one reads the file once at startup
 * (and may fail, which belongs to the sidebar's error page), the other writes a line per streamed chunk.
 * A `SessionStore` would drag `create`/`update`/`remove` in beside them.
 */
/** How often a window closed into the background looks whether its sessions are done. */
const BACKGROUND_CHECK_MS = 2000;
/** How often a paired device is asked again about the folder of its archived chat, while that is on screen. */
const REMOTE_FOLDER_S = 10;
/** How often a host is told that a session is still open here. */
const OPENED_EVERY_MS = 60 * 60_000;
/** How long `LOTSMAN_APP_CLOSE` waits before it presses close. */
const CLOSE_HOOK_DELAY_MS = 1500;

/**
 * How long the card of an offered session stays: a little less than the reservation it answers for, which
 * began just before it. A yes after that could only fail.
 */
const OFFER_CARD_MS = TICKET_MS - 60_000;

/** What the store held at startup, or why it could not be read: `#load` shows that on the error page. */
type StartRead =
  | { readonly records: readonly SessionRecord[] }
  | { readonly records: readonly []; readonly error: unknown };

function readAtStart(loadSessions: () => readonly SessionRecord[]): StartRead {
  try {
    return { records: loadSessions() };
  } catch (error) {
    return { records: [], error };
  }
}

/** What the window takes over when somebody without an agent got one. */
export type FoundAgent = Pick<
  MainWindowOptions,
  'agent' | 'agentSource' | 'newChatAgents' | 'adapterOffers' | 'notice'
>;

export interface MainWindowOptions {
  /**
   * The session host of this app process (plan session-host 3.6): every chat's controller is a hosted
   * session there, so it can outlive the chat. Absent: each chat owns its controller, as before.
   */
  readonly sessionService?: SessionService;
  /** Opens the pages agents show in this window (ADR 0066). */
  readonly pages?: (window: Gtk.Window) => PageDesk;
  /** What each paired device last said it is. */
  readonly deviceLooks?: DeviceLooks;
  /**
   * Set when `lotsman listen` hosts this profile (plan session-host 3.7): every chat is a viewer of a
   * session there, built from plain values; the store and the agents are `listen`'s.
   */
  readonly remoteBackend?: ChatBackendFactory;
  /** Hear when that `listen` ends and when the next one answers (ADR 0045). */
  readonly watchHostLink?: (watcher: HostWatcher) => void;
  /** Requests an agent filed with `lotsman_run`: asked about in the open conversation, run after a yes. */
  readonly runRequests?: RunRequestHost;
  /** Questions asked on other devices, mirrored into the store by `listen`; answered through it (ADR 0030). */
  readonly remoteQuestions?: RemoteQuestionHost;
  /** Sessions of other devices, read through the window's node (ADR 0034); absent: none shown. */
  readonly remoteSessions?: RemoteSessionsHost;
  /**
   * The sessions the host runs now (`list`), read every 2 s: a session that runs or waits with no chat
   * of this window on it (one `listen` hosts, or one a closed window left running) still gets its mark.
   */
  readonly hostLive?: () => Promise<readonly LiveEntry[]>;
  /** Start a session's agent again on that host (#433); `stop`: the person agreed to what is lost. */
  readonly hostRestart?: (id: string, stop: boolean) => Promise<unknown>;
  /** What the memory watchdog of the process that runs the sessions says (ADR 0050); read with `hostLive`. */
  readonly memoryState?: () => MemoryWatchState | Promise<MemoryWatchState>;
  /** What uses the memory (ADR 0053), for *Memory Use*. Absent: no entry, and the banner only closes. */
  readonly memoryUse?: MemoryUseHost;
  /** Who uses an overloaded processor, and what waits for it (ADR 0063). Absent: no notice, nothing waits. */
  readonly processor?: ProcessorHost;
  /** The free disk space and what agents left on it (ADR 0057). Absent: no banner and no entry. */
  readonly disk?: DiskHost;
  /** The agent that looks for the cause (ADR 0053); the window adds the start. */
  readonly memoryAgent?: Omit<MemoryAgentPorts, 'start'>;
  /** What a session gets that must ask before every act, instead of `mcpServers`. */
  readonly supervisedMcpServers?: () => readonly McpServer[];
  /** Cancel a turn the host runs for a session no chat here holds (`listen`'s, over the link). */
  readonly hostCancel?: (id: string) => void;
  /** End a session on that host, its agent and background work included. Settles when it is over. */
  readonly hostEnd?: (id: string) => Promise<void>;
  /** A session was ended for good by the one that started it, whoever hosts it. Not for a stop or a retired chat. */
  readonly sessionEnded?: (id: string) => void;
  /** Which session on `listen`'s host filed a control request, by its proof (#353); see `SessionHost.vouch`. */
  readonly hostVouch?: SessionHost['vouch'];
  /** The files paired devices sent (ADR 0036 §3), for *Received Files*. Absent: no device node, no entry. */
  readonly receivedFiles?: FileInbox;
  /** Where this window's permission requests are published so other devices can answer them (plan 2.4). */
  readonly windowQuestions?: WindowQuestions;
  /** MCP servers an agent proposed with `lotsman_mcp_add`: asked about the same way (ADR 0027). */
  readonly mcpRequests?: RequestHost<McpRequest>;
  /** `lotsman_screenshot` / `lotsman_restart`, and the restart this copy resumes from (ADR 0014). */
  readonly selfControl?: SelfControlHost;
  /** Where unsent and queued text is kept over a restart. Absent: nothing is written. */
  readonly unsentDir?: string;
  /** Read once at startup. See `hooks.ts` — a state only a click can reach is a state untested. */
  readonly hooks: LotsmanHooks;
  /**
   * The records to list, already filtered to the principal this window is for. A function rather
   * than an array so a failure to read is the window's to *show* — thrown here, it lands on the
   * error page instead of killing the app before there is a window to say why.
   */
  readonly loadSessions: () => readonly SessionRecord[];
  /**
   * The same sessions as they are now, for everything after the start.
   */
  readonly listed: OwnSessions;
  /**
   * Archiving and deleting (ADR 0055): one call to the process that holds this device's sessions, and the
   * store's records without their transcripts, to see what changed. Absent: neither is offered.
   */
  readonly shelf?: {
    readonly call: (op: ShelfOp, args: Readonly<Record<string, unknown>>) => Promise<unknown>;
    readonly heads: () => readonly SessionHead[];
  };
  /**
   * One record as the store holds it now, or `undefined`, with its transcript. Opening and switching use this:
   * the listed records have none.
   */
  readonly loadSession: (id: string) => SessionRecord | undefined;
  /** Which agent to start on the first prompt. Resolved in `main.ts`: `LOTSMAN_APP_AGENT`, else the available setting, else the bundled copy, else a host install. */
  readonly agent: AgentCommand;
  /** Which copy `agent` is — what a new conversation's record names. */
  readonly agentSource?: AgentSource;
  /**
   * Where a new chat runs, and the home it is abbreviated against. `null` when no directory could be
   * found at all: then there is no New chat and the window opens on the session list alone.
   */
  readonly newChat: { readonly cwd: () => string; readonly home: string | null } | null;
  /** The agents New chat offers, the default first; see `LotsmanChatOptions.newChatAgents`. */
  readonly newChatAgents?: NewChatAgents;
  /** An agent's adapter was just installed or updated from this window. */
  readonly onAdapterChanged?: (agentId: string) => void;
  /** The agents' versions and updates (ADR 0054), shown on the new chat card. Absent: none are offered. */
  readonly updates?: ProgramUpdates;
  /** Agents installed without their adapter; see `LotsmanChatOptions.adapterOffers`. */
  readonly adapterOffers?: readonly AdapterOffer[];
  /** Called with the folder the person chose for a new conversation, so the host can remember it. */
  readonly onFolderUsed?: (cwd: string) => void;
  /** The folders the person chose for new chats, the newest first (ADR 0068). */
  readonly usedFolders?: () => readonly string[];
  /** The one folder every new chat starts in (ADR 0068). Absent while `LOTSMAN_CWD` or a hook names one. */
  readonly startFolder?: StartFolderKeeper;
  /** Worktrees Lotsman makes for new chats (ADR 0060). Absent: New Chat does not offer them. */
  readonly ownFolder?: OwnFolderHost & {
    /** `cwd` is in the worktree that is this session's own. */
    readonly isOwn: (cwd: string, session: string) => boolean;
    /** Where they all are, for a chat's header. */
    readonly root: () => string;
    /** `fresh` takes the place of `old` (ADR 0029), and with it its worktree. */
    readonly moved: (old: string, fresh: string) => void;
    /** For the starts agents ask for. */
    readonly desk: NonNullable<SessionHost['ownFolder']>;
  };
  /** What New chat remembered at startup: the agent used last and, per agent, model and effort. */
  readonly newSessionMemory?: NewSessionMemory;
  /** The memory after a new conversation started, for the host to persist. */
  readonly onNewSessionMemory?: (memory: NewSessionMemory) => void;
  /** The permission mode a new chat starts with, and where a choice is remembered; handed to the widget. */
  readonly permissionMode?: PermissionMode;
  readonly onPermissionMode?: (mode: PermissionMode) => void;
  /** The person's choice that sessions go on in Auto after every restart (ADR 0045), read when it matters. */
  readonly autoAfterRestart?: { readonly on: () => boolean; readonly switchOn: () => void };
  /** Write a new conversation's record. `SessionStore.create`. */
  readonly createSession?: (record: SessionRecord) => void;
  /** Keep the model and effort the person picked in a session (ADR 0049). */
  readonly saveWanted?: AgentSessionOptions['saveWanted'];
  /** Keep the model and effort the agent last reported for a session (`withReported`, ADR 0049). */
  readonly saveReported?: AgentSessionOptions['saveReported'];
  /** Keep where a session runs after its folder was gone (`withFolder`, ADR 0045). */
  readonly saveFolder?: AgentSessionOptions['saveFolder'];
  /** Take a session's files to another account of its agent, and keep which one has it (ADR 0056). */
  readonly toAccount?: AgentSessionOptions['toAccount'];
  readonly saveAccount?: AgentSessionOptions['saveAccount'];
  /** The accounts the agent of a session has, with what is known of their allowance. */
  readonly accountsFor?: (agent: AgentRef, model: string | null) => readonly AccountChoice[];
  /** The models last used with an agent, newest first. */
  readonly recentModels?: (agentId: string) => readonly string[];
  /** Keep which MCP servers a session has on (ADR 0052). Names only. */
  readonly saveMcp?: AgentSessionOptions['saveMcp'];
  /**
   * Continue a session of another device here (ADR 0040). `run` goes through the window's device node,
   * the rest reads and writes the store. Absent: no "Continue on this device" in the rows.
   */
  readonly takeOver?: {
    /** Where the agent's files of a session belong on this device, on its account. */
    readonly stateRoots: (account?: string) => AgentStateRoots;
    run(
      device: string,
      request: Omit<TakeOverRequest, 'toDevice'>,
      target: TakeOverTarget,
    ): Promise<TakeOverResult>;
    record(id: string): SessionRecord | undefined;
    /** File `record`, replacing the one of a session that was moved away. */
    put(record: SessionRecord): void;
    /** Remove what `put` filed, or put `previous` back. */
    unput(id: string, previous: SessionRecord | undefined): void;
    /** "Move to Device…": this device offers one of its sessions to another. */
    readonly offers: OfferSource;
    /** Whether the person is asked before an offered session is taken, read from the settings now. */
    asksBeforeOffered(): boolean;
    /** What a paired device may do here, read now. */
    rightsOf(device: string): readonly DeviceRight[];
  };
  /**
   * Store the person's name for a session (empty: back to the agent's) and return the record as
   * written — `SessionStore.update` with `withUserTitle`. Absent: no "Rename…" anywhere.
   */
  readonly renameSession?: (id: string, title: string) => SessionRecord;
  /**
   * Name a session its agent did not name (ADR 0039): the naming job, or `null`. With `nameRecord`,
   * which keeps the answer (`withNaming`) and returns the record as written. Absent: no naming.
   */
  readonly nameSession?: (record: SessionRecord, sessionModel: string | null) => Promise<Naming | null>;
  readonly nameRecord?: (id: string, naming: Naming) => SessionRecord;
  /**
   * The agent a stored session names, on the copy that held it — `resolveRecorded`. Left out when
   * `LOTSMAN_APP_AGENT` pins an agent, so a fixture record naming `opencode` is still answered by the stand-in.
   */
  readonly resolveAgent?: ResolveAgent;
  /** The context limit saved for an agent (ADR 0020), read whenever an agent process starts. */
  readonly contextLimit?: (agentId: string) => number | null;
  /**
   * The app's own MCP servers, handed to the widget and forwarded to `session/new` unchanged.
   *
   * Nothing passes any today — `lotsman listen` is the step that wires the suite's servers in (ADR
   * 0002) — and the pass-through is here rather than added later because the widget already takes it
   * and a host that cannot reach the option would be the reason to edit two files instead of one.
   */
  readonly mcpServers?: readonly McpServer[];
  /** The names of those a new chat starts with (ADR 0052), read whenever one is made. Absent: all. */
  readonly mcpDefaults?: () => readonly string[];
  /** Lets the person keep the new-chat card's switches as those names. */
  readonly mcpDefaultsKeeper?: McpDefaultsKeeper;
  /** Every server name Lotsman decides about, and what an agent's own files name (ADR 0052 point 8). */
  readonly mcpKnown?: AgentSessionOptions['mcpKnown'];
  readonly ownMcpServers?: AgentSessionOptions['ownMcpServers'];
  readonly canHoldOwnMcp?: AgentSessionOptions['canHoldOwnMcp'];
  /**
   * The main session (ADR 0021): where its pin is kept, the data directory its own folder goes under,
   * and its settings, read on every request. Absent: no main session, and every session request is
   * refused.
   */
  readonly mainSession?: {
    readonly pinFile: string;
    readonly dataDir: string;
    readonly settings: () => MainSessionSettings | undefined;
    /** Which sessions get the session tools (ADR 0023), read when a chat is built. Absent: `all`. */
    readonly scope?: () => SessionToolsScope;
    /** Agents talking to agents (ADR 0035), read per request. Absent: the defaults. */
    readonly agentCalls?: () => Partial<AgentCallLimits> | undefined;
  };
  /** Record which session started `id` (ADR 0023, display only). Absent: the sidebar shows no tree. */
  readonly setParent?: (id: string, parent: string) => void;
  /** What the preferences dialog reads and writes. Absent: no Preferences entry. */
  readonly preferences?: PreferencesActions;
  /** Nothing could be resolved: the content pane says so and Send is off. Absent: an agent exists. */
  readonly noAgent?: Extract<EmptyStateView, { kind: 'no-agent' }>;
  /** With `noAgent`: what the first page offers, and what holds once there is an agent. */
  readonly firstRun?: {
    readonly setup: AgentSetup;
    readonly look: AgentLook;
    readonly found: () => FoundAgent;
  };
  /** The privacy banner to show under the content header, until it is dismissed. */
  readonly notice?: NoticeView;
  /** Remember that the notice was dismissed. */
  readonly rememberNotice?: (id: NoticeView['id']) => void;
  /** Persist streamed transcript lines. Called once per arriving batch, in order. */
  readonly appendTurns?: (sessionId: string, entries: TranscriptEntry[]) => void;
  /** The stored transcript, for "Reset to here" (ADR 0044). */
  readonly history?: TranscriptHistory;
  /**
   * The host's rule about which models a prompt may reach, handed to the widget unchanged.
   *
   * Absent in lotsman's own window — the app has no data of its own to protect, and `main.ts` says why
   * — so this travels the same way `mcpServers` does: the widget takes it, the window forwards it,
   * and the one place that decides whether there is a rule at all is the composition root.
   */
  readonly modelPolicy?: ModelPolicy;
  /** Where an agent's last-offered options are kept, handed to the widget unchanged. */
  readonly configCache?: ConfigCache;
  /**
   * The host's speech engine, handed to the widget unchanged. Absent: no Conversation toggle.
   *
   * Travels the way `modelPolicy` does, and absent in lotsman's own window for the same reason — the
   * app ships no engine, and `main.ts` owns the choice. `LOTSMAN_APP_SPEECH` passes a silent one.
   */
  readonly speech?: SpeechEngine;
  /** The voice's one-time download and the reason there is none, handed to the widget unchanged. */
  readonly speechSetup?: VoiceSetup;
  readonly speechUnavailable?: string;
  /** The remembered toggle, and where a change is remembered. */
  readonly readAloud?: boolean;
  readonly onReadAloud?: (on: boolean) => void;
  /** *Text only*: the answers of a conversation are written, not spoken (ADR 0061, point 2.4). */
  readonly textOnly?: boolean;
  readonly onTextOnly?: (on: boolean) => void;
  /** How the main session is shown: its page for talking, or its text (ADR 0061, point 7). Absent: the page. */
  readonly mainFace?: ChatFace;
  readonly onMainFace?: (face: ChatFace) => void;
  /** Whether short phrases may fill the wait for an answer. Absent: yes. */
  readonly fillerWords?: () => boolean;
  /** Whether a conversation on a slow model may begin with the offer of a faster one, and the no to it. */
  readonly offerFastModel?: () => boolean;
  readonly onFastModelRefused?: () => void;
  /** Say after a conversation, once, what a session it left working came to. Absent: a notification only. */
  readonly speakPromised?: () => boolean;
  readonly quietHours?: () => QuietHours;
  /** "Send dictation automatically", remembered like the toggle above. */
  readonly dictationAutoSend?: boolean;
  readonly onDictationAutoSend?: (on: boolean) => void;
  /** The conversation's two timings from settings.json (ADR 0010). */
  readonly conversationIdleSeconds?: number;
  readonly conversationEndOfTurnMs?: number;
  /** The pause tolerance of a conversation, read when the microphone opens. Absent: normal. */
  readonly conversationPatience?: () => Patience;
  /** Push to talk's recogniser and microphone, handed to the widget unchanged. `main.ts` owns the choice. */
  readonly dictation?: AppDictation;
  /** The power-key hold (`app.hold`, `app.hold-cancel`): push to talk to the main session. */
  readonly hold?: HoldGesture;
  /** Priel's touch widgets, when the library is installed; absent, every widget is the plain GTK one. */
  readonly priel?: PrielKit;
  /** `app.listen` (F8, later a hardware key): the conversation with the main session. */
  readonly listen?: ListenSwitch;
  /** The clock, injected so a screenshot run is the only place a real one is used. */
  readonly now?: () => string;
}

export class MainWindow extends Adw.ApplicationWindow {
  // The GType name is also the template's `template $LotsmanMainWindow` — the two must agree, and
  // `window.blp` is where the tree is.
  static readonly GTypeName = 'LotsmanMainWindow';

  /** The split view, and the breakpoint target. `window.blp` owns the widths. */
  declare readonly _toasts: Adw.ToastOverlay;
  declare readonly _split: Adw.NavigationSplitView;
  /**
   * The sidebar pane and its `Adw.WindowTitle`, both named in the template and both titled here.
   *
   * **`APP_NAME` is the only place the app's name is spelled.** A template cannot import a
   * TypeScript constant, so the two `Adw.NavigationPage` titles and the sidebar's `Adw.WindowTitle`
   * are set from the constructor instead of being written into `window.blp` as literals that would
   * have to be kept in step with `constants.ts` by hand.
   */
  declare readonly _sidebarPage: Adw.NavigationPage;
  declare readonly _sidebarTitle: Adw.WindowTitle;
  declare readonly _sidebarNav: Adw.NavigationView;
  declare readonly _listPage: Adw.NavigationPage;
  declare readonly _archivePage: Adw.NavigationPage;
  declare readonly _archiveHost: Adw.Bin;
  declare readonly _searchBar: Gtk.SearchBar;
  declare readonly _searchButton: Gtk.ToggleButton;
  declare readonly _searchEntry: Gtk.SearchEntry;
  declare readonly _archivedBanner: Adw.Banner;
  declare readonly _archivedFolderHost: Adw.Bin;
  /** Holds the session list. `Adw.Bin` in the template, so nothing wraps the list but a bin. */
  declare readonly _sidebarHost: Adw.Bin;
  /** Retitled when a session opens — which is also what turns the content header's title on. */
  declare readonly _contentPage: Adw.NavigationPage;
  declare readonly _contentHeader: Adw.HeaderBar;
  declare readonly _contentTitle: Adw.WindowTitle;
  /** Back to the chat a subagent belongs to; shown on a subagent's page only. */
  declare readonly _parentButton: Gtk.Button;
  /** Holds `LotsmanChat`, and is the whole of the window's side of the split. */
  declare readonly _chatHost: Adw.Bin;
  declare readonly _noticeBanner: Adw.Banner;
  /**
   * The two idle pages, declared beside the template and handed to the widget as its `closed` and
   * `no-agent` slots. `window.blp` says why the app writes them; `LotsmanChat` decides when they show.
   */
  declare readonly _closedPage: Adw.StatusPage;

  /** The no-agent page's adapter install (ADR 0038); a chat has its own for the new chat card. */
  readonly #sessions: SessionLists;
  /**
   * The live conversations, one `LotsmanChat` each, and which one is on screen (ADR 0015).
   *
   * Each chat owns its transcript, composer, dialogs and `AgentSession` (ADR 0001 step 5). What the
   * window keeps is which ones are alive and the questions it asks the visible one — `turnRunning` to
   * hold a close, `hasChat` before a hook sends, `failureShown` before a hook dismisses.
   */
  readonly #pool = new ChatPool<LotsmanChat>((chat) =>
    factsOf(chat, {
      reserved: this.#mainChats.has(chat) || this.#resetSlots.has(chat),
      // An agent's unasked start still on the way (ADR 0023): neither retired nor reused until it settles.
      startPending: this.#proposed.has(chat) && !this.#askedCards.has(chat) && !startFailed(chat),
      startWaits: this.#pageStarts.has(chat),
    }),
  );
  /**
   * The chats built as the main session: the role on every turn, the token in their `lotsman mcp`.
   * Reserved in the pool, so New chat or another open never reuses one for an ordinary session.
   */
  readonly #mainChats = new WeakSet<LotsmanChat>();
  /** A main session begun and not spoken to, with nothing pinned: opened again, never built twice. */
  #blankMain: LotsmanChat | null = null;
  /**
   * The content pane: the `closed` and `no-agent` pages, then one child per live chat. Not
   * homogeneous, so only the visible chat is measured: a hidden one streaming a long answer would
   * otherwise resize the pane it is not on, and its width would count against the 360 px floor.
   */
  readonly #stack = new Gtk.Stack({ vexpand: true, hhomogeneous: false, vhomogeneous: false });
  /** Changed once at most: when somebody without an agent got one (`#agentFound`). */
  #options: MainWindowOptions;
  #loginAction: Gio.SimpleAction | null = null;
  /** The folder, permission mode and read-aloud choice the person made last: what the next chat starts with. */
  #lastCwd: string | null = null;
  /**
   * The slash commands each agent last announced, one for all chats in the pool: a chat is retired when
   * hidden and idle (ADR 0015), and a fresh one should not forget what its agent offers (ADR 0018).
   */
  readonly #commandMemory = new CommandMemory();
  #permissionMode: PermissionMode | undefined;
  /** The mode a session had when its chat was retired. */
  readonly #lastMode = new Map<string, PermissionMode>();
  #newSessionMemory: NewSessionMemory;
  #readAloud: boolean | undefined;
  #textOnly: boolean | undefined;
  readonly #voiceNotices = new VoiceNotices();
  #dictationAutoSend: boolean | undefined;
  /**
   * The rate limits each agent last reported, one for all chats in the pool: each chat runs its own
   * process (ADR 0015), but a limit is the account's, so all chats on that agent show it (ADR 0017).
   */
  readonly #limitMemory = new LimitMemory((news) => quotaStore(listenPaths().stateDir).take(news));
  /** The unsent text of conversations without a chat, put back when they are opened. */
  readonly #drafts: UnsentDrafts;
  /** A new chat started as a sub-session (#319): its parent, written once it has an id. */
  readonly #newChatParent = new WeakMap<LotsmanChat, string>();
  /** Retired chats whose agent is still being shut down; a close waits for them. */
  readonly #retiring = new Map<LotsmanChat, Promise<void>>();
  /** Whether each conversation this window has shown ended in a failed turn, for the list's mark. */
  readonly #lastTurnFailed = new Map<string, boolean>();
  #sweepSource: number | null = null;
  /** One idle callback per burst of chat activity: a streamed answer moves the state on every chunk. */
  #activitySource: number | null = null;
  /**
   * The main session's token (ADR 0021): minted once per window, in memory only, handed to the main
   * chat's `lotsman mcp` through its environment. `null` without a main session: every request is refused.
   */
  #mainToken: string | null = null;
  /** The pinned main session's id, as `main-session.json` said at startup or as this window wrote it. */
  #mainPin: string | null = null;
  /** The session tools' desk (ADR 0021); built in the constructor, once the token is known. */
  readonly #desk: SessionDesk;
  /** Each chat's hosted session, when the app runs a session host (plan session-host 3.6). */
  readonly #hosted = new Map<LotsmanChat, HostedSession>();
  /** The check that closes a backgrounded window once its sessions are done (plan session-host 3.8). */
  #backgroundSource: number | null = null;
  /** Starts the desk filed that have no session yet, by chat: settled with its id, or `null`. */
  readonly #proposed = new Map<LotsmanChat, (outcome: string | null | Error) => void>();
  /** Each non-main chat's session token (ADR 0023), revoked when the chat goes. */
  readonly #tokens = new Map<LotsmanChat, string>();
  /**
   * The proposed starts shown to the person on a filled card (`askBeforeStart`). One the person leaves
   * before sending (another chat, a window page, back to the list on a narrow window) is set aside:
   * retired, and the session that proposed it told (`#setAside`). A hidden card has no row to come back to, so
   * keeping it would only hide it.
   */
  readonly #askedCards = new Set<LotsmanChat>();
  /**
   * The proposed starts that wait on the main session's page, or behind the banner, because their card would have
   * ended a conversation. One is answered there (`#answerStart`), or its card is opened after all.
   */
  readonly #pageStarts = new Map<LotsmanChat, PageStart>();
  /** The sessions under a main chat's talk view. */
  readonly #pageLists = new WeakMap<LotsmanChat, PageList>();
  #mainFace: ChatFace;
  /** What to do as soon as the main session is on screen: it may have to end its last run first. */
  #onceMain: ((chat: LotsmanChat) => void) | null = null;
  /** Chats seen running a turn here: naming waits for a turn this window watched end (ADR 0039). */
  readonly #ranTurn = new WeakSet<LotsmanChat>();
  /** Sessions a naming job was tried for in this run, whatever came of it: never twice. */
  readonly #namingTried = new Set<string>();
  /** The conversation `#open` waits for while its retired chat still shuts down. */
  #awaitedOpen: string | null = null;
  /**
   * The fresh chats of sessions started over (ADR 0029), until their first prompt files a session: what
   * each takes over from the one it replaced. Reserved in the pool like the main chat, so New chat never
   * lands in one, and a message or notice for the replaced session goes to its fresh chat.
   */
  readonly #resetSlots = new Map<LotsmanChat, ResetSlot>();
  /** The note a session left for its fresh self: context of that chat's first turn, read once. */
  readonly #carry = new Map<LotsmanChat, string>();
  /** The resets sessions asked for (`lotsman_session_reset`), by id, with their note: run when the turn is over. */
  readonly #resetWishes = new Map<string, string | null>();
  #resetSource: number | null = null;
  /** `win.reset`, switched with the open session like `win.rename`. */
  #resetAction: Gio.SimpleAction | null = null;
  /**
   * "Another conversation is waiting for you", above the chat. The sidebar marks the row too, but on a
   * collapsed window (the phone) the sidebar is a page of its own and the mark is out of sight.
   */
  readonly #waitingBanner = new Adw.Banner({
    title: _('Another conversation is waiting for you'),
    buttonLabel: _('Open'),
    revealed: false,
    useMarkup: false,
  });
  readonly #memoryBanner = new Adw.Banner({ revealed: false, useMarkup: false });
  #memoryText: string | null = null;
  /** Which overload the banner spoke of last (ADR 0063); its numbers change without a reason to say it again. */
  #processorTold: string | null = null;
  readonly #diskBanner = new Adw.Banner({ revealed: false, useMarkup: false });
  /** Which disk at which stage the banner speaks of; the amount in its line does not change every minute. */
  #diskTold: string | null = null;
  /** What Lotsman updated by itself (ADR 0054), until the person has read it. */
  readonly #updates: ProgramUpdates | null;
  readonly #updatesBanner = new Adw.Banner({ revealed: false, useMarkup: false });
  readonly #memoryAgent: MemoryAgent | null;
  /**
   * The session on screen, or `null` while none is. The window's own copy, because what it needs is
   * the *record* (`labelOf` for the content page's title), while the widget exposes the id.
   */
  #openRecord: SessionRecord | null = null;
  /** `win.rename`, kept so `#setOpenRecord` can switch it with the open session. `null`: no rename. */
  #renameAction: Gio.SimpleAction | null = null;
  /** Archive and delete, when the host has them (ADR 0055). */
  #shelf: ShelfActions | null = null;
  #shelfMenu: Record<
    'archive' | 'unarchive' | 'delete' | 'favourite' | 'unfavourite',
    Gio.SimpleAction
  > | null = null;
  /** The first time chats went into the archive by themselves (ADR 0067): said over the list. */
  #agedCard: Card | null = null;
  /** The session its host was last told of as open here, and when. */
  #told: { readonly key: string; readonly at: number } | null = null;
  /** What the last archive or delete said, while it is on screen. */
  #shelfToast: Adw.Toast | null = null;
  readonly #toastPlace = new Gtk.CssProvider();
  /** The host's `shelf.changes` as last seen; `null`: it has none to tell. */
  #shelfChanges: unknown = undefined;
  /** The working folder of the archived session on screen; null without a shelf. */
  #archivedFolder: ArchivedFolderLine | null = null;
  /** The row it was asked for last. */
  #archivedFolderOf: string | null = null;
  #archivedFolderAsked = 0;
  /** `win.take-over` and `win.take-over-quick`, switched with the remote session on screen. */
  readonly #takeOverActions: Gio.SimpleAction[] = [];
  #copyIdAction: Gio.SimpleAction | null = null;
  #openFolderAction: Gio.SimpleAction | null = null;
  /** `win.change-folder`, for a chat that may move at all. */
  #changeFolderAction: Gio.SimpleAction | null = null;
  /** Sessions of this device the person is moving away now: one dialog and one offer each. */
  readonly #movingAway = new Set<string>();
  /** The pulls that run here, by device, and which device has to wait before it offers again. */
  readonly #offerGate = new OfferGate();
  /** What the last offered session ended in, while it is on screen: a new one replaces it. */
  #offeredNotice: Adw.AlertDialog | null = null;
  /** The subagents looked for in the store already, once each. */
  readonly #seenSubagents = new Set<string>();
  /**
   * The records the sidebar lists, newest first — the list a new conversation is added to. Without their
   * transcripts, whoever they come from: only `#list` writes this, and `#fresh` reads one whole.
   */
  #records: readonly SessionRecord[] = [];
  /** Chats made read-only because their session continues on another device (ADR 0040). */
  readonly #movedChats = new WeakSet<LotsmanChat>();
  /** The `LOTSMAN_APP_NEW_CHAT` poll, so a close cannot fire it into a window that is gone. */
  #newChatSource: number | null = null;
  #midTurnSource: number | null = null;
  /** True between "a close was requested" and "the agent has ended", so a second close is not blocked. */
  #closing = false;
  /** Set by a restart: the next close ends the process even while sessions run. */
  #quitting = false;
  /** The `LOTSMAN_APP_PERMISSION` staging timer, so a close cannot fire it into a window that is gone. */
  #permissionSource: number | null = null;
  /** The `LOTSMAN_APP_CONFIRM` timers (poll, then settle); both die with the window. */
  #confirmSources = new Set<number>();
  readonly #runRequestSources = new Set<number>();
  /** Questions from other devices above the session list; `null` without a question store. */
  #remoteQuestions: RemoteQuestionStrip | null = null;
  #remoteSessions: RemoteSessionsPane | null = null;
  #remoteTimer = 0;
  /** The interrupted sessions this copy goes on with (ADR 0045); `null` until self-control is served. */
  #continue: ContinueSessions | null = null;
  readonly #continueStrips: ContinueStrip[] = [];
  /** The sessions that worked when the `listen` that ran them ended; `null` while one is there. */
  #cutByHost: ReadonlySet<string> | null = null;
  /** Sub-sessions that worked in `listen` when the last window ended; the desk watches them once known. */
  readonly #awaited: string[] = [];
  /** What the host said runs or waits, by session id; this window's own chats win over it. */
  #hostActivity: ReturnType<typeof liveActivity> = new Map();
  /** The sessions there whose agent runs, busy or not: their rows offer to restart it. */
  #hostAgents: ReadonlySet<string> = new Set();
  /** Rows whose agent is being restarted, or asked about. */
  readonly #restarting = new Set<string>();
  #hostTimer = 0;
  readonly #diedAtWork = new DiedAtWork<LotsmanChat>();
  readonly #graceSources = new Set<number>();
  readonly #screenLock: ScreenLock = watchScreenLock();
  /** The open pages of this window's own chats, or `null` where it opens none. */
  readonly #pages: PageDesk | null;
  #selfControlSource: number | null = null;
  /** "Restart now" after an adapter install; set once self-control is served, else the dialog has no button. */
  #restartApp: (() => void) | null = null;
  /** When each agent's adapter last changed while this window ran; see `adapterChanged`. */
  readonly #adapterChanges = new Map<string, string>();
  #selfControl: SelfControlHost | null = null;
  /** How many times the staging poll has fired. See `PERMISSION_STAGE_POLL_MS`. */
  #permissionTicks = 0;
  #preferences: PreferencesDialog | null = null;
  /** The `LOTSMAN_APP_SESSION_INFO_SERVER` poll, so a close cannot fire it into a window that is gone. */
  #sessionInfoSource: number | null = null;
  #notice: NoticeView | null = null;
  /**
   * Priel's keyboard inset helper, held for the window's life; `null` without a libpriel that has one,
   * and then nothing moves (`keyboard-inset.ts`). It follows the chat on screen.
   */
  readonly #keyboardInset: KeyboardInset | null;
  #rememberNotice: ((id: NoticeView['id']) => void) | undefined;

  /**
   * `LOTSMAN_APP_DISMISS_FAILURE`, `LOTSMAN_APP_CHOOSE_MODEL` and `LOTSMAN_APP_SWITCH`, and the one timer that runs all
   * three.
   *
   * **One state object and one timer for the failure-dialog hooks, because they are one photograph.**
   * "The person closes the dialog", "the person picks another model" and "the person opens another
   * conversation" are the same moment seen from three sides, and running them from three timers would
   * let the second one fire in between and photograph a walk that nobody made.
   *
   * `waiting` is the half that is not a timestamp: the hooks do nothing until a failure is *on
   * screen*, because a dismissal before the dialog exists dismisses nothing and a session switch
   * before the failure is just a different starting point.
   */
  #failureHooks: {
    dismiss: boolean;
    chooseModel: boolean;
    switchTo: string[];
    waiting: boolean;
    source: number | null;
  } = {
    dismiss: false,
    chooseModel: false,
    switchTo: [],
    waiting: false,
    source: null,
  };

  constructor(app: Adw.Application, options: MainWindowOptions) {
    // **The size is a constructor argument, not template markup, and the reason is that
    // `constants.ts` carries the measurement.** `WINDOW_MIN_WIDTH_PX` in particular is 360 because
    // `scripts/probes/window-min-width.mjs` swept the real window and found the toolkit stops there
    // by itself — a sweep with its table in the comment, which a `.blp` literal would have replaced
    // with a number nobody can check. The tree is in the template; the numbers are here.
    super({
      application: app,
      title: APP_NAME,
      defaultWidth: WINDOW_WIDTH,
      defaultHeight: WINDOW_HEIGHT,
      // The phone form factor, replacing a 480 px floor that was asserted rather than measured.
      // `WINDOW_MIN_WIDTH_PX` carries the sweep — `scripts/probes/window-min-width.mjs` — including the
      // part that corrects the story: with no floor the window stops at 360 by itself, so 480 was a
      // typed literal clamping a window the toolkit would have sized correctly on its own.
      widthRequest: WINDOW_MIN_WIDTH_PX,
      heightRequest: 400,
    });

    // The app's name, in the three places the template left for it. See `_sidebarPage`.
    this._sidebarPage.title = APP_NAME;
    this._listPage.title = APP_NAME;
    this._contentPage.title = APP_NAME;
    this._sidebarTitle.title = APP_NAME;

    this.#options = options;
    const { updates } = options;
    this.#updates = updates ?? null;
    if (updates) {
      updates.listen(() => {
        for (const chat of this.#pool.all) chat.setUpdates(updates.offers);
        this.showUpdateNews();
      });
      updates.changed = (agentId) => this.adapterChanged(agentId);
      this.connect('destroy', () => updates.dispose());
    }
    this.#drafts = new UnsentDrafts(options.unsentDir);
    this.#permissionMode = options.permissionMode;
    this.#newSessionMemory = options.newSessionMemory ?? EMPTY_NEW_SESSION_MEMORY;
    this.#memoryAgent = options.memoryAgent
      ? new MemoryAgent({
          ...options.memoryAgent,
          start: (spec, prompt) => this.#startMemorySearch(spec, prompt),
        })
      : null;
    this.#pages = options.pages?.(this) ?? null;
    this.#readAloud = options.readAloud;
    this.#textOnly = options.textOnly;
    this.#mainFace = options.mainFace ?? 'talk';
    this.#dictationAutoSend = options.dictationAutoSend;
    if (options.mainSession) {
      this.#mainToken = mintMainToken();
      this.#mainPin = readMainPins(options.mainSession.pinFile)[DEFAULT_MAIN_SESSION_KEY] ?? null;
    }
    // The one read of the store at startup, shared by the desk here and the list in `#load`.
    const start = readAtStart(options.loadSessions);
    this.#desk = new SessionDesk({
      host: this.#sessionHost(),
      startRecords: start.records,
      token: this.#mainToken,
      limits: () => mainSessionLimits(options.mainSession?.settings(), options.mainSession?.agentCalls?.()),
      mainId: () => this.#mainPin,
      mint: mintMainToken,
      onNotice: () => this.#onActivity(),
      onEvent: (holder, id, title, event) => this.#voiceNotices.note(holder, { id, title, kind: event.type }),
    });
    if (options.runRequests) this.#serveRunRequests(options.runRequests);
    if (options.mcpRequests) this.#serveRunRequests(options.mcpRequests);
    this.#sessions = new SessionLists({
      onOpen: (record) => this.#open(record),
      onOpenRemote: (origin) => void this.#remoteSessions?.open(origin.device, origin.sessionId),
      ...(options.mainSession && options.newChat !== null && !options.noAgent
        ? { onOpenMain: () => this.#openMain() }
        : {}),
      ...(options.takeOver
        ? {
            onTakeOver: (origin: RemoteOrigin, record: SessionRecord, round: boolean) =>
              void this.#takeOverFrom(origin, record, round),
            onMoveTo: (record: SessionRecord) => void this.#moveTo(record),
            canMoveTo: (record: SessionRecord) =>
              !isMoved(record) &&
              !isAgentChild(record) &&
              stateAgentOf(record.agent) !== null &&
              this.#remoteSessions?.hasPeers === true,
          }
        : {}),
      ...(options.priel ? { priel: options.priel, onRefresh: () => this.#refreshSessions() } : {}),
      ...(options.renameSession ? { onRename: (record: SessionRecord) => this.#rename(record.id) } : {}),
      onCopyId: (id: string) => this.#copySessionId(id),
      onEndAgent: (record: SessionRecord) => this.#confirmEndAgent(record.id),
      onRestartAgent: (record: SessionRecord, origin?: RemoteOrigin) =>
        void this.#restartAgent(record.id, origin),
      ...(options.newChat !== null
        ? { onReset: (record: SessionRecord) => void this.#confirmReset(record.id) }
        : {}),
      ...(options.mainSession
        ? {
            interest: (id: string) => (id === this.#mainPin ? 'main' : this.#desk.interest(id)),
            onHandOver: (record: SessionRecord) => this.#desk.handOver(record.id),
            onSubscribe: (record: SessionRecord) => this.#desk.subscribe(record.id),
          }
        : {}),
      ...(options.shelf
        ? {
            shelf: {
              archive: (record: SessionRecord) => void this.#shelf?.archive([record.id]),
              unarchive: (record: SessionRecord) => void this.#shelf?.unarchive([record.id]),
              delete: (record: SessionRecord) => this.#shelf?.delete(record.id),
              favourite: (record: SessionRecord, on: boolean) => void this.#shelf?.favourite(record.id, on),
              open: () => this.#openArchive(),
            },
          }
        : {}),
      ...(options.newChat !== null
        ? { onSubSession: (record: SessionRecord) => this.#startNewChat(record.id) }
        : {}),
    });
    this.#sessions.setMainId(this.#mainPin);
    // **The two TypeScript-built widgets into the template's two hosts.** The session list, and the
    // stack the chats live in. The page for nothing open is markup of this file's (`window.blp`), because
    // its copy names this window's sidebar; it is a page of the window's stack rather than a slot of one
    // chat, so no chat has to own it. So is the first page (`#showFirstRun`).
    this.#stack.add_named(this._closedPage, 'closed');
    this.#stack.visibleChildName = 'closed';
    this.#waitingBanner.connect('button-clicked', () => this.#openWaiting());
    const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    this.#memoryBanner.connect('button-clicked', () => {
      this.#memoryBanner.revealed = false;
      this.activate_action(this.#memoryText === null ? 'processor' : 'memory', null);
    });
    content.append(this.#memoryBanner);
    this.#diskBanner.buttonLabel = _('Details');
    this.#diskBanner.connect('button-clicked', () => this.activate_action('disk', null));
    content.append(this.#diskBanner);
    this.#updatesBanner.buttonLabel = _('Details');
    this.#updatesBanner.connect('button-clicked', () => {
      this.#updatesBanner.revealed = false;
      options.updates?.untold?.told();
      this.activate_action('app.preferences', null);
      this.#preferences?.showPage('updates');
    });
    content.append(this.#updatesBanner);
    content.append(this.#continueStrip(true));
    content.append(this.#waitingBanner);
    content.append(this.#stack);
    if (options.remoteQuestions) {
      this.#remoteQuestions = new RemoteQuestionStrip({
        host: options.remoteQuestions,
        window: this,
        application: () => this.application ?? null,
        screenLock: this.#screenLock,
        here: hostname(),
        jump: (target) => this.#jumpToQuestion(target),
        shown: (target) => this.#isOnScreen(target),
      });
    }
    if (options.remoteSessions) {
      const pages = this.#pages && new RemotePages(this.#pages, options.remoteSessions.fetcher);
      const pane = new RemoteSessionsPane({
        host: options.remoteSessions,
        ...(options.deviceLooks ? { looks: options.deviceLooks } : {}),
        // The same chat as a local one, on the tunnel's backend; nothing is written to this device's
        // store — the session's record stays at its origin.
        chat: (backend, device) =>
          new LotsmanChat({
            backend,
            // Fetched from there when the person asks for one, and opened here.
            ...(pages ? { pages: pages.on(device) } : {}),
            agent: this.#options.agent,
            newChat: null,
            allowCustomProviders: false,
            ...this.#voiceOptions(options.dictation?.conversation),
            ...(options.priel
              ? { scroller: (child: Gtk.Widget) => options.priel!.newScrollView(child) }
              : {}),
            ...(options.priel ? { textGuard: (label: Gtk.Label) => options.priel!.guardText(label) } : {}),
          }),
        show: () => {
          this.#showPage('remote');
          this._split.showContent = true;
        },
        onHeading: (title, subtitle) => this.#nameHeader(title, subtitle),
        log: (line) => console.log(`lotsman: ${line}`),
        // One list for every device (ADR 0034 amendment §8): the rows stand among this device's own.
        onDevices: (devices) => {
          pages?.update(devices);
          this.#sessions.setRemote(RemoteRows.from(devices, null));
          this.#syncShelfActions();
          for (const chat of this.#pool.all) chat.refreshNewChatDevices();
          // The device on screen went offline or came back, or its session moved meanwhile.
          this.#syncTakeOver();
        },
        onLocal: (carry) => this.#startNewChat(carry.parent ?? null, carry.draft),
        choices: () => this.#deviceChoices(),
      });
      this.#remoteSessions = pane;
      this.#stack.add_named(pane.page, 'remote');
      // Apart, so that a look at who is there does not put off the lists of a window that is back in sight.
      const last = { lists: -Infinity, presence: -Infinity };
      const tick = (): void => {
        const view = this.#remoteView();
        const what = view.window ? 'lists' : 'presence';
        if (!remoteDue(Date.now() - last[what], view)) return;
        last[what] = Date.now();
        void pane.tick(what).catch((error: unknown) => console.log(`lotsman: ${String(error)}`));
      };
      tick();
      // Whole seconds: GLib then wakes the process once for all of these timers.
      this.#remoteTimer = GLib.timeout_add_seconds(
        GLib.PRIORITY_DEFAULT,
        REMOTE_SEEN_MS / 1000,
        () => (tick(), GLib.SOURCE_CONTINUE),
      );
      // Back in sight: asked at once, not when the timer comes round.
      for (const change of ['map', 'notify::suspended'] as const) this.connect(change, tick);
      this.#screenLock.onChange(tick);
      for (const change of ['notify::show-content', 'notify::collapsed'] as const)
        this._split.connect(change, tick);
    }
    if (options.hostLive) this.#watchHost(options.hostLive, options.memoryState);
    {
      const sidebar = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      this.#sessions.main.widget.vexpand = true;
      sidebar.append(this.#continueStrip(false));
      if (options.shelf) sidebar.append(this.#agedNotice(options.shelf));
      if (this.#remoteQuestions) sidebar.append(this.#remoteQuestions.widget);
      sidebar.append(this.#sessions.main.widget);
      // Other devices' sessions stand in the list itself; only the "listen holds the node" line is here.
      if (this.#remoteSessions) sidebar.prepend(this.#remoteSessions.sidebar);
      this._sidebarHost.child = sidebar;
    }
    this._chatHost.child = content;
    // Before any chat is shown, so the first `#show` already points it at that chat's composer.
    this.#keyboardInset = keyboardInsetFor(this);

    // **After** the content, and the order is load-bearing. The content is the template's, so it is
    // already in place — but the breakpoint still has to come after `super()` returned, and it is
    // worth saying why that is not a detail: measured on libadwaita 1.9.3, adding a breakpoint before
    // the content is set trips `adw_breakpoint_bin_add_breakpoint: assertion 'ADW_IS_BREAKPOINT_BIN
    // (self)' failed`, and the collapse then silently never happens. With the content in place first,
    // the same breakpoint sets `collapsed` on the first frame at 500 px — checked by running it, not
    // by reading it.
    this.#applyBreakpoint();
    Gtk.StyleContext.add_provider_for_display(
      this.get_display(),
      this.#toastPlace,
      Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
    // Back to the list on a narrow window (the swipe) leaves a proposed card with no row to return to:
    // that is setting it aside, and the session that proposed it is told, rather than the card waiting unseen.
    this._split.connect('notify::show-content', () => {
      const visible = this.#pool.visible;
      if (this._split.collapsed && !this._split.showContent && visible && this.#askedCards.has(visible))
        this.#showPage('closed');
    });
    if (options.firstRun) this.#showFirstRun(options.firstRun);
    if (options.notice) this.#showNotice(options.notice, options.rememberNotice);
    if (options.preferences) this.#installPreferences(app, options.preferences);
    this.#installNewChat(app);
    this.#installLogin();
    this.#installRename(app);
    this.#installReset();
    this.#installOpenParent();
    this.#installTakeOver();
    this.#installCopyId();
    this.#installOpenFolder();
    this.#installChangeFolder();
    this.#installMainSession();
    this.#installOnlyHere();
    this.#installReceivedFiles();
    this.#installMemoryUse();
    this.#installDiskUse();
    this.#installProcessorUse();
    this.#installSearch(app);
    if (options.shelf) this.#installShelf(options.shelf);
    // The keys talk to the main session, whatever is on screen (ADR 0061); a chat's own buttons talk to that chat.
    // It is brought to the front for it: a hidden chat never hears.
    options.hold?.attach({
      press: () => this.#withMain((chat) => void chat.holdPress(() => options.hold?.held === true)),
      release: () => this.#chatOnScreen()?.holdRelease(),
      cancel: () => this.#chatOnScreen()?.holdCancel(),
    });
    options.listen?.attach(() => this.#withMain((chat) => chat.toggleListening()));
    // Nothing is drawn behind a locked screen.
    this.#screenLock.onChange((locked) => {
      for (const chat of this.#pool.all) chat.setSeen(!locked);
    });
    // More sessions fit under the talk view of a tall window.
    for (const change of ['notify::default-height', 'notify::maximized', 'notify::fullscreened'] as const)
      this.connect(change, () => this.#onActivity());
    this._split.connect('notify::collapsed', () => this.#onActivity());
    this.#load(start);
    if (options.selfControl) this.#startSelfControl(options.selfControl);
    this.#applyDevHooks(options.hooks);
    this.#watchCloseRequest();
    this.#keepUnsent(app);
  }

  /**
   * Keep what is typed or queued and not sent across a restart, rewritten as it changes. On a timer and not
   * only at the end, because a killed process closes nothing; at the app's shutdown too, because Quit
   * skips the window's close-request.
   */
  #keepUnsent(app: Adw.Application): void {
    if (this.#options.unsentDir === undefined) return;
    const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
      if (!this.#closing) this.#saveUnsent();
      return GLib.SOURCE_CONTINUE;
    });
    const quit = app.connect('shutdown', () => this.#saveUnsent());
    this.connect('destroy', () => {
      GLib.source_remove(timer);
      app.disconnect(quit);
    });
  }

  #saveUnsent(): void {
    try {
      this.#drafts.save(this.#pool.all);
    } catch (error) {
      console.warn(
        `lotsman: unsent text not kept — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Nothing was found: the page that offers to fetch an agent, until there is one. */
  #showFirstRun({ setup, look, found }: NonNullable<MainWindowOptions['firstRun']>): void {
    const run: FirstRun = new FirstRun({
      setup,
      others: otherWays(look.download === null, () => void run.look()),
      onReady: () => this.#agentFound(found()),
      log: (line) => console.log(`lotsman: first agent — ${line}`),
    });
    this.#stack.add_named(run.widget, 'no-agent');
    this.connect('destroy', () => run.stop());
    void run.show(look);
    this.#showPage('no-agent');
  }

  /** There is an agent now: the window goes on as if it had been there at the start. */
  #agentFound(found: FoundAgent): void {
    if (this.#closing) return;
    const { noAgent: _noAgent, firstRun: _firstRun, ...rest } = this.#options;
    this.#options = { ...rest, ...found };
    const onPage = this.#stack.visibleChildName === 'no-agent';
    const open = this.#openRecord;
    // Every chat so far was built to send nothing.
    for (const chat of this.#pool.all.slice()) this.#retire(chat);
    if (found.notice) this.#showNotice(found.notice, this.#options.rememberNotice);
    this.#loginAction?.set_enabled(this.#mayLogin());
    if (onPage) this.#startNewChat();
    else if (open) this.#open(open);
    void this.#options.updates?.refresh();
  }

  /**
   * The chat the window's own controls and hooks speak to: the visible one, else a chat that was
   * never opened (built once, kept hidden, reused by the next open). A login or a settings page needs
   * a chat even while the `closed` page shows.
   */
  get #chat(): LotsmanChat {
    return this.#pool.visible ?? this.#pool.blank() ?? this.#buildChat();
  }

  /**
   * One more chat, hidden until `#show`. Built from the window's options, with what earlier chats
   * chose since startup — the folder, the permission mode, the read-aloud toggle — so a new chat
   * starts where the last one left off, as the single chat did.
   */
  #buildChat(main = false, joined?: HostedSession): LotsmanChat {
    const options = this.#options;
    const mainCwd = main ? this.#mainCwd() : null;
    const newChat = options.newChat
      ? { cwd: mainCwd ?? (() => this.#newChatFolder()), home: options.newChat.home }
      : null;
    // Assigned right below; the callbacks only run once the agent has something to say.
    let chat: LotsmanChat | null = null;
    // The main session's server list carries the main token; with `sessionTools: "all"` (ADR 0023) every
    // other chat's carries a token of its own, which tells the desk which session asks.
    const scope = options.mainSession ? (options.mainSession.scope?.() ?? 'all') : 'off';
    let token: string | null = null;
    let mcpServers = options.mcpServers;
    if (main && this.#mainToken !== null && options.mcpServers && scope !== 'off')
      mcpServers = withMainToken(options.mcpServers, this.#mainToken);
    else if (!main && scope === 'all' && options.mcpServers) {
      token = this.#desk.issue(() => chat?.openSessionId ?? null);
      mcpServers = withSessionToken(options.mcpServers, token);
    } else if (options.mcpServers) {
      // Every chat may ask the person (ADR 0032), even where the session tools are off for it.
      token = this.#desk.issue(() => chat?.openSessionId ?? null, true);
      mcpServers = withSessionToken(options.mcpServers, token, true);
    }
    let hosted: HostedSession | null = null;
    const service = options.sessionService;
    // The main session has its page also where nothing can listen: for writing, the last words and the sessions.
    const hearing = options.dictation?.conversation ?? (main ? noConversation() : undefined);
    const pageList = main
      ? new PageList({
          onOpen: (id) => this.#openListed(id),
          onAllChats: () => (this._split.showContent = false),
        })
      : null;
    const built = new LotsmanChat({
      ...(options.remoteBackend ? { backend: options.remoteBackend } : {}),
      ...(service && !options.remoteBackend
        ? {
            backend: (backendOptions: AgentSessionOptions) => {
              // A subagent's page is its parent's to feed: this chat joins it and starts nothing.
              const made = joined
                ? { hosted: joined, view: joined.attach(backendOptions.events) }
                : service.host(backendOptions);
              hosted = made.hosted;
              return made.view;
            },
          }
        : {}),
      agent: options.agent,
      newChat,
      ...(options.agentSource ? { agentSource: options.agentSource } : {}),
      ...(options.createSession ? { createSession: options.createSession } : {}),
      ...(options.saveWanted ? { saveWanted: options.saveWanted } : {}),
      ...(options.saveReported ? { saveReported: options.saveReported } : {}),
      ...(options.saveFolder ? { saveFolder: options.saveFolder } : {}),
      onFolder: (id, cwd) => this.#onFolder(id, cwd),
      ...(options.toAccount ? { toAccount: options.toAccount } : {}),
      ...(options.saveAccount ? { saveAccount: options.saveAccount } : {}),
      ...(options.accountsFor ? { accountsFor: options.accountsFor } : {}),
      ...(options.recentModels ? { recentModels: options.recentModels } : {}),
      onAccount: (id, account) => this.#onAccount(id, account),
      onLeftLimit: (from, account) => this.#offerToMoveOthers(from, account),
      onFolderBack: (id) => this.#continue?.folderBack(id) ?? false,
      ...(options.saveMcp ? { saveMcp: options.saveMcp } : {}),
      ...(options.appendTurns ? { appendTurns: options.appendTurns } : {}),
      ...(options.history ? { history: options.history } : {}),
      runningChildren: (id) => this.#runningChildren(id),
      onOpenSubagent: (id) => this.#openListed(id),
      onWriteToSubagent: (id) => this.#wakeParentOf(id),
      onWriteToParent: (id) => this.#writeToParentOf(id),
      ...(newChat && !options.noAgent
        ? { startOverWith: (id: string, text: string) => void this.#confirmReset(id, text) }
        : {}),
      ...(options.resolveAgent ? { resolveAgent: options.resolveAgent } : {}),
      ...(options.contextLimit ? { contextLimit: options.contextLimit } : {}),
      inheritedEnv: process.env,
      ...(options.newChatAgents ? { newChatAgents: options.newChatAgents } : {}),
      ...(options.adapterOffers?.length ? { adapterOffers: options.adapterOffers } : {}),
      // After an adapter install: the same restart `lotsman_restart` does, on the person's own click.
      restartApp: () => this.#restartApp,
      // The main session's folder is its own: it never becomes the person's next default.
      onFolderUsed: (cwd) => {
        if (main) return;
        this.#lastCwd = cwd;
        options.onFolderUsed?.(cwd);
      },
      ...(options.startFolder && !main ? { startFolder: options.startFolder } : {}),
      // The main session works where it is.
      ...(options.ownFolder && !main ? { ownFolder: options.ownFolder } : {}),
      // One memory for the window's chats, so the next New chat in any of them starts where this one did.
      newSessionMemory: () => this.#newSessionMemory,
      onNewSessionUsed: (spec) => {
        if (main) return;
        this.#newSessionMemory = rememberNewSession(this.#newSessionMemory, spec);
        options.onNewSessionMemory?.(this.#newSessionMemory);
      },
      turnContext: () => (chat ? this.#turnContextOf(chat, main) : null),
      // Where a new chat runs (ADR 0034 amendment §10); the main session stays on this device.
      ...(this.#options.remoteSessions && !main
        ? {
            newChatDevices: () => this.#deviceChoices(),
            onNewChatDevice: (index: number) => {
              const chosen = this.#deviceChoices()[index];
              if (!chosen?.id || !this.#remoteSessions) return;
              // The draft and the parent go along (#319); the text leaves this card, so it is not twice.
              const parent = chat ? this.#newChatParent.get(chat) : undefined;
              const draft = chat?.unsent ?? '';
              chat?.clearDraft();
              void this.#remoteSessions.newSession(chosen.id, {
                ...(parent ? { parent } : {}),
                ...(draft.trim() !== '' ? { draft } : {}),
              });
            },
          }
        : {}),
      ...(options.windowQuestions
        ? {
            // A subagent's question is on its parent's page too, which publishes it.
            publishQuestion: (question: PermissionQuestion, sessionId: string) =>
              chat?.isSubagent ? null : (options.windowQuestions?.publish(question.view, sessionId) ?? null),
            publishAsk: (ask: PersonAsk, sessionId: string) =>
              options.windowQuestions?.publishAsk(ask, sessionId) ?? null,
          }
        : {}),
      ...(this.#permissionMode ? { permissionMode: this.#permissionMode } : {}),
      onPermissionMode: (mode) => {
        this.#permissionMode = mode;
        const id = chat?.openSessionId;
        if (mode === 'manual' && id) this.#continue?.choseManual(id);
        options.onPermissionMode?.(mode);
      },
      ...(mcpServers ? { mcpServers } : {}),
      showTool: SHOW_TOOL,
      ...(this.#pages ? { pages: this.#pages } : {}),
      ...(options.supervisedMcpServers ? { supervisedMcpServers: options.supervisedMcpServers() } : {}),
      ...(options.mcpDefaults ? { mcpDefaults: options.mcpDefaults() } : {}),
      ...(options.mcpDefaultsKeeper ? { mcpDefaultsKeeper: options.mcpDefaultsKeeper } : {}),
      ...(options.mcpKnown ? { mcpKnown: options.mcpKnown } : {}),
      ...(options.ownMcpServers ? { ownMcpServers: options.ownMcpServers } : {}),
      ...(options.canHoldOwnMcp ? { canHoldOwnMcp: options.canHoldOwnMcp } : {}),
      ...(options.modelPolicy ? { modelPolicy: options.modelPolicy } : {}),
      ...(options.configCache ? { configCache: options.configCache } : {}),
      limitMemory: this.#limitMemory,
      commandMemory: this.#commandMemory,
      ...this.#voiceOptions(
        hearing,
        () => {
          // The agent's own notice waited for this one.
          if (this.#voiceNotices.pending) this.#onActivity();
          return this.#voiceNotices.take((id) => this.#waitsNow(id) && !(chat && this.#asksAloud(chat, id)));
        },
        main,
      ),
      ...(pageList ? { talkView: this.#talkView(() => chat, pageList) } : {}),
      // lotsman's own window: the person's own servers are theirs to add (#17).
      allowCustomProviders: true,
      // A phone scroll view keeps the end when the on-screen keyboard resizes the window.
      ...(options.priel ? { scroller: (child: Gtk.Widget) => options.priel!.newScrollView(child) } : {}),
      // On touch a drag over a word scrolls and a long press selects, as on GNOME Mobile.
      ...(options.priel ? { textGuard: (label: Gtk.Label) => options.priel!.guardText(label) } : {}),
      // The settings sheets, the task strip and the login list scroll like the transcript.
      ...(options.priel
        ? {
            scrollArea: (child: Gtk.Widget, bounds: ScrollAreaOptions) =>
              options.priel!.newScrollArea(child, bounds),
          }
        : {}),
      ...(options.noAgent ? { noAgent: options.noAgent } : {}),
      ...(options.now ? { now: options.now } : {}),
      onConversation: (record, current) => {
        if (main) this.#pinMain(record.id);
        if (chat) this.#onConversation(chat, record, current);
        if (chat) this.#settleReset(chat, record.id);
      },
      onActivity: () => this.#onActivity(),
      ...(options.updates ? { onUpdate: (state) => options.updates!.ask(this, state) } : {}),
      onAdapterInstalled: (agentId) => this.adapterChanged(agentId),
    });
    chat = built;
    const made = hosted as HostedSession | null;
    if (made) this.#hosted.set(built, made);
    if (token !== null) this.#tokens.set(built, token);
    if (main) this.#mainChats.add(built);
    if (pageList) this.#pageLists.set(built, pageList);
    built.setForeground(false);
    if (this.#screenLock.locked) built.setSeen(false);
    if (options.updates) built.setUpdates(options.updates.offers);
    for (const [agentId, at] of this.#adapterChanges) built.markAdapterChanged(agentId, at);
    this.#stack.add_child(built);
    this.#pool.add(built);
    return built;
  }

  /**
   * Speaking and listening of one chat. The engines, their models and the switches are this device's, also for a
   * session on another one: words go there as text, and its answer comes back as text.
   */
  #voiceOptions(
    hearing: ConversationEngine | undefined,
    notices?: () => string | null,
    main = false,
  ): VoiceOptions {
    const options = this.#options;
    return {
      ...(options.speech ? { speech: options.speech } : {}),
      ...(options.speechSetup ? { speechSetup: options.speechSetup } : {}),
      ...(options.speechUnavailable ? { speechUnavailable: options.speechUnavailable } : {}),
      ...(this.#readAloud !== undefined ? { readAloud: this.#readAloud } : {}),
      ...(this.#dictationAutoSend !== undefined ? { dictationAutoSend: this.#dictationAutoSend } : {}),
      ...(options.onDictationAutoSend
        ? {
            onDictationAutoSend: (on: boolean) => {
              this.#dictationAutoSend = on;
              options.onDictationAutoSend?.(on);
            },
          }
        : {}),
      onReadAloud: (on) => {
        this.#readAloud = on;
        options.onReadAloud?.(on);
      },
      ...(options.dictation ? { dictation: options.dictation } : {}),
      ...(hearing
        ? {
            conversation: {
              engine: hearing,
              ...(options.conversationIdleSeconds !== undefined
                ? { silenceSeconds: options.conversationIdleSeconds }
                : {}),
              ...(options.conversationEndOfTurnMs !== undefined
                ? { endOfTurnMs: options.conversationEndOfTurnMs }
                : {}),
              ...(options.conversationPatience ? { patience: options.conversationPatience } : {}),
              // A locked screen tells and grants nothing: whoever holds the phone is not known.
              questions: () => (this.#screenLock.locked ? 'tell' : 'answer'),
              ...(notices ? { notices } : {}),
              ...(options.fillerWords ? { fillers: options.fillerWords } : {}),
              // Only here: a session on another device keeps the model it has there.
              ...(notices && options.offerFastModel
                ? {
                    fastModel: {
                      // A chat that is deep in its work keeps its model; the main session hands work on. On a
                      // locked screen nobody sees the question.
                      due: (fresh: boolean) =>
                        (main || fresh) && !this.#screenLock.locked && options.offerFastModel!(),
                      onRefused: () => options.onFastModelRefused?.(),
                    },
                  }
                : {}),
              ...(this.#textOnly !== undefined ? { textOnly: this.#textOnly } : {}),
              onTextOnly: (on: boolean) => {
                this.#textOnly = on;
                options.onTextOnly?.(on);
              },
            },
          }
        : {}),
    };
  }

  /**
   * The adapter of `agentId` changed at `at` (now, unless the host knows when the manifest was written):
   * installed or updated from this window, or found changed on disk. Every chat whose agent process is
   * older offers to restart it (issue #433), a chat built later included, and the host re-reads that
   * agent's options.
   */
  adapterChanged(agentId: string, at: string = new Date().toISOString()): void {
    this.#adapterChanges.set(agentId, at);
    for (const chat of this.#pool.all) chat.markAdapterChanged(agentId, at);
    this.#options.onAdapterChanged?.(agentId);
  }

  /**
   * Settings came from another device, or were taken back (ADR 0070): what this window keeps of them follows. An open
   * chat reads the speech service and the pauses anew each time; the next chat starts with the rest. Its mode stays.
   */
  settingsCopied(settings: Settings): void {
    const { conversationIdleSeconds: _idle, conversationEndOfTurnMs: _end, ...others } = this.#options;
    this.#options = {
      ...others,
      ...(settings.conversationIdleSeconds === undefined
        ? {}
        : { conversationIdleSeconds: settings.conversationIdleSeconds }),
      ...(settings.conversationEndOfTurnMs === undefined
        ? {}
        : { conversationEndOfTurnMs: settings.conversationEndOfTurnMs }),
    };
    if (this.#readAloud !== undefined) this.#readAloud = settings.readAloud === true;
    if (this.#textOnly !== undefined) this.#textOnly = settings.textOnly === true;
    if (this.#dictationAutoSend !== undefined) this.#dictationAutoSend = settings.dictationAutoSend !== false;
    if (this.#permissionMode !== undefined) this.#permissionMode = settings.permissionMode ?? 'manual';
    this.#newSessionMemory = settings.newChat ?? EMPTY_NEW_SESSION_MEMORY;
    for (const chat of this.#pool.all) chat.hearingChanged();
  }

  /** Another device wants to copy settings here; `null` is a no. */
  async askForCopy(card: CopyCard): Promise<CopyYes | null> {
    return this.#closing ? null : askForCopy(this, card, COPY_CARD_MS);
  }

  /** How a copy from another device ended. */
  say(heading: string, body: string): void {
    this.#say(heading, body);
  }

  /** Put `chat` on screen; the one it replaces goes quiet and keeps running. */
  #show(chat: LotsmanChat): void {
    this.#remoteSessions?.hide();
    this.#syncTakeOver();
    const previous = this.#pool.visible;
    if (previous && previous !== chat) previous.setForeground(false);
    if (previous && previous !== chat) this.#setAside(previous);
    this.#pool.show(chat);
    this.#stack.visibleChild = chat;
    this.#keyboardInset?.follow(chat.keyboardTargets);
    chat.setForeground(true);
    // A chat built before the toggle moved in another one still has the old setting.
    if (this.#readAloud !== undefined && chat.readAloudOffered && chat.readAloudOn !== this.#readAloud)
      chat.setReadAloud(this.#readAloud);
    if (this.#textOnly !== undefined) chat.setTextOnly(this.#textOnly);
    const once = this.#onceMain;
    this.#onceMain = null;
    if (this.#mainChats.has(chat)) once?.(chat);
    this.#onActivity();
  }

  /** One of the window's own pages instead of a chat. */
  #showPage(name: 'closed' | 'no-agent' | 'remote'): void {
    if (name !== 'remote') this.#remoteSessions?.hide();
    // The session menu names the remote session now: Rename and Start Over have no local one to act on.
    else this.#setOpenRecord(null);
    this.#syncTakeOver();
    const previous = this.#pool.visible;
    previous?.setForeground(false);
    this.#pool.hide();
    if (previous) this.#setAside(previous);
    this.#stack.visibleChildName = name;
    this.#keyboardInset?.follow(null);
    this.#onActivity();
  }

  /**
   * A chat's turn, queue or question moved, or another chat came to the front: redraw the sidebar
   * marks and the banner and look for chats to retire — once per burst, on idle, because a streamed
   * answer reports a state move on every chunk.
   */
  #onActivity(): void {
    if (this.#activitySource !== null || this.#closing) return;
    this.#activitySource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this.#activitySource = null;
      // A short one may be over before the host is looked at again (`#watchHost`).
      const started = this.#pool.all.flatMap((chat) => chat.runningSubagents);
      this.#admitSubagents(started.filter((id) => !this.#seenSubagents.has(id)));
      for (const id of started) this.#seenSubagents.add(id);
      this.#showActivity();
      // Before the desk looks: what it finds is for the conversation that is on now.
      const talking = this.#talkingChat();
      this.#voiceNotices.talking(talking ? talking.openSessionId : undefined, (id) =>
        this.#desk.workingFor(id),
      );
      for (const chat of this.#pool.all) {
        this.#watchAgent(chat);
        if (chat.openSessionId && !this.#diedAtWork.has(chat)) this.#desk.observe(chat.openSessionId);
      }
      this.#continue?.observe();
      // A message brings an archived session back: seen at once here, and within two seconds elsewhere.
      const shown = this.#pool.visible;
      if (shown?.turnRunning && shown.openSessionId && this.#sessions.main.isArchived(shown.openSessionId))
        this.#syncStore();
      this.#tellAloud(talking);
      this.#showPageList();
      this.#deliverNotices();
      this.#nameFinished();
      // An agent's start that failed is answered now ("did not start", which is then true), so the
      // chat is no longer pending and the usual rules retire it once its failure was seen.
      for (const chat of Array.from(this.#proposed.keys()))
        if (!this.#askedCards.has(chat) && !this.#pageStarts.has(chat) && startFailed(chat))
          this.#settleProposal(chat, null, startFailure(chat));
      this.#waitingBanner.revealed = this.#cutByHost === null && this.#waitingHidden() !== undefined;
      this.#scheduleSweep();
      return GLib.SOURCE_REMOVE;
    });
  }

  /** An agent that dies at work may be the first of a whole shutdown: its session is not over yet. */
  #watchAgent(chat: LotsmanChat): void {
    const working = chat.turnRunning || chat.tasksRunning;
    const gone = agentDied(chat.snapshot.attachment);
    if (!this.#diedAtWork.observe(chat, { working, gone })) return;
    const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AGENT_GONE_GRACE_MS, () => {
      this.#graceSources.delete(source);
      this.#onActivity();
      return GLib.SOURCE_REMOVE;
    });
    this.#graceSources.add(source);
  }

  /**
   * Go to a question's card (ADR 0034): open the session it waits in, then scroll to the card and focus
   * it. The route is decided in core (`routeTarget`); a target with nowhere to go leaves the window as is.
   */
  #jumpToQuestion(target: QuestionTarget): void {
    const { device, sessionId } = target;
    const remote = this.#remoteSessions;
    // Its session may be younger than the list, which is asked for rarely while nobody looks.
    if (device !== null && remote && !remote.has(device, sessionId))
      void remote.refresh([device]).then(() => this.#goToQuestion(target));
    else this.#goToQuestion(target);
  }

  #goToQuestion(target: QuestionTarget): void {
    const remote = this.#remoteSessions;
    const route = routeTarget(target, {
      hasLocal: (id) => this.#pool.find(id) !== undefined || this.#records.some((record) => record.id === id),
      ...(remote ? { hasRemote: (device: string, id: string) => remote.has(device, id) } : {}),
    });
    if (route.kind === 'remote') {
      this.#sessions.select(remoteKey(route.device, route.sessionId));
      void remote?.open(route.device, route.sessionId, route.question);
      return;
    }
    if (route.kind !== 'local') return;
    const chat = this.#pool.find(route.sessionId);
    const record = this.#sessions.select(route.sessionId);
    if (chat !== this.#pool.visible) {
      if (record) this.#open(record);
      else if (chat) this.#show(chat);
    }
    this._split.showContent = true;
    // After the open has put the chat on screen: its transcript has to be allocated to scroll.
    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this.#pool.find(route.sessionId)?.revealQuestion(route.question);
      return GLib.SOURCE_REMOVE;
    });
  }

  /** `LOTSMAN_APP_REMOTE_CARD`: jump to the first remote card once known, then maybe press `label`. */
  #remoteCardHook(label: string, prompt?: string): void {
    const pane = this.#remoteSessions!;
    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
      const card = pane.firstCard();
      if (!card) return GLib.SOURCE_CONTINUE;
      if (label === 'new') {
        // "Run where?" on that device, its first agent and the folder it suggests (plan 4.5).
        console.log(`lotsman: LOTSMAN_APP_REMOTE_CARD — new session on ${card.device}`);
        void pane.newSession(card.device).then(() => {
          const pressed = pane.press(_('Start'));
          console.log(`lotsman: LOTSMAN_APP_REMOTE_CARD — ${pressed ? 'started' : 'no start button'}`);
        });
      } else {
        console.log(`lotsman: LOTSMAN_APP_REMOTE_CARD — showing ${card.question} on ${card.device}`);
        this.#jumpToQuestion({ device: card.device, sessionId: card.sessionId, question: card.question });
      }
      if (prompt !== undefined)
        GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
          const sent = pane.send(prompt);
          console.log(`lotsman: LOTSMAN_APP_REMOTE_PROMPT — ${sent}`);
          return sent === 'ignored' ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
      if (label !== 'open' && label !== 'new')
        GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
          const pressed = pane.press(label);
          console.log(`lotsman: LOTSMAN_APP_REMOTE_CARD — ${pressed ? 'pressed' : 'no button'} ${label}`);
          return GLib.SOURCE_REMOVE;
        });
      return GLib.SOURCE_REMOVE;
    });
  }

  /** The row marks: the host's live sessions, overlaid by this window's own chats. */
  #showActivity(): void {
    // A live chat knows better than the list's copy of the record, and is remembered once it is retired.
    for (const chat of this.#pool.all)
      if (chat.openSessionId) this.#lastTurnFailed.set(chat.openSessionId, chat.lastTurnFailed);
    const failed = this.#records
      .filter((record) => this.#lastTurnFailed.get(record.id) ?? record.lastTurnFailed === true)
      .map((record) => [record.id, 'failed'] as const);
    this.#sessions.setActivity(
      new Map<string, RowActivity>([
        ...failed,
        ...(this.#continue?.marks() ?? []),
        ...this.#hostActivity,
        ...this.#pool.activity(),
        // What the chats show is what they were doing when it ended.
        ...[...(this.#cutByHost ?? [])].map((id) => [id, 'queued'] as const),
      ]),
      this.#pool.endable(),
      this.#hostAgents,
    );
    const view = this.#continue?.view;
    if (view) for (const strip of this.#continueStrips) strip.show(view, this.#cutByHost?.size ?? null);
  }

  /**
   * Ask the host every 2 s which sessions run or wait. A live id the list does not have yet (started in
   * `listen` after this window read the store) reloads the list once; a subagent's is read alone.
   */
  #watchHost(
    read: () => Promise<readonly LiveEntry[]>,
    memory: MainWindowOptions['memoryState'] = () => MEMORY_FINE,
  ): void {
    let busy = false;
    const asked = new Set<string>();
    const tick = (): void => {
      if (busy || this.#closing) return;
      busy = true;
      read()
        .then((entries) => {
          if (this.#closing) return;
          const next = liveActivity(entries);
          // Once per id: a live session the store does not list (another profile's) must not reload every tick.
          const unknown = entries
            .map(({ id }) => id)
            .filter((id) => !this.#records.some((record) => record.id === id) && !asked.has(id));
          for (const entry of entries) asked.add(entry.id);
          const agents = new Set(entries.flatMap((entry) => (entry.agent ? [entry.id] : [])));
          const same =
            next.size === this.#hostActivity.size &&
            [...next].every(([id, mark]) => this.#hostActivity.get(id) === mark) &&
            agents.size === this.#hostAgents.size &&
            [...agents].every((id) => this.#hostAgents.has(id));
          const ended = [...this.#hostActivity.keys()].filter((id) => !next.has(id));
          this.#hostActivity = next;
          this.#hostAgents = agents;
          // A session no chat here holds reports to whoever started it through this look alone.
          for (const id of this.#awaited.splice(0)) {
            this.#desk.awaitEnd(id);
            ended.push(id);
          }
          for (const id of new Set([...ended, ...next.keys()]))
            if (!this.#pool.find(id)) this.#desk.observe(id);
          this.#desk.lookAtSent();
          if (!this.#admitSubagents(unknown)) this.#refreshSessions();
          if (!same) this.#showActivity();
        })
        .then(() => this.#lookAtShelf())
        .then(async () => this.#showMemory(await memory()))
        .catch(() => undefined)
        .finally(() => (busy = false));
    };
    tick();
    this.#hostTimer = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      2,
      () => (tick(), GLib.SOURCE_CONTINUE),
    );
  }

  /** What of other devices' sessions can be seen now. */
  #remoteView(): RemoteView {
    return {
      window: inSight({
        mapped: this.get_mapped(),
        suspended: this.suspended,
        locked: this.#screenLock.locked,
      }),
      list: !this._split.collapsed || !this._split.showContent,
      page: this.#stack.visibleChildName === 'remote',
    };
  }

  /** Whether a question's card is in front of the person now: its strip row is then not repeated. */
  #isOnScreen(target: QuestionTarget): boolean {
    if (!this.isActive || (this._split.collapsed && !this._split.showContent)) return false;
    if (target.device === null) return this.#pool.visible?.holdsQuestion(target.question) === true;
    return (
      this.#stack.visibleChildName === 'remote' &&
      this.#remoteSessions?.holdsQuestion(target.device, target.sessionId, target.question) === true
    );
  }

  /** A hidden chat that waits. Not the parent of the subagent on screen, whose question is right there. */
  #waitingHidden(): LotsmanChat | undefined {
    const shown = this.#pool.visible;
    const parent = shown?.isSubagent && shown.awaitingPerson ? this.#openRecord?.parent : undefined;
    const page = this.#mainPage();
    return this.#pool.waitingHidden(
      (chat) =>
        (parent !== undefined && chat.openSessionId === parent) ||
        (page !== null && this.#onPage(page, chat)),
    );
  }

  /** The banner's Open: show the hidden chat that waits, the way its sidebar row would. */
  #openWaiting(): void {
    const chat = this.#waitingHidden();
    if (!chat) return;
    if (this.#pageStarts.delete(chat)) {
      this.#showProposal(chat);
      return;
    }
    const id = chat.openSessionId;
    const record = id === null ? undefined : this.#sessions.select(id);
    if (record) {
      this.#open(record);
      return;
    }
    // A new chat asked before its session was filed: it has no row to go through.
    this.#awaitedOpen = null;
    this.#setOpenRecord(null);
    this.#sessions.clearSelection();
    this.#show(chat);
    this._contentPage.title = APP_NAME;
    this._contentHeader.showTitle = false;
    this._split.showContent = true;
  }

  /**
   * Retire the hidden idle chats, on idle rather than inside the chat's own callback: the queue drains
   * on idle too, and shutting a chat down from inside its own snapshot handler would end the agent
   * under the call that reported it.
   */
  #scheduleSweep(): void {
    if (this.#sweepSource !== null || this.#closing) return;
    this.#sweepSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this.#sweepSource = null;
      // A fresh chat that holds a place (ADR 0029) stays until its first prompt: it owns no process.
      for (const chat of this.#pool.retirable()) {
        if (this.#holdsPlace(chat)) continue;
        // It may have finished since the last look, and nobody looks at it again: who started it is told now.
        if (chat.openSessionId && !this.#diedAtWork.has(chat)) this.#desk.observe(chat.openSessionId);
        this.#retire(chat);
      }
      return GLib.SOURCE_REMOVE;
    });
  }

  /** Shut a hidden chat's agent down and drop the widget, keeping its unsent text for the next open. */
  #retire(chat: LotsmanChat, keepDraft = true): void {
    this.#pool.remove(chat);
    this.#pageStarts.delete(chat);
    if (chat === this.#blankMain) this.#blankMain = null;
    this.#parkToken(chat);
    this.#settleProposal(chat, null);
    this.#newChatParent.delete(chat);
    this.#resetSlots.delete(chat);
    this.#carry.delete(chat);
    const id = chat.openSessionId;
    if (keepDraft && id !== null) this.#drafts.keep(id, chat.unsent);
    if (id !== null) this.#lastMode.set(id, chat.permissionMode);
    const done = chat
      .shutdown()
      .catch((error: unknown) =>
        console.log(`lotsman: retiring a chat — ${error instanceof Error ? error.message : String(error)}`),
      )
      .then(() => this.#release(chat))
      .finally(() => {
        this.#retiring.delete(chat);
        this.#drop(chat);
      });
    this.#retiring.set(chat, done);
  }

  /** Take a chat that is over out of the window, and out of memory. */
  #drop(chat: LotsmanChat): void {
    this.#stack.remove(chat);
    chat.release();
  }

  /** End a gone chat's hosted session (plan session-host 3.6): the chat detached, the agent goes too. */
  async #release(chat: LotsmanChat): Promise<void> {
    const hosted = this.#hosted.get(chat);
    if (!hosted) return;
    this.#hosted.delete(chat);
    await this.#options.sessionService?.release(hosted);
  }

  // ─── the session tools (ADR 0021 stage 2) ────────────────────────────────────────────────────

  /**
   * What the desk may do here (`desk-host.ts`): the window's chats for what only a window can do, the
   * session host for a session no chat of this window holds (`listen`'s, or one a closed chat left).
   */
  #sessionHost(): SessionHost {
    const service = this.#options.sessionService;
    const hostCancel = this.#options.hostCancel;
    return deskHost(
      {
        heads: () => {
          try {
            return this.#options.listed.heads();
          } catch {
            return this.#records.map(listedOf);
          }
        },
        head: (id) => {
          try {
            return this.#options.listed.head(id);
          } catch {
            return this.#records.filter((record) => record.id === id).map(listedOf)[0];
          }
        },
        record: (id) => this.#stored(id),
        ending: (id) => this.#options.listed.ending(id),
        devices: () => this.#deskDevices(),
        agentsOn: async (device) => (await this.#remoteSessions?.infoNow(device))?.agents ?? [],
        startOn: (device, start, prompt, parent) => this.#startOnDevice(device, start, prompt, parent),
        talkOn: (device, id, text, from, waitMs) => {
          const pane = this.#remoteSessions;
          if (!pane) return Promise.reject(new Error('no device node runs here'));
          return pane.talkHeadless(device, id, text, from, waitMs, this.#options.agent);
        },
        listOn: (device) =>
          this.#remoteSessions?.listFor(device) ?? Promise.reject(new Error('no device node runs here')),
        readOn: (device, id) =>
          this.#remoteSessions?.readFor(device, id) ?? Promise.reject(new Error('no device node runs here')),
        chat: (id) => {
          const chat = this.#liveChat(id);
          return chat ? liveOf(chat) : null;
        },
        cancelChat: (id) => {
          const chat = this.#liveChat(id);
          if (!chat) return null;
          if (!chat.turnRunning) return false;
          chat.stop();
          return true;
        },
        // No picker list when only one agent is offered: that one, the window's own, is still startable.
        agents: () =>
          this.#newChatAgents.length
            ? this.#newChatAgents
            : [
                {
                  id: this.#options.agent.id,
                  source: this.#options.agentSource ?? 'host',
                  label: this.#options.agent.title ?? this.#options.agent.id,
                },
              ],
        defaultCwd: () => this.#newChatFolder(),
        mcpServers: () => this.#mcpOffers(),
        canHoldOwnMcp: (agentId) => this.#options.canHoldOwnMcp?.(agentId) ?? true,
        ownMcp: (agentId, cwd, account) =>
          (
            this.#options.ownMcpServers?.(
              { id: agentId, title: agentId, program: agentId, args: [], ...(account ? { account } : {}) },
              cwd,
            ) ?? []
          )
            .filter((entry) => entry.enabled)
            .map(({ name, source = '' }) => ({ name, source })),
        mcpOfChat: (id) => (id === null ? this.#freshMain() : this.#liveChat(id))?.mcpServersOn ?? null,
        switchOn: (id, server) => {
          const chat = this.#liveChat(id);
          if (!chat?.switchMcpServer(server, true)) return 'impossible';
          return chat.mcpChangeWaits ? 'waits' : 'on';
        },
        shows: (id) => this.#liveChat(id) !== undefined,
        changeAccount: async (id, account) => (await this.#chatToMove(id)).moveToAccount(account),
        changeFolder: async (id, folder) => {
          const chat = this.#liveChat(id);
          if (!chat) throw new Error('its chat is not open.');
          await chat.moveToFolder(folder);
        },
        ...(this.#options.ownFolder ? { ownFolder: this.#options.ownFolder.desk } : {}),
        // A top-level session on purpose (`root`) gets no parent; otherwise the asking session, or the pin.
        start: (spec, prompt, ask, parent, root, asksFor) =>
          this.#proposeStart(spec, prompt, ask, root ? null : (parent ?? this.#mainPin), asksFor),
        ...(this.#options.processor
          ? { holdStart: this.#options.processor.hold, dropStart: this.#options.processor.takeBack }
          : {}),
        send: (id, text, interrupt) => this.#sendTo(id, text, interrupt === true),
        missingFolder: (id) => this.#missingFolder(id),
        // ADR 0032: the asking session's own chat shows the card; a session without a live chat is not asked.
        ask: async (id, ask) => {
          const chat = this.#liveChat(id);
          if (!chat) return { kind: 'not-answered', why: 'the asking session has no open chat' };
          return chat.askPerson(ask);
        },
        end: (id) => this.#endSession(id),
        // The model the live main chat runs. A retired one's is not known, and unknown counts as free.
        mainModel: () => {
          const main = this.#mainPin === null ? this.#freshMain() : this.#pool.find(this.#mainPin);
          return main ? modelInUse(main.configOptions) : null;
        },
        modelOf: (id) => {
          const chat = this.#pool.find(id);
          return chat ? modelInUse(chat.configOptions) : null;
        },
        // The same cache New chat's card reads: what each agent offered when it last answered. Never what it
        // offered on another account: the agent's own mode decides whether a start is asked about, and
        // each account's folder has its own.
        offered: (agentId, account) => this.#options.configCache?.read(agentKey(agentId, account)) ?? null,
        rename: (id, title) => this.#applyTitle(id, title),
        reset: (id, note) => {
          this.#resetWishes.set(id, note);
          this.#watchResets();
        },
      },
      {
        status: (id) => service?.status(id) ?? this.#hostActivity.get(id) ?? null,
        cancel: (id) => {
          const hosted = service?.find(id);
          if (hosted) {
            if (!hosted.controller.turnRunning) return false;
            hosted.controller.stop();
            return true;
          }
          if (this.#hostActivity.get(id) !== 'running' || !hostCancel) return false;
          hostCancel(id);
          return true;
        },
        ...(this.#options.hostVouch ? { vouch: this.#options.hostVouch } : {}),
      },
      this.#options.sessionEnded,
    );
  }

  /**
   * A start from the desk: a chat of its own with the spec on its card and the prompt as its first
   * message. Asked, it is shown, and runs only when the person sends it; not asked, it starts hidden
   * and shows up in the list like any other conversation. Resolves with the session id, or `null` when
   * it could not be filled, or the person set it aside (New chat over it, retired, window closed).
   */
  #proposeStart(
    spec: NewSessionSpec,
    prompt: string,
    ask: boolean,
    parent: string | null,
    asksFor: readonly string[] = [],
  ): Promise<string | null> {
    if (this.#options.newChat === null || this.#options.noAgent || this.#closing)
      return Promise.resolve(null);
    const chat = this.#buildChat();
    // An `Error` is a start that failed; its message is the failure kind the desk tells the asking agent.
    const settled = new Promise<string | null>((resolve, reject) =>
      this.#proposed.set(chat, (outcome) => (outcome instanceof Error ? reject(outcome) : resolve(outcome))),
    );
    // The tree (ADR 0023): `#onConversation` writes the parent in the same step that files the record,
    // so the row never shows up as a session of its own first.
    if (parent !== null) this.#newChatParent.set(chat, parent);
    const discard = (): void => {
      this.#newChatParent.delete(chat);
      this.#settleProposal(chat, null);
      this.#revokeToken(chat);
      this.#pool.remove(chat);
      this.#drop(chat);
    };
    if (spec.supervised) {
      void chat.startSupervised(spec, prompt).then((sent) => {
        if (!sent) discard();
      });
      return settled;
    }
    if (spec.worktree) {
      void chat.proposeInWorktree(spec, prompt, !ask, asksFor).then((filled) => {
        if (!filled) {
          // Said as a failure: nobody set it aside.
          this.#settleProposal(chat, null, 'folder');
          discard();
        } else if (ask) this.#offerStart(chat, { spec, prompt, asksFor, parent });
      });
      return settled;
    }
    if (!chat.proposeNewChat(spec, prompt, !ask, asksFor)) {
      discard();
      return settled;
    }
    if (ask) this.#offerStart(chat, { spec, prompt, asksFor, parent });
    return settled;
  }

  /**
   * A filled card waits for the person. It takes the screen, as before, unless that would end what they are doing by
   * voice or on the main session's page: then it waits there, as a question that a tap answers, or a "ja" where the
   * voice can say it all (`speakStart`).
   */
  #offerStart(chat: LotsmanChat, start: PageStart): void {
    const shown = this.#pool.visible;
    if (!shown || !(shown.listening || shown.recording || shown.face === 'talk')) {
      this.#showProposal(chat);
      return;
    }
    if (this.#closing) return;
    this.#pageStarts.set(chat, start);
    this.#onActivity();
  }

  /** Yes or No to a proposed start that waits on the page. No is setting it aside, and is told like that. */
  #answerStart(chat: LotsmanChat, yes: boolean): void {
    const start = this.#pageStarts.get(chat);
    if (!start) return;
    this.#pageStarts.delete(chat);
    if (yes) {
      chat.clearDraft();
      chat.prompt(start.prompt);
    } else this.#retire(chat);
    this.#onActivity();
  }

  /** A proposed start as one of the questions of the page or the conversation in `stage`. */
  #startQuestion(chat: LotsmanChat, start: PageStart, sessions: readonly SessionToName[]): QuestionElsewhere {
    const { spec, prompt, asksFor } = start;
    const offered = this.#options.configCache?.read(agentKey(spec.agent.id, spec.agent.account)) ?? null;
    const model = spec.model === undefined ? null : offeredName(offered, spec.model);
    const agent = findNewChatAgent(this.#newChatAgents, spec.agent);
    const label = this.#newChatAgents[agent]?.label ?? spec.agent.id;
    return {
      id: `start ${this.#startId(chat)}`,
      cwd: spec.cwd,
      from: null,
      title: spec.title ?? _('New session'),
      said: speakStart(spec, {
        agent: label,
        model,
        agentMode: agentModeOf(offered),
        asksFor,
        known: knownFolder(
          spec.cwd,
          mainSessionLimits(this.#options.mainSession?.settings()).roots,
          this.#records,
        ),
        others: sessions,
      }),
      answer: (option) => this.#answerStart(chat, option === HOST_YES),
      card: () =>
        buildStartCard(
          {
            spec,
            agent: label,
            model: model ?? spec.model ?? null,
            prompt,
            asksFor,
            home: this.#options.newChat?.home ?? null,
          },
          {
            answer: (yes) => this.#answerStart(chat, yes),
            full: () => {
              if (this.#pageStarts.delete(chat)) this.#showProposal(chat);
            },
          },
        ),
    };
  }

  readonly #startIds = new WeakMap<LotsmanChat, number>();
  #startsCounted = 0;
  #startId(chat: LotsmanChat): number {
    const id = this.#startIds.get(chat) ?? ++this.#startsCounted;
    this.#startIds.set(chat, id);
    return id;
  }

  /** A filled card that waits for the person. */
  #showProposal(chat: LotsmanChat): void {
    if (this.#closing) return;
    this.#askedCards.add(chat);
    this.#awaitedOpen = null;
    this.#setOpenRecord(null);
    this.#sessions.clearSelection();
    this.#show(chat);
    this._contentPage.title = APP_NAME;
    this._contentHeader.showTitle = false;
    this._split.showContent = true;
  }

  /**
   * A retired chat's token stays valid for its session: the agent behind it may run on (hosted by
   * `lotsman listen`) or be attached again with the same token in its MCP server's environment.
   */
  #parkToken(chat: LotsmanChat): void {
    const token = this.#tokens.get(chat);
    if (token === undefined) return;
    this.#tokens.delete(chat);
    this.#desk.park(token);
  }

  /** Forget a gone chat's session token, so a request that proves it is refused. */
  #revokeToken(chat: LotsmanChat): void {
    const token = this.#tokens.get(chat);
    if (token === undefined) return;
    this.#tokens.delete(chat);
    this.#desk.revoke(token);
  }

  /**
   * The title a start named, stored like a rename, so the row and the header show it at once. Before
   * this, `spec.title` was dropped and the first message named the session. Throws what the store throws.
   */
  #applyTitle(id: string, title: string): void {
    const renameSession = this.#options.renameSession;
    if (!renameSession) return;
    const renamed = renameSession(id, title);
    this.#list(this.#records.map((record) => (record.id === id ? renamed : record)));
    this.#sessions.setSessions(this.#records);
    this.#showActivity();
    if (this.#openRecord?.id === id) {
      this.#setOpenRecord(renamed);
      this.#nameContent(renamed);
    }
  }

  /**
   * A proposed card the person left without sending: declined and retired. The desk tells the main
   * session (`declinedLine`), so a dismissed card never vanishes silently or keeps a place at the limit.
   */
  #setAside(chat: LotsmanChat): void {
    if (!this.#askedCards.has(chat) || chat.turnRunning || chat.openSessionId !== null) return;
    this.#askedCards.delete(chat);
    this.#retire(chat);
  }

  /**
   * Name the sessions whose turn this window watched end and that still need a name (ADR 0039). Runs on
   * the activity tick; the store is read only for a session not tried yet, and a job runs once per
   * session per run. The job runs after the turn, so it never delays an answer. A turn counts when a tick
   * saw it running: an agent answers over a pipe, so the idle tick always runs while it waits.
   */
  #nameFinished(): void {
    const nameSession = this.#options.nameSession;
    const nameRecord = this.#options.nameRecord;
    if (!nameSession || !nameRecord) return;
    for (const chat of this.#pool.all) {
      if (chat.turnRunning) {
        this.#ranTurn.add(chat);
        continue;
      }
      const id = chat.openSessionId;
      if (id === null || !this.#ranTurn.has(chat) || this.#namingTried.has(id)) continue;
      const listed = this.#records.find((record) => record.id === id);
      // An agent's title may be the start of the first prompt, which the list does not hold.
      const unsure = listed?.agentTitle !== undefined && !listed.title;
      if (!listed || !(unsure || needsNaming(listed))) continue;
      this.#namingTried.add(id);
      const record = this.#fresh(listed);
      const failed = (error: unknown): void =>
        console.log(`lotsman: naming ${id} — ${error instanceof Error ? error.message : String(error)}`);
      void nameSession(record, modelInUse(chat.configOptions)).then((naming) => {
        if (!naming || this.#closing) return;
        let named: SessionRecord;
        try {
          named = nameRecord(id, naming);
        } catch (error) {
          failed(error);
          return;
        }
        this.#list(this.#records.map((existing) => (existing.id === id ? named : existing)));
        this.#sessions.setSessions(this.#records);
        this.#showActivity();
        if (this.#openRecord?.id === id) {
          this.#setOpenRecord(named);
          this.#nameContent(named);
        }
      }, failed);
    }
  }

  /** Answer the desk for a proposed start: its id, `null` for nothing started, or why the start failed. */
  #settleProposal(chat: LotsmanChat, id: string | null, failure?: string): void {
    this.#askedCards.delete(chat);
    const resolve = this.#proposed.get(chat);
    if (!resolve) return;
    this.#proposed.delete(chat);
    resolve(failure === undefined ? id : new Error(failure));
  }

  /** The folder of session `id`, when it is gone. An agent that runs has the session, wherever its folder went. */
  #missingFolder(id: string): string | null {
    const cwd = this.#records.find((record) => record.id === id)?.cwd;
    const runs = this.#pool.find(id)?.agentRunning === true || this.#hostAgents.has(id);
    return cwd !== undefined && !runs && folderGone(cwd) ? cwd : null;
  }

  /** Send for the desk: to the live chat, or to a retired one reopened hidden (`session/load`). */
  #sendTo(id: string, text: string, interrupt = false): 'sent' | 'queued' | 'steering' | 'interrupting' {
    // A session the last copy left is woken by the rules of ADR 0045, whoever writes to it.
    if (this.#continue?.holds(id)) {
      this.#desk.holdMessage(id, text);
      return 'queued';
    }
    if (this.#continue?.wake(id, text)) return 'sent';
    let chat = this.#liveChat(id);
    if (!chat) {
      if ([...this.#retiring.keys()].some((retiring) => retiring.openSessionId === id))
        throw new Error('Refused: that session is still shutting down. Try again in a moment.');
      // It works in `listen` and no chat here holds it: a prompt would be dropped there, so it waits.
      if (this.#hostActivity.has(id)) {
        this.#desk.holdMessage(id, text);
        return 'queued';
      }
      const record = this.#stored(id);
      if (!record) throw new Error(`Refused: no session ${id}.`);
      chat = this.#openStored(record);
    }
    const sent = chat.send(text);
    if (sent === 'ignored') throw new Error('Refused: that session cannot take a message now.');
    // The chat's own "Send now": the same cancel as Stop, and the queue keeps its order.
    // `interrupting` only when a cancel went out: a dictation of the person still being transcribed
    // at the head of the line is waited for, and the message is then what it is, queued.
    if (interrupt && sent === 'queued') {
      const how = chat.sendNow();
      if (how === 'interrupting' || how === 'steering') return how;
    }
    return sent;
  }

  /** End a session for the desk: its chat goes, its agent is shut down, its record stays. */
  async #endSession(id: string): Promise<void> {
    this.#resetWishes.delete(id);
    const chat = this.#liveChat(id);
    if (chat) {
      if (chat === this.#pool.visible) this.#showPage('closed');
      this.#retire(chat);
      await this.#retiring.get(chat);
    }
    // With the sessions in `listen` the chat was a viewer, and its going ends nothing that is at work.
    await this.#options.hostEnd?.(id);
  }

  // ─── the main session (ADR 0021 stage 3) ────────────────────────────────────────────────────

  /** A chat on the stored conversation, with the words left unsent in it. Starts no agent. */
  #openStored(record: SessionRecord): LotsmanChat {
    const chat = this.#chatFor(record);
    chat.open(record);
    // What a notice would wake it in is what the person sees when they open it first.
    const mode = this.#continue?.staysManual(record.id)
      ? 'manual'
      : this.#continue?.restsInAuto(record.id)
        ? 'auto'
        : null;
    if (mode !== null) void chat.setSessionMode(mode).catch(() => {});
    const draft = this.#drafts.take(record.id);
    if (draft !== '') chat.restoreDraft(draft);
    return chat;
  }

  /** A chat to open `record` in: the main session gets one built as the main one, any other a plain one. */
  #chatFor(record: SessionRecord): LotsmanChat {
    const { id } = record;
    // With a host in another process the chat joins there, as for any session (`RemoteBackend`). Here a phone
    // may have opened it: a second controller would start a second agent on it.
    const service = this.#options.remoteBackend ? undefined : this.#options.sessionService;
    const joined = isAgentChild(record) ? service?.join(id) : service?.find(id);
    const main = id === this.#mainPin && this.#options.mainSession !== undefined;
    if (joined || main) return this.#buildChat(main, joined);
    return this.#pool.blank() ?? this.#buildChat();
  }

  /** The main session's folder, created on first use so its agent can start in it. */
  #mainCwd(): string | null {
    const main = this.#options.mainSession;
    if (!main) return null;
    const cwd = mainSessionCwd(main.settings(), main.dataDir);
    GLib.mkdir_with_parents(cwd, 0o700);
    return cwd;
  }

  /** The main chat filed its session: that is the main session now, for this window and the next. */
  #pinMain(id: string): void {
    const main = this.#options.mainSession;
    if (!main || id === this.#mainPin) return;
    try {
      writeMainPin(main.pinFile, DEFAULT_MAIN_SESSION_KEY, id);
    } catch (error) {
      console.log(`lotsman: main session pin — ${error instanceof Error ? error.message : String(error)}`);
    }
    this.#mainPin = id;
    this.#sessions.setMainId(id);
  }

  /**
   * `win.main-session`: the header menu's "Main session". Opens the pinned one, or starts a new one in
   * its own folder when nothing is pinned or the pinned record is gone; its first prompt pins it.
   */
  #installMainSession(): void {
    if (!this.#options.mainSession) return;
    const action = new Gio.SimpleAction({ name: 'main-session', enabled: this.#options.newChat !== null });
    action.connect('activate', () => this.#openMain());
    this.add_action(action);
  }

  /**
   * `win.only-this-device`: the menu's *Only this device* (ADR 0034 amendment §8) hides the rows of
   * other devices. Memory only, off by default; without a device pane the entry shows insensitive.
   */
  #installOnlyHere(): void {
    if (!this.#options.remoteSessions) return;
    const action = Gio.SimpleAction.new_stateful('only-this-device', null, GLib.Variant.new_boolean(false));
    action.connect('change-state', (_action, value) => {
      const on = value?.get_boolean() ?? false;
      action.set_state(GLib.Variant.new_boolean(on));
      this.#sessions.setOnlyHere(on);
    });
    this.add_action(action);
  }

  /**
   * `win.received-files` (ADR 0036 §3): the inbox of files paired devices sent. *Attach* goes to the
   * chat on screen: a picture as a pasted one, anything else as its path in the entry. Never sent.
   */
  #installReceivedFiles(): void {
    const inbox = this.#options.receivedFiles;
    if (!inbox) return;
    const action = new Gio.SimpleAction({ name: 'received-files' });
    action.connect('activate', () => {
      const chat = this.#pool.visible;
      showReceivedFiles(this, {
        inbox,
        attach: chat
          ? (file) => {
              if (isPictureName(file.name) && chat.attachImageFile(file.path)) return;
              chat.restoreDraft(`${file.path} `);
            }
          : null,
      });
    });
    this.add_action(action);
  }

  /** `win.memory` (ADR 0053): what uses the memory, from the banner's button and the main menu. */
  #installMemoryUse(): void {
    const host = this.#options.memoryUse;
    if (!host) return;
    const action = new Gio.SimpleAction({ name: 'memory' });
    action.connect('activate', () =>
      showMemoryUse(this, {
        host: { ...host, report: () => host.report(this.#records.map(({ id }) => id)) },
        titleOf: this.#titleOf,
        search: this.#memoryAgent,
        open: (id) => {
          const record = this.#sessions.select(id);
          if (record) this.#open(record);
        },
      }),
    );
    this.add_action(action);
  }

  /** `win.processor` (ADR 0063): what uses the processor and what waits for it. */
  #installProcessorUse(): void {
    const host = this.#options.processor;
    if (!host) return;
    const ids = () => this.#records.map(({ id }) => id);
    const action = new Gio.SimpleAction({ name: 'processor' });
    let changed: (() => void) | null = null;
    action.connect('activate', () => {
      const page = showProcessorUse(this, {
        threads: host.threads,
        overloaded: () => host.state(ids()).overloaded,
        waiting: () => host.waiting(ids()),
        look: () => host.look(ids()),
        startNow: host.startNow,
        titleOf: this.#titleOf,
        open: (id) => {
          const record = this.#sessions.select(id);
          if (record) this.#open(record);
        },
      });
      changed = page.changed;
      page.dialog.connect('closed', () => (changed = null));
    });
    this.add_action(action);
    host.follow(() => {
      this.#showProcessor();
      changed?.();
    });
    this.#showProcessor();
  }

  /** `win.disk` (ADR 0057): what takes the disk space, from the banner's button and the main menu. */
  #installDiskUse(): void {
    const { disk } = this.#options;
    if (!disk) return;
    const action = new Gio.SimpleAction({ name: 'disk' });
    action.connect('activate', () => {
      disk.told();
      this.#showDisk(null);
      showDiskUse(this, {
        host: disk,
        sessions: () => this.#sessionFolders(),
        users: () => this.#folderUsers(),
        keep: (id, key) =>
          void this.#options.shelf
            ?.call('archive.folder.answer', { ids: [id], key, remove: false })
            .catch(() => undefined),
        titleOf: this.#titleOf,
        open: (id) => {
          const record = this.#sessions.select(id);
          if (record) this.#open(record);
        },
      });
    });
    this.add_action(action);
    disk.follow((low) => this.#showDisk(low));
  }

  /** One quiet line per time that space runs out; read once, it stays away until there was room again. */
  #showDisk(low: LowDisk | null): void {
    if (this.#closing) return;
    const key = low && `${low.stage} ${low.mount}`;
    if (key === this.#diskTold) return;
    this.#diskTold = key;
    if (low) this.#diskBanner.title = diskNotice(low);
    this.#diskBanner.revealed = low !== null;
  }

  /**
   * Every session with its folder, and whether it is at work there, or its agent runs. The host is asked now: what
   * `#watchHost` knows can be two seconds old. Rejects when it does not answer.
   */
  async #folderUsers(): Promise<FolderUser[]> {
    const live = (await this.#options.hostLive?.()) ?? [];
    const running = new Set([
      ...liveActivity(live).keys(),
      ...live.flatMap(({ id, agent }) => (agent ? [id] : [])),
    ]);
    return [...(this.#options.shelf?.heads() ?? this.#records)].map(({ id, cwd }) => ({
      id,
      cwd,
      works: running.has(id) || this.#worksOrWaits(id) || this.#pool.find(id)?.agentRunning === true,
    }));
  }

  /** Every session with its folder, the last used first, and whether that folder is still needed for it. */
  #sessionFolders(): SessionFolder[] {
    const now = Date.now();
    return [...(this.#options.shelf?.heads() ?? this.#records)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ id, cwd, updatedAt }) => ({
        id,
        cwd,
        goesOn: this.#worksOrWaits(id) || this.#hostAgents.has(id) || usedLately(updatedAt, now),
      }));
  }

  /** The search as a session of its own in the list, named, and never on screen by itself. */
  async #startMemorySearch(spec: NewSessionSpec, prompt: string): Promise<string | null> {
    const id = await this.#proposeStart(spec, prompt, false, null);
    if (id !== null && spec.title !== undefined) this.#applyTitle(id, spec.title);
    return id;
  }

  /** The paired devices for `lotsman_sessions_list`; nothing without a remote pane. */
  #deskDevices(): DeskDevice[] {
    const pane = this.#remoteSessions;
    return (pane?.devices() ?? []).map((device) => {
      const info = pane?.info(device.id);
      return {
        id: device.id,
        name: device.name,
        online: device.online,
        ...(info ? { os: info.os, arch: info.arch, agents: info.agents } : {}),
      };
    });
  }

  /** `lotsman_session_start` with `device` (#317): through the pane's tunnel, no page on screen. */
  async #startOnDevice(
    device: string,
    start: { readonly agent: string; readonly cwd: string },
    prompt: string,
    parent: string | null,
  ): Promise<string | null> {
    const pane = this.#remoteSessions;
    if (!pane) return null;
    return pane.startHeadless(device, start, prompt, parent, this.#options.agent);
  }

  /** The *Device* row's entries: this device, then the online devices the window lists. */
  #deviceChoices(): DeviceChoice[] {
    const pane = this.#remoteSessions;
    return pane ? deviceChoices(hostname(), pane.devices(), (id) => pane.info(id)) : [];
  }

  #openMain(): void {
    if (this.#options.noAgent) return;
    const pin = this.#mainPin;
    const record = pin === null ? undefined : this.#stored(pin);
    if (record) {
      this.#sessions.select(record.id);
      this.#open(record);
      return;
    }
    this.#awaitedOpen = null;
    this.#setOpenRecord(null);
    this.#sessions.clearSelection();
    // A main session started over or begun and not spoken to yet is the main session: a second one would split it.
    let chat = this.#freshMain() ?? (this.#blankMain?.openSessionId === null ? this.#blankMain : undefined);
    if (!chat) {
      chat = this.#buildChat(true);
      chat.newChat();
      this.#blankMain = chat;
    }
    this.#sessions.markMainStart();
    this.#show(chat);
    this._contentPage.title = _('Main session');
    this._contentHeader.showTitle = false;
    this._split.showContent = true;
  }

  /**
   * Hand the desk's notices to the main session: sent while it is idle, kept while it works or waits
   * for the person, and a retired one is reopened hidden to take them (ADR 0021: only a notice from an
   * interested session wakes it). Runs on the activity tick, so a kept notice goes with the next one.
   */
  #deliverNotices(): void {
    if (!this.#desk.noticesPending || this.#closing) return;
    // Each parent gets its children's notices (ADR 0023); the main session's key is its pin.
    for (const holder of this.#desk.noticeHolders()) {
      const id = holder ?? this.#mainPin;
      // It is about to be continued, or waits for the person's tap: its notices go with that.
      if (id !== null && (this.#continue?.holds(id) || this.#continue?.leavesNotices(id))) continue;
      // Between a main session's reset and its first prompt nothing is pinned: its fresh chat takes them.
      const chat = id === null ? this.#freshMain() : this.#liveChat(id);
      if (id === null && !chat) continue;
      if (noticeDelivery(chat ? liveOf(chat) : null) === 'wait') continue;
      if (id !== null && !chat && this.#hostActivity.has(id)) continue;
      // The agent would answer it aloud: right behind the question that a "ja" is about to answer, or before
      // Lotsman has said the same itself.
      if (chat?.listening && !chat.textOnly && (chat.questionSaid || this.#voiceNotices.pending)) continue;
      const text = this.#desk.takeNotices(holder);
      if (text === null) continue;
      try {
        if (id !== null && this.#continue?.wake(id, text)) continue;
        if (chat) chat.send(text);
        else if (id !== null) this.#sendTo(id, text);
      } catch (error) {
        console.log(
          `lotsman: notice to session ${id} — ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  // ─── the main session's page (ADR 0061, point 7) ────────────────────────────────────────────

  /** What makes the main session's chat its page: the widget's talk view, with its sessions under it. */
  #talkView(chat: () => LotsmanChat | null, list: PageList): TalkViewOptions {
    const icons = Gtk.IconTheme.get_for_display(this.get_display());
    const boat = `${APP_ID}-symbolic`;
    return {
      face: this.#mainFace,
      onFace: (face, chosen) => {
        const built = chat();
        if (chosen) {
          this.#mainFace = face;
          this.#options.onMainFace?.(face);
        }
        // The keyboard moves another entry now.
        if (built && built === this.#pool.visible) this.#keyboardInset?.follow(built.keyboardTargets);
        this.#onActivity();
      },
      ...(icons.has_icon(boat) ? { icon: boat } : {}),
      below: list.widget,
      person: (text) => !isDeskNotice(text),
    };
  }

  /** The main session's chat while its page is what the person sees. */
  #mainPage(): LotsmanChat | null {
    const shown = this.#pool.visible;
    return shown && this.#mainChats.has(shown) && shown.face === 'talk' ? shown : null;
  }

  /** Whether what waits in `chat` stands on the page of `page`. */
  #onPage(page: LotsmanChat, chat: LotsmanChat): boolean {
    if (this.#pageStarts.has(chat)) return true;
    const id = chat.openSessionId;
    const holder = page.openSessionId;
    return id !== null && holder !== null && this.#desk.isBelow(id, holder);
  }

  #showPageList(): void {
    const page = this.#mainPage();
    const list = page && this.#pageLists.get(page);
    if (!page || !list) return;
    const main = page.openSessionId;
    const mark = (id: string): RowActivity | null => this.#sessions.main.activityOf(id);
    const count = this.get_height() >= TALL_PX ? PAGE_ROWS_TALL : PAGE_ROWS;
    const rows = pageSessions(
      this.#records.filter(
        (record) =>
          record.id !== this.#mainPin && !isAgentChild(record) && !this.#sessions.main.isArchived(record.id),
      ),
      mark,
      (id) => main !== null && this.#desk.isBelow(id, main),
      count,
    );
    list.show(
      rows.map((record) => ({ record, mark: mark(record.id) })),
      this._split.collapsed,
    );
  }

  /**
   * Do something with the main session, on screen: the keys that talk to it. A conversation that is on elsewhere keeps
   * them, or a second press would not end it. Without a main session here they reach the chat on screen.
   */
  #withMain(act: (chat: LotsmanChat) => void): void {
    const shown = this.#chatOnScreen();
    const { mainSession, newChat, noAgent } = this.#options;
    if (
      !mainSession ||
      newChat === null ||
      noAgent ||
      shown?.listening ||
      (shown && this.#mainChats.has(shown))
    ) {
      if (shown) act(shown);
      return;
    }
    this.#onceMain = act;
    this.#openMain();
  }

  /** The chat on screen, also one of a session on another device. */
  #chatOnScreen(): LotsmanChat | null {
    return this.#pool.visible ?? this.#remoteSessions?.chat ?? null;
  }

  /** The chat the person is talking to. A hidden one never listens (`setForeground`). */
  #talkingChat(): LotsmanChat | null {
    const shown = this.#pool.visible;
    return shown?.listening ? shown : null;
  }

  #waitsNow(id: string): boolean {
    const chat = this.#liveChat(id);
    return chat ? chat.awaitingPerson : this.#hostActivity.get(id) === 'waiting';
  }

  /** The conversation in `talking` says the questions of `id` itself, so no notice says that it waits. */
  #asksAloud(talking: LotsmanChat, id: string): boolean {
    const holder = talking.openSessionId;
    return holder !== null && this.#liveChat(id) !== undefined && this.#desk.isBelow(id, holder);
  }

  /** The person's side of what happens in other sessions, in a voice (ADR 0061, point 2). */
  #tellAloud(talking: LotsmanChat | null): void {
    const stage = talking ?? this.#mainPage();
    stage?.setQuestionsElsewhere(this.#questionsFor(stage));
    if (talking && this.#voiceNotices.pending) talking.speakNotices();
    const promised = this.#voiceNotices.takePromised((id) => this.#waitsNow(id));
    if (promised.length > 0) void this.#tellPromised(promised);
  }

  /** What waits in the sessions `talking` has started, and in theirs, and the starts that wait for a yes. */
  #questionsFor(talking: LotsmanChat): QuestionElsewhere[] {
    const holder = talking.openSessionId;
    const others = (): SessionToName[] =>
      this.#records
        .filter((record) => !this.#sessions.main.isArchived(record.id))
        .map((record) => ({ id: record.id, title: labelOf(record), cwd: record.cwd }));
    // The main session's page is for all of them; another conversation says only its own.
    const starts = [...this.#pageStarts].filter(
      ([, { parent }]) =>
        this.#mainChats.has(talking) ||
        (holder !== null && parent !== null && (parent === holder || this.#desk.isBelow(parent, holder))),
    );
    const asked = starts.map(([chat, start]) => this.#startQuestion(chat, start, others()));
    if (holder === null) return asked;
    return this.#pool.all
      .flatMap((chat) => {
        const id = chat.openSessionId;
        // A subagent's question stands in its parent's chat too.
        if (id === null || chat === talking || chat.isSubagent || !this.#desk.isBelow(id, holder)) return [];
        const waiting = chat.waitingQuestions;
        if (waiting.length === 0) return [];
        const all = others();
        const session = all.find((one) => one.id === id);
        const from = session ? nameSession(session, all) : null;
        return waiting.map((one) => ({
          ...one,
          id: `${id} ${one.id}`,
          from,
          ...(session ? { title: session.title } : {}),
        }));
      })
      .concat(asked);
  }

  /** After a conversation: aloud where the person allowed it and this is no time for silence, else shown. */
  async #tellPromised(notices: readonly VoiceNotice[]): Promise<void> {
    const text = noticeText(notices);
    if (text === null || this.#closing) return;
    const { locked } = this.#screenLock;
    const aloud =
      maySpeakUp({
        wanted: this.#options.speakPromised?.() ?? false,
        hour: new Date().getHours(),
        quiet: this.#options.quietHours?.() ?? DEFAULT_QUIET_HOURS,
        doNotDisturb: doNotDisturb(),
        locked,
      }) &&
      ((await this.#pool.visible?.sayOnce(text)) ?? false);
    // Whoever looks at the window sees it in the list; whoever does not may not have heard it either.
    if (this.#closing || (this.isActive && !locked)) return;
    console.log(`lotsman: ${notices.length} promised notice(s) ${aloud ? 'said and shown' : 'shown'}`);
    const [first] = notices;
    const notification = new Gio.Notification();
    // A locked screen shows no title.
    notification.set_title(noticeText(notices, locked ? () => null : (title) => title || null) ?? text);
    if (first && notices.length === 1)
      notification.set_default_action_and_target(
        'app.open-question',
        new GLib.Variant('s', encodeTarget({ device: null, sessionId: first.id, question: '' })),
      );
    this.application?.send_notification(`promised-${first?.id ?? ''}`, notification);
  }

  readonly #titleOf: TitleOf = (id) => {
    const record = this.#records.find((one) => one.id === id);
    return record ? labelOf(record) : null;
  };

  /** One quiet line while memory is short. Dismissed, it comes back only when it has something else to say. */
  #showMemory(state: MemoryWatchState): void {
    if (this.#closing) return;
    this.#memoryAgent?.follow(state);
    const text = memoryNotice(state, this.#titleOf);
    if (text === this.#memoryText) {
      // A title may be known by now that was not when the processor was measured.
      if (text === null) this.#showProcessor();
      return;
    }
    this.#memoryText = text;
    if (text === null) {
      this.#memoryBanner.revealed = false;
      this.#processorTold = null;
      return this.#showProcessor();
    }
    this.#memoryBanner.buttonLabel = this.#options.memoryUse ? _('Details') : _('Got it');
    this.#memoryBanner.title = text;
    this.#memoryBanner.revealed = true;
  }

  /** The same line for an overloaded processor (ADR 0063), while memory has nothing to say. */
  #showProcessor(): void {
    const host = this.#options.processor;
    if (!host || this.#closing || this.#memoryText !== null) return;
    const ids = this.#records.map(({ id }) => id);
    const state = host.state(ids);
    const waiting = host.waiting(ids).length;
    const text = processorNotice(state, host.threads, waiting, this.#titleOf);
    // Dismissed, it comes back for another overload, and when the first session waits.
    const told = text === null ? null : `${state.since} ${waiting > 0}`;
    if (text !== null) {
      this.#memoryBanner.buttonLabel = _('Details');
      this.#memoryBanner.title = text;
    }
    if (told === this.#processorTold) return;
    this.#processorTold = told;
    this.#memoryBanner.revealed = told !== null;
  }

  /** One quiet line about what Lotsman updated by itself, here or in `lotsman listen`; it stays until read. */
  showUpdateNews(): void {
    if (this.#closing) return;
    const news = this.#updates?.untold ?? null;
    if (news) this.#updatesBanner.title = news.view.text;
    this.#updatesBanner.revealed = news !== null;
  }

  #showNotice(view: NoticeView, remember: ((id: NoticeView['id']) => void) | undefined): void {
    this.#notice = view;
    this.#rememberNotice = remember;
    this._noticeBanner.title = view.text;
    this._noticeBanner.buttonLabel = view.button;
    this._noticeBanner.connect('button-clicked', () => this.#dismissNotice());
    this._noticeBanner.revealed = true;
  }

  #dismissNotice(): void {
    const view = this.#notice;
    if (!view) return;
    this.#notice = null;
    this._noticeBanner.revealed = false;
    this.#rememberNotice?.(view.id);
  }

  /**
   * The Preferences entry: `app.preferences`, `<Ctrl>comma`, and a primary menu in the content header.
   * The action is the one entry point, so the menu, the accelerator and `LOTSMAN_APP_PREFERENCES` all run the
   * same call.
   */
  #installPreferences(app: Adw.Application, actions: PreferencesActions): void {
    // The visible chat's agent is the one a provider change restarts; the others pick it up on their next start.
    // A context limit is checked against the visible chat's window and applied to it by a restart (ADR 0020).
    const { saveHearing } = actions;
    const dialog = new PreferencesDialog(
      saveHearing
        ? {
            ...actions,
            saveHearing: (vendor) => {
              const saved = saveHearing(vendor);
              for (const chat of this.#pool.all) chat.hearingChanged();
              return saved;
            },
          }
        : actions,
      () => [this.#chat.providerSettingsPage(), this.#chat.sessionInfoPage()],
      {
        contextWindow: () => this.#chat.usage.contextSize,
        restartAgent: () => this.#chat.restartAgent(),
      },
    );
    this.#preferences = dialog;
    // Installed once: the window is the app's only one (`AdwaitaApp` memoises `createWindow`), so this
    // constructor runs once per process and the action and its accelerator are never added twice.
    const action = new Gio.SimpleAction({ name: 'preferences' });
    action.connect('activate', () => dialog.show(this));
    app.add_action(action);
    app.set_accels_for_action('app.preferences', ['<Ctrl>comma']);
  }

  /**
   * `win.login`: the menu's "Log in to a provider…", reachable with or without a working login — a person
   * may want a second provider. Disabled where the dialog could only say no (another agent than opencode,
   * a host opencode outside the sandbox), so the entry is insensitive rather than pointing at nothing.
   *
   * **Whether it could say yes is the widget's answer, not this file's.** The login is the
   * conversation's — it is the agent behind the transcript that gets the credential — so
   * `loginUnavailableReason` is read inside `LotsmanChat` and reaches here as one boolean. The menu
   * entry stays the app's, because the primary menu is.
   */
  #installLogin(): void {
    // Asked of the agent rather than of a chat, so no chat is built at startup just to answer it.
    const action = new Gio.SimpleAction({ name: 'login', enabled: this.#mayLogin() });
    this.#loginAction = action;
    action.connect('activate', () =>
      this.#chat.canSignIn ? this.#chat.openSignIn() : this.#chat.openLogin(),
    );
    this.add_action(action);
  }

  #mayLogin(): boolean {
    const { agent } = this.#options;
    return loginUnavailableReason(agent) === null || windowCanSignIn(agent);
  }

  /**
   * `win.rename`: the header menu's "Rename…" and `F2`, for the session on screen — disabled while
   * none is, so the entry is insensitive rather than pointing at nothing. The sidebar's row menu
   * renames the row it was opened on through `SessionList`'s own action and lands in `#rename` too.
   */
  #installRename(app: Adw.Application): void {
    if (!this.#options.renameSession) return;
    const action = new Gio.SimpleAction({ name: 'rename', enabled: this.#openRecord !== null });
    action.connect('activate', () => {
      if (this.#openRecord) this.#rename(this.#openRecord.id);
    });
    this.add_action(action);
    this.#renameAction = action;
    app.set_accels_for_action('win.rename', ['F2']);
  }

  /**
   * `win.take-over` and `win.take-over-quick`: the session menu's way to continue the remote session on
   * screen here, the same move the sidebar row's menu offers (ADR 0040). Insensitive while no remote
   * session is on screen.
   */
  #installTakeOver(): void {
    if (!this.#options.takeOver) return;
    for (const [name, round] of [
      ['take-over', true],
      ['take-over-quick', false],
    ] as const) {
      const action = new Gio.SimpleAction({ name, enabled: false });
      action.connect('activate', () => this.#takeOverOpenRemote(round));
      this.add_action(action);
      this.#takeOverActions.push(action);
    }
  }

  /** The remote session on screen, as its sidebar row knows it, when that row offers a take-over. */
  #openRemote(): { origin: RemoteOrigin; record: SessionRecord } | null {
    const pane = this.#remoteSessions;
    const open = pane?.current();
    if (!pane || !open) return null;
    const key = remoteKey(open.device, open.sessionId);
    const rows = RemoteRows.from(pane.devices(), null);
    const origin = rows.of(key);
    const record = rows.records.find((row) => row.id === key);
    if (!origin || !record) return null;
    const offered = remoteRowActionsOf(true, { online: origin.online, moved: record.movedTo !== undefined });
    return offered.length > 0 ? { origin, record } : null;
  }

  #takeOverOpenRemote(round: boolean): void {
    const open = this.#openRemote();
    if (open) void this.#takeOverFrom(open.origin, open.record, round);
  }

  /** `win.copy-id`: the header menu's "Copy Session ID", for the session on screen, wherever it runs. */
  #installCopyId(): void {
    const action = new Gio.SimpleAction({ name: 'copy-id', enabled: this.#idOnScreen() !== null });
    action.connect('activate', () => {
      const id = this.#idOnScreen();
      if (id !== null) this.#copySessionId(id);
    });
    this.add_action(action);
    this.#copyIdAction = action;
  }

  /** `win.open-folder`: the working folder of the chat on screen, which can be one nobody finds by browsing. */
  #installOpenFolder(): void {
    const action = new Gio.SimpleAction({ name: 'open-folder', enabled: this.#openRecord !== null });
    action.connect('activate', () => {
      const cwd = this.#openRecord?.cwd;
      if (cwd === undefined) return;
      const fail = (reason: string): void =>
        this.#toast(
          new Adw.Toast({
            title: fmt(_('The folder could not be opened: {reason}'), { reason }),
            useMarkup: false,
          }),
        );
      if (folderGone(cwd)) return fail(_('it is not there'));
      const launcher = new Gtk.FileLauncher({ file: Gio.File.new_for_path(cwd) });
      launcher.launch(this, null, (_launcher, result) => {
        try {
          launcher.launch_finish(result);
        } catch (error) {
          // Closing the choice of a program is no failure.
          if (error instanceof GLib.Error && error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
            return;
          fail(error instanceof Error ? error.message : String(error));
        }
      });
    });
    this.add_action(action);
    this.#openFolderAction = action;
  }

  /** `win.change-folder`: go on with the chat on screen in another folder (ADR 0068). */
  #installChangeFolder(): void {
    const action = new Gio.SimpleAction({ name: 'change-folder', enabled: false });
    action.connect('activate', () => {
      const record = this.#openRecord;
      const chat = record && this.#chatOnScreen();
      if (!record || !chat || chat.openSessionId !== record.id) return;
      const { startFolder, usedFolders, ownFolder } = this.#options;
      const fixed = startFolder?.get() ?? null;
      const newest = this.#records.filter((one) => !isAgentChild(one) && !isMoved(one));
      newest.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const isOwn = ownFolder?.isOwn(record.cwd, record.id) === true;
      showFolderDialog(this, {
        now: record.cwd,
        home: GLib.get_home_dir(),
        folders: folderChoices({
          now: record.cwd,
          chosen: [...(fixed === null ? [] : [fixed]), ...(usedFolders?.() ?? [])],
          used: newest.map(({ cwd }) => cwd),
          isUsable: (path) => !folderGone(path) && (path === fixed || !isLinkedWorktree(path)),
        }),
        fixed: isOwn ? folderFixedText('own') : chat.folderFixed,
        onFolder: (path) => void chat.changeFolder(path),
      });
    });
    this.add_action(action);
    this.#changeFolderAction = action;
  }

  #idOnScreen(): string | null {
    return this.#openRecord?.id ?? this.#remoteSessions?.current()?.sessionId ?? null;
  }

  /**
   * A short confirmation, above the bar of the chat on screen: over the message field it would lie on the text
   * and on the button that sends.
   */
  #toast(toast: Adw.Toast): void {
    const chatShown = !this._split.collapsed || this._split.showContent;
    const bar = chatShown ? (this.#chatOnScreen()?.bottomBarHeight ?? 0) : 0;
    this.#toastPlace.load_from_string(
      bar > 0 ? `.lotsman-toasts > toast { margin-bottom: ${bar + 12}px; }` : '',
    );
    this._toasts.add_toast(toast);
  }

  /** To name a session to an agent, which finds it by this id (`lotsman_session_read`). */
  #copySessionId(id: string): void {
    this.get_clipboard().set(id);
    this.#toast(new Adw.Toast({ title: _('Session ID copied'), timeout: 2 }));
  }

  /** Switch the entries of the session menu with what is on screen. */
  #syncTakeOver(): void {
    this.#syncShelfActions();
    if (this.#copyIdAction) this.#copyIdAction.enabled = this.#idOnScreen() !== null;
    const on = this.#openRemote() !== null;
    for (const action of this.#takeOverActions) action.enabled = on;
  }

  #setOpenRecord(record: SessionRecord | null): void {
    this.#openRecord = record;
    this.#syncShelfActions();
    if (this.#renameAction) this.#renameAction.enabled = record !== null;
    if (this.#openFolderAction) this.#openFolderAction.enabled = record !== null;
    if (this.#copyIdAction) this.#copyIdAction.enabled = this.#idOnScreen() !== null;
    const subagent = record !== null && isAgentChild(record);
    if (this.#resetAction) this.#resetAction.enabled = record !== null && !subagent;
    // The main session works where it is.
    if (this.#changeFolderAction)
      this.#changeFolderAction.enabled =
        record !== null && !subagent && !isMoved(record) && record.id !== this.#mainPin;
    this._parentButton.visible = subagent;
    // One way back: from here it is the parent, and from there the list.
    this._contentPage.canPop = !subagent;
    if (subagent) {
      const text = fmt(_('Back to {parent}'), { parent: this.#parentLabel(record) });
      this._parentButton.tooltipText = text;
      this._parentButton.update_property([Gtk.AccessibleProperty.LABEL], [text]);
    }
  }

  /** What the chat is called that `record`, a subagent, belongs to. */
  #parentLabel(record: SessionRecord): string {
    const parent = this.#records.find(({ id }) => id === record.parent);
    return parent ? labelOf(parent) : record.agent;
  }

  /** `win.open-parent`: from a subagent's page to the chat it belongs to. */
  #installOpenParent(): void {
    const action = new Gio.SimpleAction({ name: 'open-parent' });
    action.connect('activate', () => {
      const open = this.#openRecord;
      if (open && isAgentChild(open)) this.#openListed(open.parent!);
    });
    this.add_action(action);
  }

  /**
   * A message goes to the subagent `id`: only the chat it belongs to can send it. One that is not open is
   * opened here, unseen, so that its agent starts with what this window gives a chat. Answers why not now.
   */
  #wakeParentOf(id: string): string | undefined {
    const parent = this.#parentOf(id);
    if (parent === undefined || this.#liveChat(parent.id)) return undefined;
    if ([...this.#retiring.keys()].some((chat) => chat.openSessionId === parent.id))
      return _('The chat it belongs to is just being closed. Try again in a moment.');
    this.#openStored(this.#fresh(parent));
    return undefined;
  }

  /** The chat a subagent belongs to, with the start of a message for its agent to pass on. */
  #writeToParentOf(id: string): void {
    const parent = this.#parentOf(id);
    const record = this.#records.find((one) => one.id === id);
    if (parent === undefined || record === undefined) return;
    this.#openListed(parent.id);
    const chat = this.#liveChat(parent.id);
    if (chat && chat.unsent.trim() === '')
      chat.startDraft(`${fmt(_('Tell the subagent “{name}”:'), { name: labelOf(record) })} `);
  }

  #parentOf(id: string): SessionRecord | undefined {
    const child = this.#records.find((record) => record.id === id);
    return child?.parent === undefined
      ? undefined
      : this.#records.find(({ id: one }) => one === child.parent);
  }

  /** Open the session `id` as its row would, a subagent's included that the list does not have yet. */
  #openListed(id: string): void {
    this.#admitSubagents([id]);
    const record = this.#sessions.select(id);
    if (record) this.#open(record);
  }

  /**
   * Put subagents into the list that started since it was read. One read each: the store holds every
   * transcript, and a parent starts dozens a day. Answers whether every id is in the list now.
   */
  #admitSubagents(ids: readonly string[]): boolean {
    const fresh: SessionRecord[] = [];
    let all = true;
    for (const id of ids) {
      if (this.#records.some((record) => record.id === id)) continue;
      let record: SessionRecord | undefined;
      try {
        record = this.#options.loadSession(id);
      } catch {
        // Not readable now: the next full read says why.
      }
      if (record && isAgentChild(record)) fresh.push({ ...record, turns: [] });
      else all = false;
    }
    if (fresh.length > 0) {
      this.#list([...fresh, ...this.#records]);
      this.#sessions.setSessions(this.#records);
      this.#showActivity();
    }
    return all;
  }

  // ─── archiving and deleting (ADR 0055) ──────────────────────────────────────────────────────

  #installShelf(shelf: NonNullable<MainWindowOptions['shelf']>): void {
    const actions = new ShelfActions({
      local: () => this.#records,
      remote: () => this.#sessions.remote,
      rows: () => this.#sessions.main.known,
      works: (key) => this.#worksOrWaits(key),
      call: (device, op, args) =>
        device === null
          ? shelf.call(op, args)
          : (this.#remoteSessions?.call(device, op, args) ?? Promise.reject(new Error('no device node'))),
      setAsked: (asked) => {
        this.#sessions.setAsked(asked);
        this.#syncShelfActions();
      },
      refresh: async (devices) => {
        this.#syncStore();
        if (devices.length > 0) await this.#remoteSessions?.refresh(devices);
      },
      left: (keys) => this.#leaveSessions(keys),
      say: (text, undo) => {
        const toast = new Adw.Toast({ title: text, useMarkup: false });
        if (undo) {
          toast.buttonLabel = _('Undo');
          toast.connect('button-clicked', undo);
        }
        // The newest at once: in a queue, the undo of a swipe would come up after the next three.
        this.#shelfToast?.dismiss();
        this.#shelfToast = toast;
        toast.connect('dismissed', () => {
          if (this.#shelfToast === toast) this.#shelfToast = null;
        });
        this.#toast(toast);
      },
      askDelete: (question, copies, onDelete) => void showDeleteDialog(this, { question, copies, onDelete }),
      tellLeftovers: (text) => void (this.#closing || showDeleteLeftovers(this, text)),
    });
    this.#shelf = actions;
    this.#archivedFolder = new ArchivedFolderLine(
      (key, remove) => void this.#askArchivedFolder('archive.folder.answer', { key, remove }),
    );
    this._archivedFolderHost.child = this.#archivedFolder.widget;
    const onScreen = (name: string, run: (key: string) => void): Gio.SimpleAction => {
      const action = new Gio.SimpleAction({ name, enabled: false });
      action.connect('activate', () => {
        const key = this.#keyOnScreen();
        if (key !== null) run(key);
      });
      this.add_action(action);
      return action;
    };
    this.#shelfMenu = {
      archive: onScreen('archive', (key) => void actions.archive([key])),
      unarchive: onScreen('unarchive', (key) => void actions.unarchive([key])),
      delete: onScreen('delete', (key) => actions.delete(key)),
      favourite: onScreen('favourite', (key) => void actions.favourite(key, true)),
      unfavourite: onScreen('unfavourite', (key) => void actions.favourite(key, false)),
    };
    this._archivedBanner.connect('button-clicked', () => this.activate_action('unarchive', null));

    const archived = new Gio.SimpleAction({ name: 'archived' });
    archived.connect('activate', () => this.#openArchive());
    this.add_action(archived);
    const tidy = new Gio.SimpleAction({ name: 'tidy-up' });
    tidy.connect('activate', () => this.#tidyUp(actions));
    this.add_action(tidy);
    this._sidebarNav.connect('popped', () => {
      this.#sessions.closeArchive();
      this._archiveHost.child = null;
    });
  }

  /** Said once on this device, until the person has answered: later it happens without a word. */
  #agedNotice(shelf: NonNullable<MainWindowOptions['shelf']>): Gtk.Widget {
    const answer = (op: 'aged.undo' | 'aged.told') => (): void => {
      card.show(null);
      void shelf
        .call(op, {})
        .then(() => this.#lookAtShelf())
        .catch((error: unknown) => this.#toast(new Adw.Toast({ title: String(error), useMarkup: false })));
    };
    // One per row: side by side "Undo" is cut off in German with large text.
    const buttons = [button(_('Undo'), answer('aged.undo')), button(_('OK'), answer('aged.told'))];
    const card = new Card(buttons, true);
    for (const side of ['marginTop', 'marginBottom', 'marginStart', 'marginEnd'] as const)
      card.widget[side] = 8;
    this.#agedCard = card;
    return card.widget;
  }

  /** Tell the host that the person has this one open, which keeps it out of the archive (ADR 0067). */
  #tellOpened(): void {
    const { shelf } = this.#options;
    const key = this.#keyOnScreen();
    if (!shelf || key === null) {
      this.#told = null;
      return;
    }
    if (this.#told?.key === key && Date.now() - this.#told.at < OPENED_EVERY_MS) return;
    this.#told = { key, at: Date.now() };
    const origin = this.#sessions.remote.of(key);
    const told = origin
      ? this.#remoteSessions?.call(origin.device, 'opened', { ids: [origin.sessionId] })
      : shelf.call('opened', { ids: [key] });
    // A host from before this, or one that is away: it counts from the last message.
    void told?.catch(() => undefined);
  }

  /** The archive's page, over the list. */
  #openArchive(): void {
    this._split.showContent = false;
    if (this._sidebarNav.visiblePage === this._archivePage) return;
    this._archiveHost.child = this.#sessions.openArchive().widget;
    this._sidebarNav.push(this._archivePage);
  }

  #tidyUp(actions: ShelfActions): void {
    const remote = this.#sessions.remote;
    showTidyDialog(this, {
      untouched: (before) =>
        untouchedSince(this.#sessions.main.listed, before, ({ id }) => {
          const origin = remote.of(id);
          const barred = origin !== undefined && !(origin.online && origin.mayArchive);
          const isFavourite = this.#sessions.main.isFavourite(id);
          return id === this.#mainPin || isFavourite || barred || this.#worksOrWaits(id);
        }),
      onArchive: (ids) => void actions.archive(ids),
    });
  }

  /** Whether a row works, waits for the person, or is about to go on by itself. */
  #worksOrWaits(key: string): boolean {
    const mark =
      this.#pool.activity().get(key) ??
      this.#hostActivity.get(key) ??
      this.#sessions.remote.of(key)?.activity;
    return mark === 'running' || mark === 'waiting' || this.#continue?.holds(key) === true;
  }

  /** The row of the session on screen, of this device or another one. */
  #keyOnScreen(): string | null {
    const remote = this.#remoteSessions?.current();
    return this.#openRecord?.id ?? (remote ? remoteKey(remote.device, remote.sessionId) : null);
  }

  /** The session menu's entries and the banner, for what is on screen. */
  #syncShelfActions(): void {
    this.#tellOpened();
    const menu = this.#shelfMenu;
    if (!menu) return;
    const key = this.#keyOnScreen();
    const record = key === null ? undefined : this.#sessions.main.known.find(({ id }) => id === key);
    const origin = key === null ? undefined : this.#sessions.remote.of(key);
    // A subagent goes where its chat goes.
    const own = record !== undefined && !isAgentChild(record);
    const may = own && (origin === undefined || (origin.online && origin.mayArchive === true));
    const archived = key !== null && this.#sessions.main.isArchived(key);
    menu.archive.enabled = may && !archived && key !== this.#mainPin;
    menu.unarchive.enabled = may && archived;
    menu.delete.enabled = may;
    const isStarred = key !== null && this.#sessions.main.isFavourite(key);
    const mayStar =
      own &&
      record.parent === undefined &&
      !archived &&
      key !== this.#mainPin &&
      (origin === undefined || (origin.online && origin.mayFavourite === true && !isMoved(record)));
    menu.favourite.enabled = mayStar && !isStarred;
    menu.unfavourite.enabled = mayStar && isStarred;
    this._archivedBanner.revealed = archived;
    this._archivedBanner.buttonLabel = may ? _('Unarchive') : '';
    const about = may && archived ? key : null;
    if (about === this.#archivedFolderOf) return;
    this.#archivedFolderOf = about;
    this.#archivedFolderAsked++;
    this.#archivedFolder?.show(null);
    void this.#askArchivedFolder('archive.folder', {});
  }

  /** What the host that runs it says of the archived session on screen, or answers to the person's answer. */
  async #askArchivedFolder(op: ShelfOp, args: Readonly<Record<string, unknown>>): Promise<void> {
    const key = this.#archivedFolderOf;
    const { shelf } = this.#options;
    if (key === null || !shelf) return;
    const turn = ++this.#archivedFolderAsked;
    const origin = this.#sessions.remote.of(key);
    let view: ArchivedFolderView | null = null;
    try {
      view = parseArchivedFolder(
        await (origin
          ? this.#remoteSessions?.call(origin.device, op, { ...args, ids: [origin.sessionId] })
          : shelf.call(op, { ...args, ids: [key] })),
      );
    } catch (error) {
      // A host from before this, or one that went away: there is nothing to say.
      if (op === 'archive.folder.answer' && !this.#closing) {
        const title = error instanceof Error ? error.message : String(error);
        this.#toast(new Adw.Toast({ title, useMarkup: false }));
        void this.#askArchivedFolder('archive.folder', {});
        return;
      }
    }
    // Only the newest: another chat may be on screen by now, or somebody answered.
    if (this.#closing || turn !== this.#archivedFolderAsked) return;
    this.#archivedFolder?.show(view);
    // This device's host says when something changed there (`#lookAtShelf`); another one is asked again.
    if (origin && view)
      GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REMOTE_FOLDER_S, () => {
        if (!this.#closing && turn === this.#archivedFolderAsked)
          void this.#askArchivedFolder('archive.folder', {});
        return GLib.SOURCE_REMOVE;
      });
  }

  /** `keys` left the list: a page that shows one of them, or what it started, closes. */
  #leaveSessions(keys: readonly string[]): void {
    const open = this.#keyOnScreen();
    if (open === null) return;
    const under = descendantsOf(nestTree(this.#sessions.main.known));
    if (!keys.some((key) => key === open || under.get(key)?.includes(open))) return;
    this.#closePage();
  }

  /** Nothing is open: the page that says so, and on a narrow window the list. */
  #closePage(): void {
    this.#awaitedOpen = null;
    this.#setOpenRecord(null);
    this.#sessions.clearSelection();
    this.#showPage('closed');
    this._contentPage.title = APP_NAME;
    this._contentHeader.showTitle = false;
    this._split.showContent = false;
  }

  /** Whether somebody else archived or deleted something: another device, or a window beside this one. */
  async #lookAtShelf(): Promise<void> {
    const { shelf } = this.#options;
    if (!shelf || this.#shelfChanges === null) return;
    this.#tellOpened();
    try {
      const changes = await shelf.call('shelf.changes', {});
      if (this.#closing || changes === this.#shelfChanges) return;
      this.#shelfChanges = changes;
      this.#syncStore();
      void this.#askArchivedFolder('archive.folder', {});
      const aged = await shelf.call('aged', {}).catch(() => 0);
      if (!this.#closing) this.#agedCard?.show(typeof aged === 'number' && aged > 0 ? agedText(aged) : null);
    } catch (error) {
      // A `listen` from before there was an archive: it changes nothing, and is not asked again.
      if (String(error).includes('unknown call')) this.#shelfChanges = null;
    }
  }

  /** Bring the list in line with what the store says of who is archived, who belongs to whom, and who is gone. */
  #syncStore(): void {
    let heads: Map<string, SessionHead>;
    try {
      heads = new Map((this.#options.shelf?.heads() ?? []).map((head) => [head.id, head]));
    } catch (error) {
      console.log(`lotsman: sessions — ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const gone = new Set<string>();
    let changed = false;
    const records = this.#records.flatMap((record) => {
      const head = heads.get(record.id);
      if (!head) {
        gone.add(record.id);
        return [];
      }
      if (
        head.archivedAt === record.archivedAt &&
        head.parent === record.parent &&
        head.favouriteAt === record.favouriteAt
      )
        return [record];
      changed = true;
      const { archivedAt: _at, favouriteAt: _star, parent: _parent, parentDevice: _device, ...rest } = record;
      return [
        {
          ...rest,
          updatedAt: head.updatedAt,
          ...(head.archivedAt !== undefined ? { archivedAt: head.archivedAt } : {}),
          ...(head.favouriteAt !== undefined ? { favouriteAt: head.favouriteAt } : {}),
          ...(head.parent !== undefined ? { parent: head.parent } : {}),
          ...(head.parentDevice !== undefined ? { parentDevice: head.parentDevice } : {}),
        },
      ];
    });
    if (!changed && gone.size === 0) return;
    this.#list(records);
    this.#forgetGone(gone);
    this.#sessions.setSessions(records);
    this.#showActivity();
    this.#syncShelfActions();
  }

  /** These sessions were deleted: nothing in this window may bring one back, or say its name again. */
  #forgetGone(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return;
    if (this.#openRecord && ids.has(this.#openRecord.id)) this.#closePage();
    for (const chat of this.#pool.all) {
      if (chat.openSessionId === null || !ids.has(chat.openSessionId)) continue;
      if (chat === this.#pool.visible) this.#closePage();
      chat.dropUnsent();
      this.#retire(chat, false);
    }
    for (const id of ids) {
      this.#lastTurnFailed.delete(id);
      this.#lastMode.delete(id);
      this.#resetWishes.delete(id);
      if (id === this.#mainPin) this.#unpinMain();
    }
    this.#drafts.forget(ids);
    this.#pages?.close(({ session }) => ids.has(session));
    this.#desk.forget(ids);
    this.#continue?.deleted(ids);
    this.#options.selfControl?.journal.forget(ids);
  }

  // ─── finding a session (ADR 0055) ───────────────────────────────────────────────────────────

  /**
   * The search over the list: titles, folders and agents at once, and what was written in this device's
   * sessions as fast as they can be read. Another device's sessions are found by their title: their
   * messages are not here.
   */
  #installSearch(app: Adw.Application): void {
    const found = new Map<string, string>();
    const show = (query: string, texts: ReadonlyMap<string, string> = found): void =>
      this.#sessions.main.setSearch(query, texts);
    const search = new TranscriptSearch({
      load: (id) => this.#options.loadSession(id),
      idle: (step) => {
        let source: number | null = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          if (step()) return GLib.SOURCE_CONTINUE;
          source = null;
          return GLib.SOURCE_REMOVE;
        });
        return () => {
          if (source !== null) GLib.source_remove(source);
          source = null;
        };
      },
      onFound: show,
    });
    const entry = this._searchEntry;
    this._searchBar.connect_entry(entry);
    this._searchBar.set_key_capture_widget(this._listPage);
    entry.connect('search-changed', () => {
      const query = entry.text;
      show(query);
      const known = this.#sessions.main.known;
      const words = searchWords(query);
      search.start(
        query,
        known.flatMap((record) =>
          // One whose title says it is in the results already.
          isRemoteKey(record.id) || isAgentChild(record) || rowMatches(record, undefined, words)
            ? []
            : [record.id],
        ),
      );
    });
    this._searchBar.connect('notify::search-mode-enabled', () => {
      if (this._searchBar.searchModeEnabled) return;
      search.stop();
      show('');
    });
    this.connect('close-request', () => (search.stop(), false));
    const action = new Gio.SimpleAction({ name: 'search' });
    action.connect('activate', () => {
      this._split.showContent = false;
      this._sidebarNav.pop_to_page(this._listPage);
      this._searchBar.searchModeEnabled = true;
      entry.grab_focus();
    });
    this.add_action(action);
    app.set_accels_for_action('win.search', ['<Ctrl>f']);
  }

  // ─── starting a session over (ADR 0029) ─────────────────────────────────────────────────────

  /**
   * `win.reset`: the header menu's "Start Over…", for the session on screen. The sidebar's row menu
   * asks for the row it was opened on. Both confirm first; no accelerator, because nothing that drops a
   * conversation's context should be one key away.
   */
  #installReset(): void {
    if (this.#options.newChat === null) return;
    const action = new Gio.SimpleAction({ name: 'reset', enabled: this.#openRecord !== null });
    action.connect('activate', () => {
      if (this.#openRecord) this.#confirmReset(this.#openRecord.id);
    });
    this.add_action(action);
    this.#resetAction = action;
  }

  /**
   * Say what starting over does to this session, and do it when the person agrees. `text` is its first
   * message, for the entry of the fresh chat ("Reset to here" on it).
   */
  #confirmReset(id: string, text = ''): Adw.AlertDialog | null {
    if (this.#options.newChat === null || this.#options.noAgent) return null;
    const chat = this.#pool.find(id);
    const words = resetConfirmation({
      main: id === this.#mainPin,
      running: chat !== undefined && (chat.turnRunning || chat.awaitingPerson),
      restores: text !== '',
    });
    return showResetDialog(this, words, () => this.#resetSession(id, null, true, text));
  }

  /** Name what would stop, and end the agent when the person agrees. The chat then retires as usual. */
  #confirmEndAgent(id: string): Adw.AlertDialog | null {
    const chat = this.#pool.find(id);
    // The menu was open while its last task ended.
    if (!chat || chat.runningTasks.length === 0) return null;
    return showResetDialog(this, endAgentConfirmation(chat.runningTasks), () => {
      chat
        .endAgent()
        .catch((error: unknown) =>
          console.log(`lotsman: ending an agent — ${error instanceof Error ? error.message : String(error)}`),
        );
    });
  }

  /**
   * "Restart Agent" in a row's menu (#433), on the host that runs the session: this window's, `listen`'s, or
   * another device's. The host starts it again, so every window on the session sees the same.
   */
  async #restartAgent(id: string, origin?: RemoteOrigin): Promise<void> {
    const { hostLive, hostRestart } = this.#options;
    const host = origin
      ? this.#remoteSessions?.restartHost(origin.device)
      : hostLive && hostRestart && { live: hostLive, restart: hostRestart };
    const target = origin?.sessionId ?? id;
    // Twice from a menu is one restart, and one question.
    if (!host || this.#restarting.has(id)) return;
    this.#restarting.add(id);
    try {
      const outcome = await restartAgent(
        host,
        target,
        (loss) =>
          new Promise((resolve) =>
            showResetDialog(
              this,
              restartConfirmation(loss),
              () => resolve(true),
              () => resolve(false),
            ),
          ),
      );
      const problem = outcome === 'declined' ? null : restartProblem(outcome);
      if (problem !== null && !this.#closing) showRestartProblem(this, problem);
    } finally {
      this.#restarting.delete(id);
    }
  }

  /** Names of the sessions `id` started that work right now, here or in the host process. */
  #runningChildren(id: string): string[] {
    const works = (child: string): boolean => {
      const chat = this.#pool.find(child);
      if (chat?.turnRunning || chat?.tasksRunning) return true;
      const status = this.#options.sessionService?.status(child) ?? this.#hostActivity.get(child);
      return status === 'running';
    };
    return (
      childrenOf(this.#records, id)
        // Its agent's subagents are its own running work, which is named already.
        .filter((record) => !isAgentChild(record) && works(record.id))
        .map(labelOf)
    );
  }

  /** The live chat a message for `id` goes to: the fresh one when `id` was started over, else its own. */
  #liveChat(id: string): LotsmanChat | undefined {
    for (const [chat, slot] of this.#resetSlots) if (slot.from === id) return chat;
    return this.#pool.find(id);
  }

  /** The main session's fresh chat, between its reset and its first prompt. */
  #freshMain(): LotsmanChat | undefined {
    for (const chat of this.#resetSlots.keys()) if (this.#mainChats.has(chat)) return chat;
    return undefined;
  }

  /**
   * Whether a fresh chat without a session must stay although nothing shows it: it is the main
   * session, it carries a note, or the desk still ties sessions to the one it replaced. Any other is a
   * new chat the person left, and goes like one; the conversation it replaced is in the list. One whose
   * session is being continued stays as well: it is idle until its mode is confirmed (ADR 0045).
   */
  #holdsPlace(chat: LotsmanChat): boolean {
    if (this.#diedAtWork.has(chat)) return true;
    if (chat === this.#blankMain && chat.openSessionId === null && this.#mainPin === null) return true;
    const id = chat.openSessionId;
    if (id !== null && this.#continue?.beginning(id)) return true;
    const slot = this.#resetSlots.get(chat);
    if (!slot) return false;
    return this.#mainChats.has(chat) || this.#carry.has(chat) || this.#desk.tied(slot.from);
  }

  /** The host's part of a chat's turn context: the main session's role, and a carried note once. */
  #turnContextOf(chat: LotsmanChat, main: boolean): string | null {
    const note = this.#carry.get(chat);
    // Read when the prompt goes out, once per turn (`AgentSession`): the note is the first turn's only.
    this.#carry.delete(chat);
    const parts = [
      main ? MAIN_SESSION_ROLE : null,
      main && chat.listening && !chat.textOnly ? VOICE_NOTICES_CONTEXT : null,
      chat.listening && chat.onQuickModel ? QUICK_TALK_CONTEXT : null,
      note === undefined ? null : carryOverContext(note),
    ];
    const context = parts.filter((part) => part !== null).join('\n\n');
    return context === '' ? null : context;
  }

  /**
   * Start `id` over: its conversation ends here and stays in the list, and a fresh chat with the same
   * agent, folder, model, effort and mode takes its place. The old chat is shut down the way a retired
   * one is (cancel, wait, terminate), so a running turn stops and an open question is answered no; the
   * agent process goes with it and the fresh chat starts its own on the first prompt.
   *
   * The fresh session has no id until then. Until it has, `#resetSlots` keeps what it takes over and
   * `#liveChat` sends it what is meant for the old id; `#settleReset` moves the rest.
   */
  #resetSession(id: string, note: string | null, byPerson: boolean, text = ''): void {
    this.#resetWishes.delete(id);
    if (this.#closing || this.#options.newChat === null || this.#options.noAgent) return;
    const record = this.#stored(id);
    const old = this.#pool.find(id);
    if (!record || this.#liveChat(id) !== old) return;
    const main = id === this.#mainPin && this.#options.mainSession !== undefined;
    const spec = resetSpec(
      record,
      old ? { options: old.configOptions, mode: old.permissionMode, mcp: old.mcpServersOn } : null,
      this.#permissionMode ?? 'manual',
      this.#mcpOffers().map(({ name }) => name),
    );
    const fresh = this.#buildChat(main);
    if (!fresh.startOver(spec)) {
      console.log(`lotsman: start over — ${id} cannot be started over here`);
      this.#revokeToken(fresh);
      this.#pool.remove(fresh);
      this.#drop(fresh);
      return;
    }
    const shown = old !== undefined && old === this.#pool.visible;
    const listening = shown && old?.listening === true;
    const unsent = old ? old.unsent : this.#drafts.take(id);
    old?.dropUnsent();
    this.#resetSlots.set(fresh, resetSlot(record));
    if (note !== null) this.#carry.set(fresh, note);
    if (main) this.#unpinMain();
    // What the person wrote and did not send is theirs, not the conversation's: back into the entry.
    const entry = [text, unsent].filter((part) => part.trim() !== '').join('\n\n');
    if (entry !== '') fresh.restoreDraft(entry);
    // The person asked for it, so they get the fresh chat; a session's own reset stays where it was.
    if (byPerson || shown) {
      this.#awaitedOpen = null;
      this.#setOpenRecord(null);
      this.#sessions.clearSelection();
      if (main) this.#sessions.markMainStart();
      this.#show(fresh);
      this._contentPage.title = main ? _('Main session') : APP_NAME;
      this._contentHeader.showTitle = false;
      this._split.showContent = true;
    }
    if (old) this.#retire(old, false);
    // Hands-free goes on in the fresh chat; the old one let go of the microphone just above.
    if (listening) fresh.toggleListening(true);
    this.#onActivity();
  }

  /** The main session was started over: nothing is pinned until its fresh chat files a session. */
  #unpinMain(): void {
    const main = this.#options.mainSession;
    if (!main) return;
    try {
      writeMainPin(main.pinFile, DEFAULT_MAIN_SESSION_KEY, null);
    } catch (error) {
      console.log(`lotsman: main session pin — ${error instanceof Error ? error.message : String(error)}`);
    }
    this.#mainPin = null;
    this.#sessions.setMainId(null);
  }

  /**
   * A fresh chat filed its session: what the replaced one had moves to it. The desk's holders and
   * notices, the place in the tree (its parent, and the sessions it started), and the person's own name.
   */
  #settleReset(chat: LotsmanChat, id: string): void {
    const slot = this.#resetSlots.get(chat);
    if (!slot) return;
    this.#resetSlots.delete(chat);
    this.#desk.moved(slot.from, id);
    this.#options.ownFolder?.moved(slot.from, id);
    const setParent = this.#options.setParent;
    try {
      if (setParent && slot.parent !== undefined) setParent(id, slot.parent);
      if (setParent)
        for (const record of this.#sessionHost().heads())
          // A subagent stays with the conversation that ran it (ADR 0051).
          if (record.parent === slot.from && record.id !== id && !isAgentChild(record))
            setParent(record.id, id);
      this.#refreshSessions();
      if (slot.title !== undefined) this.#applyTitle(id, slot.title);
      if (slot.favourite) void this.#moveStar(slot.from, id);
    } catch (error) {
      console.log(`lotsman: start over, ${id} — ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The star is the person's mark on what goes on, not on the conversation that ended (ADR 0067). */
  async #moveStar(from: string, to: string): Promise<void> {
    const { shelf } = this.#options;
    try {
      await shelf?.call('favourite', { ids: [to], on: true });
      await shelf?.call('favourite', { ids: [from], on: false });
      this.#syncStore();
    } catch (error) {
      console.log(`lotsman: start over, ${to} — ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Run the resets sessions asked for, each once its turn is over and its answer spoken: the tool
   * answers "requested" and the turn that called it still has a sentence to say. Polled, because the
   * end of speech moves no chat state the window hears of.
   */
  #watchResets(): void {
    if (this.#resetSource !== null || this.#closing) return;
    this.#resetSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESET_POLL_MS, () => {
      if (this.#closing) {
        this.#resetSource = null;
        return GLib.SOURCE_REMOVE;
      }
      for (const [id, note] of this.#resetWishes) {
        const chat = this.#pool.find(id);
        const obstacles = chat
          ? {
              turnRunning: chat.turnRunning || chat.awaitingPerson || chat.queued > 0,
              speaking: chat.speaking,
            }
          : null;
        if (resetDue(obstacles)) this.#resetSession(id, note, false);
      }
      if (this.#resetWishes.size > 0) return GLib.SOURCE_CONTINUE;
      this.#resetSource = null;
      return GLib.SOURCE_REMOVE;
    });
  }

  /**
   * Ask for a name and store it. The store's answer replaces the window's copy, so the row, the header
   * and a later `#open` all read the name that is on disk — not the one that was typed.
   */
  #rename(id: string): void {
    const renameSession = this.#options.renameSession;
    const listed = this.#records.find((candidate) => candidate.id === id);
    if (!renameSession || !listed) return;
    showRenameDialog(this, this.#fresh(listed), (title) => {
      let renamed: SessionRecord;
      try {
        renamed = renameSession(id, title);
      } catch (error) {
        // The name stays what it was on disk and on screen; the reason goes where the window's other
        // store failures go.
        console.log(`lotsman: rename — ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      this.#list(this.#records.map((record) => (record.id === id ? renamed : record)));
      this.#sessions.setSessions(this.#records);
      this.#showActivity();
      if (this.#openRecord?.id === id) {
        this.#setOpenRecord(renamed);
        this.#nameContent(renamed);
      }
    });
  }

  /**
   * `win.new-chat`: the sidebar button, `<Ctrl>n` and `LOTSMAN_APP_NEW_CHAT` all activate this one action.
   * Window-scoped rather than `app.`: what it resets is this window's composer. Disabled when no
   * directory could be found, so the button is insensitive rather than pointing at nothing.
   */
  #installNewChat(app: Adw.Application): void {
    const action = new Gio.SimpleAction({ name: 'new-chat', enabled: this.#options.newChat !== null });
    action.connect('activate', () => this.#startNewChat());
    this.add_action(action);
    app.set_accels_for_action('win.new-chat', ['<Ctrl>n']);
  }

  /** Where a chat starts when nobody names a folder: the one set for all, else the person's last choice. */
  #newChatFolder(): string {
    const fixed = this.#options.startFolder?.get() ?? null;
    if (fixed !== null && !folderGone(fixed)) return fixed;
    const last = this.#lastCwd;
    if (last !== null && !folderGone(last)) return last;
    return this.#options.newChat?.cwd() ?? GLib.get_home_dir();
  }

  /**
   * The empty composer: no session is open and the first prompt makes one. **Starts nothing** — the
   * agent and `session/new` wait for the prompt, so a window nobody types in owns no process.
   *
   * The draft is left alone: a person who was writing something and reached for New chat has not asked
   * to lose it. `show_content` brings the pane forward on a collapsed window, where this is a tap on the
   * sidebar's own header.
   *
   * **The order is the window's half first, the widget's second, and it is the order a person reads
   * in.** Clearing the selection is what the sidebar shows; `LotsmanChat.newChat()` is what the
   * conversation shows. Both halves together are one event. Since ADR 0015 New chat stops nothing:
   * the chat that was on screen keeps its turn running behind the new one.
   */
  #startNewChat(parent: string | null = null, draft?: string): void {
    if (this.#options.newChat === null) return;
    this.#awaitedOpen = null;
    this.#setOpenRecord(null);
    this.#sessions.clearSelection();
    if (this.#options.noAgent) this.#showPage('no-agent');
    else {
      // A new chat that has not sent yet is reused — its draft is found again — and any other chat,
      // running or not, is left where it is (ADR 0015).
      const chat = this.#pool.forNewChat() ?? this.#buildChat();
      // New chat over a proposed card is the person setting the proposal aside: the start is declined.
      this.#settleProposal(chat, null);
      chat.newChat();
      this.#applyMcpDefaults(chat);
      if (parent !== null) this.#newChatParent.set(chat, parent);
      else this.#newChatParent.delete(chat);
      const kept = this.#drafts.take(NEW_CHAT);
      if (kept !== '') chat.restoreDraft(kept);
      if (draft) chat.restoreDraft(draft);
      this.#show(chat);
    }
    this._contentPage.title = APP_NAME;
    this._contentHeader.showTitle = false;
    this._split.showContent = true;
  }

  /** The servers a chat here can have, and which are on by default (ADR 0052). */
  #mcpOffers(): McpOffer[] {
    const on = this.#options.mcpDefaults?.() ?? null;
    return [
      ...(this.#options.mcpServers ?? []).map(({ name }) => name),
      ...(this.#options.ownMcpServers ? OWN_MCP_AGENTS.map(ownMcpMark) : []),
    ].map((name) => ({ name, on: on === null || on.includes(name) }));
  }

  /** A card built before the person changed the defaults shows the ones of now (ADR 0052). */
  #applyMcpDefaults(chat: LotsmanChat): void {
    const names = this.#options.mcpDefaults?.();
    if (names) chat.chooseNewChatServers(names);
  }

  /** Preferences changed which servers new chats start with: the empty card on screen follows. */
  mcpDefaultsChanged(): void {
    const chat = this.#pool.visible;
    // A proposed card and a chat started over have servers of their own.
    if (!chat || chat.openSessionId !== null || chat.turnRunning) return;
    if (this.#askedCards.has(chat) || this.#resetSlots.has(chat)) return;
    this.#applyMcpDefaults(chat);
  }

  /**
   * A new conversation has its session and its record. The sidebar gets the row at the top and, when the
   * person is still in that chat, marks it open — the transcript already shows what they sent, so this
   * does not go through `#open`, which would replace it with the (empty) stored copy.
   *
   * **This runs before the widget shows the conversation.** `LotsmanChat` calls it from its own
   * `onConversation` handler and then switches its stack, so the row, the selection and the title
   * are in place by the time the transcript is what fills the pane.
   */
  #onConversation(chat: LotsmanChat, record: SessionRecord, current: boolean): void {
    this.#settleProposal(chat, record.id);
    const parent = this.#newChatParent.get(chat);
    this.#newChatParent.delete(chat);
    if (parent !== undefined && this.#options.setParent) {
      try {
        this.#options.setParent(record.id, parent);
        record = { ...record, parent };
      } catch (error) {
        console.log(
          `lotsman: parent of ${record.id} — ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    record = keepListedRecord(record, this.#records);
    this.#list([record, ...this.#records.filter((existing) => existing.id !== record.id)]);
    this.#sessions.setSessions(this.#records);
    this.#showActivity();
    // A chat the person has left while its first prompt was on the way gets its row, not the pane.
    if (!current || chat !== this.#pool.visible) return;
    this.#sessions.select(record.id);
    this.#setOpenRecord(record);
    this.#nameContent(record);
  }

  /** The list was read at startup; a session's folder may be another one since. */
  #onFolder(id: string, cwd: string): void {
    const listed = this.#records.find((record) => record.id === id);
    if (!listed || listed.cwd === cwd) return;
    const record = { ...listed, cwd };
    this.#list(this.#records.map((each) => (each.id === id ? record : each)));
    this.#sessions.setSessions(this.#records);
    this.#showActivity();
    if (this.#pool.visible?.openSessionId !== id) return;
    this.#setOpenRecord(record);
    this.#nameContent(record);
  }

  /** The same for its account. */
  #onAccount(id: string, account: string | null): void {
    const listed = this.#records.find((record) => record.id === id);
    if (!listed || (listed.agentAccount ?? null) === account) return;
    const record = withAccount(listed, account);
    this.#list(this.#records.map((each) => (each.id === id ? record : each)));
    this.#sessions.setSessions(this.#records);
    if (this.#pool.visible?.openSessionId === id) this.#setOpenRecord(record);
  }

  /** The chats that a used-up allowance of `from` stopped and that still stand there. */
  #stoppedAtLimit(from: AgentRef): string[] {
    const archived = archivedIds(this.#records);
    return this.#records.flatMap((listed) => {
      // Put away by the person: a message would bring it back.
      if (archived.has(listed.id)) return [];
      const failed = this.#lastTurnFailed.get(listed.id) ?? listed.lastTurnFailed === true;
      if (!failed || isAgentChild(listed) || isMoved(listed) || this.#pool.find(listed.id)?.turnRunning)
        return [];
      const own = agentRefOf(listed);
      if (
        own.id !== from.id ||
        own.account !== from.account ||
        (own.source ?? 'host') !== (from.source ?? 'host')
      )
        return [];
      // The list has no transcripts, and only one says why the turn failed.
      const notice = noticeOnRecord(this.#fresh(listed).turns, Date.now());
      return notice?.usage && limitNoticeDue(notice, new Set(), Date.now()) ? [listed.id] : [];
    });
  }

  /** One chat was moved off a used-up account: the others that stand there, with one press for all of them. */
  #offerToMoveOthers(from: AgentRef, account: string | null): void {
    const stopped = this.#stoppedAtLimit(from);
    if (stopped.length === 0) return;
    const titles = this.#records.filter(({ id }) => stopped.includes(id)).map(labelOf);
    showResetDialog(
      this,
      moveOthersConfirmation(titles),
      // Asked again on the press: one may have been moved or answered meanwhile.
      () => this.#moveAll(this.#stoppedAtLimit(from), account),
      undefined,
      Adw.ResponseAppearance.SUGGESTED,
    );
  }

  /** The chat of a session that goes to another account; opened for it, unseen, when there is none. */
  async #chatToMove(id: string): Promise<LotsmanChat> {
    // One that is still shutting down would be a second agent on the session.
    await [...this.#retiring].find(([chat]) => chat.openSessionId === id)?.[1];
    const listed = this.#records.find((record) => record.id === id);
    if (this.#closing || !listed) throw new Error(`no session ${id}`);
    return this.#liveChat(id) ?? this.#openStored(this.#fresh(listed));
  }

  /** A few at a time and only while there is memory, like sessions that go on after a restart (ADR 0045). */
  #moveAll(ids: readonly string[], account: string | null): void {
    let failed = 0;
    const queue: ContinuationQueue = new ContinuationQueue({
      room: () => roomForSession().enough,
      start: async (id) => {
        const chat = await this.#chatToMove(id);
        if (!(await chat.goOnWithAccount(account))) throw new Error(`session ${id} stayed on its account`);
      },
      onFailed: (id, error) => {
        failed += 1;
        console.log(`lotsman: ${id} — ${error instanceof Error ? error.message : String(error)}`);
      },
      onChange: () => {
        this.#onActivity();
        if (queue.left > 0 || failed === 0) return;
        const title = fmt(_n('{n} chat stayed where it was', '{n} chats stayed where they were', failed), {
          n: String(failed),
        });
        failed = 0;
        this.#toast(new Adw.Toast({ title, useMarkup: false }));
      },
    });
    queue.add(ids);
  }

  #nameContent(record: SessionRecord): void {
    this.#nameHeader(
      labelOf(record),
      isAgentChild(record)
        ? fmt(_('Subagent of {parent}'), { parent: this.#parentLabel(record) })
        : folderTitle(record.cwd, GLib.get_home_dir(), this.#options.ownFolder?.root() ?? null),
    );
  }

  /** What the content pane shows, in its header bar: a session of this device or of another one. */
  #nameHeader(title: string, subtitle: string): void {
    this._contentPage.title = title;
    this._contentTitle.title = title;
    this._contentTitle.subtitle = subtitle;
    this._contentHeader.showTitle = true;
  }

  /**
   * Continue a session of another device here (ADR 0040): the other device runs its hand-over round, the
   * person accepts or declines on a card, and the session moves. Whatever fails leaves it where it was.
   */
  async #takeOverFrom(
    origin: RemoteOrigin,
    listed: Pick<SessionRecord, 'agent'>,
    round: boolean,
    /** The other device offered it: its round is over, and the person there accepted the report. */
    offered?: { readonly report: string | null; readonly title: string },
  ): Promise<void> {
    const take = this.#options.takeOver;
    if (!take) return;
    const target = takeOverTarget(
      {
        agents: () => this.#ownAgents(),
        hasAccount: (agent, account) => findNewChatAgent(this.#newChatAgents, { id: agent, account }) >= 0,
        review: async (report) => {
          if (!offered) return askTakeOver(this, origin.name, report);
          return take.asksBeforeOffered()
            ? askOffered(this, origin.name, offered.title, report, OFFER_CARD_MS)
            : 'accept';
        },
        isFolder: (path) => GLib.file_test(path, GLib.FileTest.IS_DIR),
        knownFolder: (path) => this.#options.listed.heads().some((record) => record.cwd === path),
        confirmFolder: (path) => askFolderAllowed(this, path),
        servers: () => this.#mcpOffers(),
        confirmServers: (names) => askServersAllowed(this, names),
        chooseFolder: (cwd) => chooseLocalFolder(this, cwd),
        record: (id) => take.record(id),
        put: (record) => take.put(record),
        unput: (id, previous) => take.unput(id, previous),
        fileState: (agent, text, cwd, id, replace, account) =>
          fileAgentState(agent, text, cwd, id, take.stateRoots(account), { replace }),
        unfileState: (path, backup) => unfileAgentState(path, backup),
        start: async (id, note) => {
          // A chat of this session that was read-only (it was moved away once) must not take the note.
          await this.#endSession(id);
          this.#refreshSessions();
          this.#sendTo(id, note);
        },
        stop: (id) => this.#endSession(id),
      },
      { agent: listed.agent, from: origin.device },
    );
    let result: TakeOverResult;
    this.#offerGate.begin(origin.device);
    try {
      result = await take.run(
        origin.device,
        {
          sessionId: origin.sessionId,
          agent: listed.agent,
          fromName: origin.name,
          toName: hostname(),
          round,
          ...(offered ? { report: offered.report } : {}),
        },
        target,
      );
    } catch (error) {
      result = { state: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
    this.#offerGate.end(
      origin.device,
      result.state === 'moved' ? 'moved' : offered && result.state !== 'busy' ? 'failed' : 'kept-by-person',
    );
    this.#refreshSessions();
    this.#lockMoved();
    const say = (heading: string, body: string): void => {
      if (offered) this.#offeredNotice?.force_close();
      const dialog = this.#say(heading, body);
      if (offered) this.#offeredNotice = dialog;
    };
    switch (result.state) {
      case 'moved': {
        const record = this.#options.loadSession(origin.sessionId);
        if (record) this.#open(record);
        if (result.cleanup !== undefined) say(_('The session moved'), result.cleanup);
        return;
      }
      case 'declined':
      case 'busy':
        return;
      case 'refused':
        return say(_('This session cannot move now'), result.reason);
      case 'unconfirmed':
        return say(
          _('Did the session move?'),
          fmt(
            _(
              '{device} did not answer the last step. Look there: if it says the session continues here, it did. {reason}',
            ),
            {
              device: origin.name,
              reason: result.reason,
            },
          ),
        );
      default:
        return say(_('The session did not move'), result.reason);
    }
  }

  /** The launcher ids this window can start. */
  #ownAgents(): readonly string[] {
    const agents = this.#newChatAgents;
    return agents.length ? agents.map((agent) => agent.id) : [this.#options.agent.id];
  }

  /** What New chat offers now: an account may have come or gone since the window opened. */
  get #newChatAgents(): readonly NewChatAgent[] {
    return agentsNow(this.#options.newChatAgents);
  }

  /** The accounts in the settings changed (ADR 0056). */
  accountsChanged(): void {
    for (const chat of this.#pool.all) chat.refreshNewChatAgents();
  }

  /** The agent's own login ran for one of its accounts, from Preferences. */
  accountSignedIn(agentId: string, account: string | null): void {
    // Whose account it is now is not known, so neither is what is left of it.
    this.#limitMemory.forget(agentKey(agentId, account ?? undefined));
    for (const chat of this.#pool.all) chat.accountSignedIn(agentId, account);
  }

  /**
   * Another device offers a session (ADR 0040): answered at once, then taken with the same pull as when
   * the person here asks. The device node checked that the sender may start sessions here.
   */
  takeOffered(offer: SessionOffer): Promise<OfferAnswer> {
    const pane = this.#remoteSessions;
    if (this.#closing || !pane || !this.#options.takeOver) return Promise.resolve(noWindow(hostname()));
    return answerOffer(offer, {
      here: hostname(),
      list: (device) => pane.listFor(device),
      agents: () => this.#ownAgents(),
      state: (device) => this.#offerGate.state(device),
      start: ({ device, name, id, report }, session) => {
        // Begins in the gate before it waits for anything, so a second offer finds it busy.
        const origin: RemoteOrigin = { device, name, online: true, sessionId: id };
        void this.#takeOverFrom(origin, session, false, { report, title: session.label });
      },
    });
  }

  /**
   * "Move to Device…" (ADR 0040): the person picks the device, the agent hands over here, the person
   * accepts its report here, and the other device is offered the session. It then pulls it like any
   * other, and until it has it the session stays as it is.
   */
  async #moveTo(record: SessionRecord): Promise<void> {
    const take = this.#options.takeOver;
    const pane = this.#remoteSessions;
    if (!take || !pane || this.#movingAway.has(record.id)) return;
    this.#movingAway.add(record.id);
    const stays = _('The session did not move');
    try {
      const peers = (await pane.peersWithInfo()).map((peer) => ({ ...peer, rights: take.rightsOf(peer.id) }));
      const choice = await askMoveTarget(
        this,
        labelOf(record),
        agentLabel(record.agent),
        moveTargets(record.agent, peers),
      );
      if (!choice) return;
      const { target, round } = choice;
      let report: string | null;
      try {
        report = await take.offers.prepare(target.id, record.id, round);
      } catch (error) {
        return void this.#say(
          _('This session cannot move now'),
          error instanceof Error ? error.message : String(error),
        );
      }
      // Without a round the choice was the yes; with one the person decides on what it reported.
      if (round && (await askMoveAway(this, target.name, report)) === 'decline') return;
      const answer = await take.offers.offer(target.id, record.id, report);
      if (!answer.accepted) return void this.#say(stays, answer.message);
      const settled = showMoving(this, target.name);
      let outcome: OfferOutcome;
      try {
        outcome = await take.offers.outcome(record.id);
      } catch (error) {
        return void this.#say(
          _('Did the session move?'),
          fmt(_('This window lost track of the move. Look on {device}. {reason}'), {
            device: target.name,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
      } finally {
        settled();
        if (!this.#closing) this.sessionsMoved();
      }
      if (outcome.state === 'kept') this.#say(stays, outcome.message);
    } catch (error) {
      this.#say(stays, error instanceof Error ? error.message : String(error));
    } finally {
      this.#movingAway.delete(record.id);
    }
  }

  /** One sentence in a dialog, for what a take-over ended in. */
  #say(heading: string, body: string): Adw.AlertDialog | null {
    // A move can end after the window did.
    if (this.#closing) return null;
    const dialog = new Adw.AlertDialog({ heading, body });
    dialog.set_body_use_markup(false);
    dialog.add_response('ok', _('OK'));
    dialog.set_default_response('ok');
    dialog.set_close_response('ok');
    dialog.connect('closed', () => {
      if (this.#offeredNotice === dialog) this.#offeredNotice = null;
    });
    dialog.present(this);
    return dialog;
  }

  /**
   * A session another device took over is read-only here: its chat cannot send and says where the
   * conversation continues. Called when the list was read again and when a chat opens.
   */
  #lockMoved(): void {
    for (const record of this.#records) {
      const chat = this.#pool.find(record.id);
      if (chat) this.#lockIfMoved(chat, record);
    }
  }

  #lockIfMoved(chat: LotsmanChat, record: SessionRecord): void {
    // A subagent goes where its chat goes.
    const moved = isAgentChild(record) ? (this.#parentOf(record.id) ?? record) : record;
    if (isMoved(moved) && moved.movedTo) {
      chat.setSendReason(fmt(_('This session continues on {device}.'), { device: moved.movedTo.name }));
      this.#movedChats.add(chat);
    } else if (this.#movedChats.delete(chat)) chat.setSendReason(undefined);
  }

  /** The options probe wrote an entry: a waiting new chat shows it. */
  agentOptionsChanged(): void {
    for (const chat of this.#pool.all) chat.refreshOffered();
  }

  /** The device node said a session moved: read the list again and lock what moved. */
  sessionsMoved(): void {
    if (this.#closing) return;
    this.#refreshSessions();
    this.#lockMoved();
  }

  /**
   * Pull to refresh on the list: read the store again, the way startup did. Another process (`lotsman
   * listen`, the CLI) may have filed sessions since. Always settles the pull, whether or not it read. It
   * reads heads, and a conversation only for a session that is new here (`refreshedList`).
   */
  #refreshSessions(): void {
    try {
      this.#list(refreshedList(this.#records, this.#options.listed.heads(), this.#options.loadSession));
      this.#sessions.setSessions(this.#records);
      // The fresh records know better than what a chat retired since then was remembered with.
      this.#lastTurnFailed.clear();
      this.#showActivity();
    } catch (error) {
      this.#sessions.showError(error instanceof Error ? error.message : String(error));
    }
    this.#sessions.endRefresh();
  }

  #list(records: readonly SessionRecord[]): void {
    this.#records = records.map(forList);
  }

  #load(start: StartRead): void {
    try {
      if ('error' in start) throw start.error;
      this.#list(start.records);
      this.#sessions.setSessions(this.#records);
      // First run: nothing to list, so the window is the chat. With sessions it stays on the list's
      // "pick one" page, as before.
      if (this.#records.length === 0) this.#startNewChat();
    } catch (error) {
      this.#sessions.showError(error instanceof Error ? error.message : String(error));
    }
  }

  /** Session `id` with its transcript; a store that cannot be read falls back to the copy in hand. */
  #stored(id: string): SessionRecord | undefined {
    try {
      return this.#options.loadSession(id);
    } catch {
      return this.#records.find((record) => record.id === id);
    }
  }

  /**
   * The record as the store holds it now. The window's list was read at startup, and a session that
   * streamed or was created since is longer on disk — showing the startup copy would be a transcript
   * that loses its own last answer. A read that fails falls back to the copy in hand, which has no transcript.
   */
  #fresh(record: SessionRecord): SessionRecord {
    try {
      return this.#options.loadSession(record.id) ?? record;
    } catch {
      return record;
    }
  }

  /**
   * Show a session in the content pane.
   *
   * `show_content = true` is what makes the collapsed window work at all. Its default is **false**
   * (`Adw-1.gir`: `default-value="FALSE"`, and read back at runtime), so on a narrow window the
   * sidebar is what shows, and until a row set it nothing ever brought the content pane forward.
   * Peer review caught that. Setting it is also what makes libadwaita's own back button appear —
   * see `window.blp`'s content header.
   *
   * **The freshness read stays here and the showing goes to the widget.** `#fresh` is the *store's*
   * question — this window is the half that read the list at startup and therefore the half that knows
   * its copy may be stale — while binding the agent, loading the transcript and choosing between
   * `open` and `empty` are all the conversation's. `LotsmanChat.open` is handed the record this file
   * decided on, which is why the title below and the transcript beside it cannot name two different
   * sessions.
   */
  #open(listed: SessionRecord): void {
    // A retired chat of this conversation may still be shutting its agent down. Binding a second chat
    // now would let a prompt start a second agent on the same session, so the open waits for it; a
    // later open or New chat supersedes the wait.
    const retiring = [...this.#retiring].find(([chat]) => chat.openSessionId === listed.id);
    if (retiring && !this.#pool.find(listed.id)) {
      this.#awaitedOpen = listed.id;
      void retiring[1].then(() => {
        if (this.#awaitedOpen !== listed.id || this.#closing) return;
        this.#awaitedOpen = null;
        this.#open(listed);
      });
      return;
    }
    this.#awaitedOpen = null;
    const record = this.#fresh(listed);
    this.#setOpenRecord(record);
    // A conversation that is still alive is shown as it is — its turn keeps streaming. Otherwise a
    // chat is opened on the stored copy, with any text left unsent when it was retired.
    let chat = this.#pool.find(record.id);
    if (!chat) chat = this.#openStored(record);
    this.#lockIfMoved(chat, record);
    this.#show(chat);
    this.#selfControl?.noteOpen(record.id);
    this.#continue?.seen(record.id);
    // The title can be shown now: it names the session, not the app, so it is no longer the
    // double title the template's content header hides it against.
    this.#nameContent(record);
    this._split.showContent = true;
  }

  /**
   * Collapse the sidebar below `COLLAPSE_WIDTH_PX`, and only below it.
   *
   * Copied from `@gjsify/adwaita-app`'s `createNavShell` rather than imported, because the packaged
   * shell cannot host this window — see the file header. The number is the same, and the reason is the
   * same: it is where a 300 px sidebar plus a readable conversation stops being possible.
   *
   * `Adw.Breakpoint` rather than a `size-allocate` handler, so the condition is declared once and
   * the framework owns the transition — a handler that sets `collapsed` on every allocation also
   * fights the person's own toggle, which is the kind of bug that only shows up on a resize.
   */
  #applyBreakpoint(): void {
    const condition = Adw.BreakpointCondition.parse(`max-width: ${COLLAPSE_WIDTH_PX}px`);
    if (!condition) return;
    const breakpoint = new Adw.Breakpoint({ condition });
    breakpoint.add_setter(this._split, 'collapsed', true);
    this.add_breakpoint(breakpoint);
  }

  // ─── closing, and the hooks that photograph everything above ────────────────────────────────

  /**
   * Close with a live turn: cancel, wait, terminate, and only then let the window go.
   *
   * **`return true` holds the close**, and the second `close()` after `shutdown()` is what actually
   * closes it — `#closing` is what keeps that second call from being held again, so this cannot loop.
   * The order inside `shutdown()` is plan §6's and is not interchangeable: cancelling first gives the
   * agent the chance to answer `cancelled` and flush, and terminating first would SIGTERM it out of
   * the turn it is in the middle of, which is the one ordering that loses work.
   *
   * **A close with nothing running is left to GTK.** The handler asks the widget whether anything is
   * running at all, so the common case — a window somebody opened, read and closed — does not go
   * through an async path.
   *
   * **The dialogs and the shutdown are the widget's; the timers are this file's.** `LotsmanChat` owns
   * the permission, failure and login dialogs and the agent behind them, so the ordering that matters
   * — name the reason, then take the dialog down — lives there as `dismissPermission` followed by
   * `closePermission`. What is left here is the hook timers, which are armed by this file and must die
   * with the window rather than fire into one that is gone.
   */
  #watchCloseRequest(): void {
    this.connect('close-request', () => {
      if (this.#closing) return false;
      // Also when it only goes to the background: a page is a window of this one.
      this.#pages?.close();
      // A restart must end the process; hiding it would keep the old copy alive (see `SelfControlSurface.quit`).
      if (!this.#quitting && this.#keepInBackground()) return true;
      // **A dialog is a reason to run the close path, even with nothing running.** It is modal, so it
      // blocks the window — and a close-request it swallows would leave a window that cannot be
      // closed.
      //
      // The reason is named **before** the widget goes down, and that order is the point:
      // `dismissPermission` settles the question, and only then does `closePermission` make the dialog
      // report a dismissal — which would land on nothing, because there is no longer an open question.
      // Both answers are `cancelled` over the wire, and only one of them says which ending this was.
      // Every live chat, not just the visible one: a hidden chat's question is just as open.
      const chats = [...this.#pool.all];
      // While the questions are still open: the last look may be older than the newest of them.
      if (this.#selfControl) recordUnfinished(this.#selfControl, this.#unfinished());
      for (const chat of chats) {
        chat.dismissPermission('window-closed');
        chat.closePermission();
        // A failure dialog is the same case: it is modal, so a close-request it swallowed would leave
        // a window that cannot be closed. Nothing is waiting on it, so taking it down before the async
        // close path costs nothing.
        chat.closeFailure();
        chat.closeLogin();
      }
      // The staging timer dies with the window. `source_remove` is only reached for a timer that has
      // not fired yet — the callback clears the field before it returns, so an already-fired id is
      // never removed twice.
      if (this.#permissionSource !== null) {
        GLib.source_remove(this.#permissionSource);
        this.#permissionSource = null;
      }
      if (this.#selfControlSource !== null) {
        GLib.source_remove(this.#selfControlSource);
        this.#selfControlSource = null;
      }
      // The person ended whatever still ran: the next start offers to go on with it (ADR 0045). A restart
      // has closed the record already.
      this.#selfControl?.journal.end('quit');
      for (const source of this.#runRequestSources) GLib.source_remove(source);
      this.#runRequestSources.clear();
      this.#remoteQuestions?.dispose();
      if (this.#remoteTimer) GLib.source_remove(this.#remoteTimer);
      if (this.#hostTimer) GLib.source_remove(this.#hostTimer);
      for (const source of this.#graceSources) GLib.source_remove(source);
      this.#graceSources.clear();
      this.#hostTimer = 0;
      this.#remoteTimer = 0;
      this.#remoteSessions?.dispose();
      this.#screenLock.dispose();
      for (const source of this.#confirmSources) GLib.source_remove(source);
      this.#confirmSources.clear();
      // Same for the failure-dialog hooks: a window closed between arming them and the failure
      // arriving would otherwise be called back into — and the walk opens sessions, which is the last
      // thing a closing window should do.
      if (this.#failureHooks.source !== null) {
        GLib.source_remove(this.#failureHooks.source);
        this.#failureHooks.source = null;
      }
      if (this.#newChatSource !== null) {
        GLib.source_remove(this.#newChatSource);
        this.#newChatSource = null;
      }
      if (this.#midTurnSource !== null) {
        GLib.source_remove(this.#midTurnSource);
        this.#midTurnSource = null;
      }
      if (this.#sessionInfoSource !== null) {
        GLib.source_remove(this.#sessionInfoSource);
        this.#sessionInfoSource = null;
      }
      for (const source of [this.#sweepSource, this.#activitySource]) {
        if (source !== null) GLib.source_remove(source);
      }
      this.#sweepSource = null;
      this.#activitySource = null;
      // Before any chat shuts down and empties its entry. Without a place to keep it, say so in the log.
      this.#saveUnsent();
      const drafts = chats.filter((chat) => chat.unsent.trim() !== '').length + this.#drafts.size;
      if (drafts > 0 && this.#options.unsentDir === undefined)
        console.log(`lotsman: closing — unsent text in ${drafts} conversation(s) is not kept`);
      // A window that closes with nothing running shuts no chat down, so the chats do not say it.
      const pictures = unsentImagesLine(chats.reduce((sum, chat) => sum + chat.unsentImageCount, 0));
      if (pictures !== null) console.warn(pictures);
      for (const chat of Array.from(this.#proposed.keys())) this.#settleProposal(chat, null);
      const busy = chats.some((chat) => chat.turnRunning || chat.agentRunning);
      if (!busy && this.#retiring.size === 0) return false;
      this.#closing = true;
      void (async () => {
        // Settled, not all: one agent that fails to stop must not keep the window open.
        const results = await Promise.allSettled([
          ...chats.map((chat) => chat.shutdown().then(() => this.#release(chat))),
          ...this.#retiring.values(),
        ]);
        for (const result of results)
          if (result.status === 'rejected')
            console.log(
              `lotsman: closing — a chat did not shut down cleanly: ${
                result.reason instanceof Error ? result.reason.message : String(result.reason)
              }`,
            );
        this.#closing = false;
        this.close();
      })();
      return true;
    });
  }

  /**
   * A closed window whose sessions still work goes to the background instead (plan session-host 3.8):
   * hidden, every chat and its hosted session untouched, so a running turn finishes and a card still
   * waits for the person (published to other devices and notified, ADR 0030, 0034). Opening Lotsman
   * again shows the same window. Once nothing works any more the window closes for real, through the
   * whole close path. Quit (Ctrl+Q) still ends everything.
   */
  #keepInBackground(): boolean {
    const service = this.#options.sessionService;
    if (!service?.busy) return false;
    this.set_visible(false);
    console.log(
      `lotsman: window closed; ${service.all.filter((h) => h.openCards.length || h.controller.turnRunning).length} session(s) keep running`,
    );
    if (this.#backgroundSource === null)
      this.#backgroundSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, BACKGROUND_CHECK_MS, () => {
        if (this.get_visible()) {
          this.#backgroundSource = null;
          return GLib.SOURCE_REMOVE;
        }
        if (service.busy) return GLib.SOURCE_CONTINUE;
        this.#backgroundSource = null;
        this.close();
        return GLib.SOURCE_REMOVE;
      });
    return true;
  }

  /**
   * Apply the startup hooks.
   *
   * **Logged, not silently ignored.** A hook that does nothing is indistinguishable from a typo in
   * its name, and the whole point of a hook is to be relied on; the first version of a surface whose
   * states cannot be screenshotted is one where nobody knows which ones were ever looked at. Every
   * line that says "not yet" says it because at this stage that is the truth rather than an excuse.
   *
   * **Still the app's, even though most of what they press is the widget's.** A hook exists so a state
   * a pointer alone can reach is reachable without one, and the states in question are *this window's*
   * — the session it opens, the notice banner it shows, the Preferences dialog it owns. Each one goes
   * through the widget's own method rather than around it, which is the same rule they already followed
   * for the composer: a screenshot is of the surface, never of a re-implementation of it.
   *
   * `LOTSMAN_APP_SESSION` is the first one acted on: it opens the session exactly as a click would, so
   * the collapsed content pane and its back button are reachable without a pointer.
   */
  #applyDevHooks(hooks: LotsmanHooks): void {
    if (hooks.remoteCard !== undefined && this.#remoteSessions)
      this.#remoteCardHook(hooks.remoteCard, hooks.remotePrompt);
    if (hooks.session !== undefined) {
      const record = this.#sessions.select(hooks.session);
      if (record) this.#open(record);
      else console.log(`lotsman: LOTSMAN_APP_SESSION=${hooks.session} — no such session in the list`);
    }
    if (hooks.config !== undefined) {
      const spec = parseConfigOptionSpec(hooks.config);
      if (!spec) {
        // A hook that cannot be parsed is a typo, and a typo that silently did nothing is how a surface
        // ends up with a screenshot nobody can account for. Named loudly, with the format.
        console.log(
          `lotsman: LOTSMAN_APP_CONFIG=${hooks.config} — not in "configId=valueId" form, not acted on`,
        );
      } else if (!this.#chat.hasChat) {
        console.log('lotsman: LOTSMAN_APP_CONFIG — no session is open, so there is no agent to ask');
      } else {
        console.log(
          `lotsman: LOTSMAN_APP_CONFIG — setting ${spec.controlId} to ${spec.value} through the real path`,
        );
        // Through `stageConfigOption`, so the prompt that starts the agent, the `session/load` that
        // binds it and the `session/set_config_option` that sets the value are all the real ones. A hook
        // that set the option itself would photograph a state the window cannot reach.
        //
        // **Applied before `LOTSMAN_APP_THINKING`, and that order decides what happens when both are set.**
        // `stageConfigOption` starts the agent itself when there is none — an option can only be set on
        // a live agent, and the agent starts on the first prompt (plan §6). So this hook sends the
        // prompt, and the `thinking` hook below finds a turn already in flight and does nothing. That is
        // the wanted outcome rather than a collision: one prompt, one turn, one set.
        void this.#chat.stageConfigOption(spec.controlId, spec.value, hooks.prompt);
      }
    }
    if (hooks.menu !== undefined) {
      const page = hooks.menu;
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
        const opened = this.#chat.openComposerMenu(page);
        console.log(
          `lotsman: LOTSMAN_APP_MENU=${page} — ${opened ? 'opened' : 'no such page for this agent'}`,
        );
        return GLib.SOURCE_REMOVE;
      });
    }
    if (hooks.draft !== undefined) {
      const draft = hooks.draft;
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
        this.#chat.restoreDraft(draft);
        console.log('lotsman: LOTSMAN_APP_DRAFT — text in the entry, nothing sent');
        return GLib.SOURCE_REMOVE;
      });
    }
    if (hooks.permission === true) {
      // **A poll, not a straight call, and the wait is the point.** A real request — the stand-in
      // agent's own mid-turn question, or a real agent's — is the better thing to photograph, and it
      // arrives a moment after the prompt goes out. So this asks again every
      // `PERMISSION_STAGE_POLL_MS` and only stages its fixture request if the gate has not been asked
      // by then; with `LOTSMAN_STANDIN_PERMISSION=1` the agent's question wins and this one never appears.
      // Staging straight away would mean the fixture always won, which would make `LOTSMAN_APP_PERMISSION`
      // untestable against a real agent.
      // A GLib timeout rather than `setTimeout`: the staging must happen on the GTK main loop, and a
      // pending timer must die with the window instead of firing into a window that is gone.
      this.#permissionSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PERMISSION_STAGE_POLL_MS, () => {
        this.#permissionTicks += 1;
        const waitedMs = this.#permissionTicks * PERMISSION_STAGE_POLL_MS;
        // The agent asked: its own question is on screen, which is what this run wanted to photograph.
        // Waiting for the deadline after that would put a second dialog in the queue behind it.
        const asked = this.#chat.permissionAsked;
        // Nothing is running and the first tick has passed: there is no agent that could ask, so
        // waiting buys nothing and a screenshot run should not sit through a deadline for its dialog.
        const idle = !this.#chat.turnRunning && this.#permissionTicks > 1;
        const outwaited = waitedMs >= PERMISSION_STAGE_DEADLINE_MS;
        if (asked || idle || outwaited) {
          this.#permissionSource = null;
          // `asked` is the one case where this hook has nothing left to do. The other two are the
          // fallback firing, and it goes through the same gate either way.
          if (!asked) this.#stagePermission();
          return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
      });
    }
    if (hooks.confirm !== undefined) this.#stageConfirmation(hooks.confirm);
    if (hooks.memoryPage === true) {
      console.log('lotsman: LOTSMAN_APP_MEMORY_PAGE — opening Memory Use');
      this.activate_action('memory', null);
    }
    if (hooks.processorPage === true) {
      console.log('lotsman: LOTSMAN_APP_PROCESSOR_PAGE — opening Processor Use');
      this.activate_action('processor', null);
    }
    if (hooks.diskPage === true) {
      console.log('lotsman: LOTSMAN_APP_DISK_PAGE — opening Disk Use');
      this.activate_action('disk', null);
    }
    if (hooks.noticeDismiss === true) {
      if (this.#notice) {
        console.log('lotsman: LOTSMAN_APP_NOTICE_DISMISS — pressing the banner’s Got it');
        this._noticeBanner.emit('button-clicked');
      } else {
        console.log('lotsman: LOTSMAN_APP_NOTICE_DISMISS — no notice is showing, nothing to dismiss');
      }
    }
    if (hooks.debug) console.log('lotsman: verbose dev logging on');
    // `LOTSMAN_APP_SPEECH` presses the Conversation toggle, the way `LOTSMAN_APP_STOP` presses Stop —
    // through the widget's own `setReadAloud`, so the button moves with it. **Before `THINKING`**:
    // the point is to see the streamed answer go through the chunker, and a toggle flipped after the
    // turn started would read nothing until the next one. The engine is the silent stand-in
    // `main.ts` built, so this logs the sentences rather than saying them.
    if (hooks.speech === true) {
      if (this.#chat.readAloudOffered) {
        console.log('lotsman: LOTSMAN_APP_SPEECH — switching the Conversation toggle on');
        this.#chat.setReadAloud(true);
      } else {
        console.log('lotsman: LOTSMAN_APP_SPEECH — not offered here, so there is no toggle to press');
      }
    }
    // `LOTSMAN_APP_THINKING` sends a prompt, because this is the step that has a turn to send. It is a real
    // turn against whatever agent was selected — no staged fake stream — because a fake one would test
    // the staging code instead of the window. The prompt defaults to a fixture sentence rather than to
    // anything from the session file: a screenshot must not carry a real conversation out of it.
    if (hooks.thinking === true) {
      const prompt = hooks.prompt ?? 'Summarise this repository in three sentences.';
      const unavailable = this.#chat.sendReason;
      if (unavailable) {
        // The composer refuses to send here, so the hook does too: a hook that could send where a person
        // cannot would photograph a window that does not exist.
        console.log(`lotsman: LOTSMAN_APP_THINKING — not sent: ${unavailable}`);
      } else if (!this.#chat.hasChat) {
        console.log('lotsman: LOTSMAN_APP_THINKING — no session is open, so there is nowhere to send it');
      } else {
        console.log(
          `lotsman: LOTSMAN_APP_THINKING — sending to ${this.#openRecord?.id ?? 'a new chat, which this creates'}`,
        );
        this.#chat.clearDraft();
        this.#chat.prompt(prompt);
      }
    }
    this.#applyStopHook(hooks);
    if (hooks.close === true) {
      // After the window is up and the turn has begun: a close before the first frame is not the button.
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, CLOSE_HOOK_DELAY_MS, () => {
        console.log('lotsman: LOTSMAN_APP_CLOSE — closing the window');
        this.close();
        return GLib.SOURCE_REMOVE;
      });
    }
    this.#applyNewChatHook(hooks);
    this.#applyWinActionHook(hooks);
    this.#applyNewChatMidTurnHook(hooks);
    this.#applyFailureHooks(hooks);
    this.#applyPreferencesHooks(hooks);
    if (hooks.onboarding === true) {
      console.log('lotsman: LOTSMAN_APP_ONBOARDING — staging the provider onboarding page');
      this.#chat.stageOnboarding();
    }
    if (hooks.login === true) {
      console.log('lotsman: LOTSMAN_APP_LOGIN — opening the login dialog');
      // Same choice the menu entry makes: the agent's own sign-in (ADR 0031) where it has one.
      if (this.#chat.canSignIn) this.#chat.openSignIn();
      else this.#chat.openLogin();
    }
  }

  /**
   * `LOTSMAN_APP_NEW_CHAT`: press New chat — through `win.new-chat`, the action the button and `<Ctrl>n` run.
   *
   * **After the running turn, not during it.** Combined with `LOTSMAN_APP_THINKING` the point is to photograph
   * the empty composer *after* a chat exists, and a New chat in the middle of the first answer would
   * photograph a half-streamed one. Nothing running: it fires at once.
   */
  /** `LOTSMAN_APP_WIN_ACTION`: one window action, through `lookup_action` for the reason `#applyNewChatHook` gives. */
  #applyWinActionHook(hooks: LotsmanHooks): void {
    const name = hooks.winAction;
    if (!name) return;
    const action = this.lookup_action(name);
    console.log(
      `lotsman: LOTSMAN_APP_WIN_ACTION — ${action ? `activating win.${name}` : `no action win.${name}`}`,
    );
    action?.activate(null);
  }

  #applyNewChatHook(hooks: LotsmanHooks): void {
    if (hooks.newChat !== true) return;
    const press = (): void => {
      console.log('lotsman: LOTSMAN_APP_NEW_CHAT — activating win.new-chat');
      // The action itself, not `this.activate_action(…)`: on a window GJS resolves that name to
      // `Gio.ActionGroup`'s, which takes the name *without* the `win.` prefix and returns nothing — the
      // prefixed spelling is a silent no-op (measured: the first version of this hook did nothing and
      // logged success). `activate` on the action is what the button's `action-name` ends up calling.
      const action = this.lookup_action('new-chat');
      if (!action) console.log('lotsman: LOTSMAN_APP_NEW_CHAT — no such action on this window');
      else action.activate(null);
    };
    if (!this.#chat.turnRunning) {
      press();
      return;
    }
    this.#newChatSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FAILURE_HOOK_STEP_MS, () => {
      if (this.#chat.turnRunning) return GLib.SOURCE_CONTINUE;
      this.#newChatSource = null;
      press();
      return GLib.SOURCE_REMOVE;
    });
  }

  /**
   * `LOTSMAN_APP_NEW_CHAT_MIDTURN`: press New chat once the running turn has streamed something and is still
   * going — the one-keystroke path that used to leave the old answer streaming into the empty pane.
   * Through the same action as the button. Polls, because the turn starts a moment after the hook runs.
   */
  #applyNewChatMidTurnHook(hooks: LotsmanHooks): void {
    if (hooks.newChatMidTurn !== true) return;
    this.#midTurnSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MIDTURN_HOOK_STEP_MS, () => {
      if (!this.#chat.turnRunning || this.#chat.streamed === 0) return GLib.SOURCE_CONTINUE;
      this.#midTurnSource = null;
      console.log(
        'lotsman: LOTSMAN_APP_NEW_CHAT_MIDTURN — activating win.new-chat with the turn still running',
      );
      const action = this.lookup_action('new-chat');
      if (!action) console.log('lotsman: LOTSMAN_APP_NEW_CHAT_MIDTURN — no such action on this window');
      else action.activate(null);
      return GLib.SOURCE_REMOVE;
    });
  }

  /** `LOTSMAN_APP_PREFERENCES` opens the dialog through its action; `LOTSMAN_APP_PREFERENCES_AGENT` also chooses a row. */
  #applyPreferencesHooks(hooks: LotsmanHooks): void {
    if (
      hooks.preferences !== true &&
      hooks.preferencesAgent === undefined &&
      hooks.preferencesPage === undefined &&
      hooks.sessionInfoServer === undefined
    )
      return;
    const dialog = this.#preferences;
    const app = this.application;
    if (!dialog || !app) {
      console.log('lotsman: LOTSMAN_APP_PREFERENCES — this window has no preferences dialog');
      return;
    }
    console.log('lotsman: LOTSMAN_APP_PREFERENCES — opening the dialog through app.preferences');
    app.activate_action('preferences', null);
    // `LOTSMAN_APP_SESSION_INFO_SERVER` implies the one page its server lives on, when no page was named.
    const page =
      hooks.preferencesPage ?? (hooks.sessionInfoServer !== undefined ? 'session-info' : undefined);
    if (page !== undefined) {
      const shown = dialog.showPage(page);
      console.log(`lotsman: LOTSMAN_APP_PREFERENCES_PAGE — ${shown ? `showing ${page}` : `no page ${page}`}`);
    }
    this.#applySessionInfoServerHook(hooks.sessionInfoServer);
    const key = hooks.preferencesAgent;
    if (key === undefined) return;
    // The rows are final once the host detection (if any) has answered; the dialog says when.
    void dialog.ready().then(() => {
      const outcome = dialog.select(key);
      const said: Record<typeof outcome, string> = {
        chose: `chose ${key} through the dialog`,
        unchanged: `${key} is already the saved choice — nothing written`,
        refused: 'the dialog is locked (the settings file is not overwritten) — nothing written',
        failed: `choosing ${key} did not save — see the dialog`,
        missing: `no row ${key} in the dialog`,
      };
      console.log(`lotsman: LOTSMAN_APP_PREFERENCES_AGENT — ${said[outcome]}`);
    });
  }

  /**
   * `LOTSMAN_APP_SESSION_INFO_SERVER`: poll until that server's row has an answer to show, then open
   * it through `LotsmanChat.openSessionInfoServer` — the row's own tap, which the devtools plane
   * cannot press (`hooks.ts`). A server that never answers, or answers with no tools, times out
   * rather than polling forever against an agent that is not there.
   */
  #applySessionInfoServerHook(name: string | undefined): void {
    if (name === undefined) return;
    let ticks = 0;
    this.#sessionInfoSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SESSION_INFO_POLL_MS, () => {
      ticks += 1;
      const opened = this.#chat.openSessionInfoServer(name);
      const outwaited = ticks * SESSION_INFO_POLL_MS >= SESSION_INFO_DEADLINE_MS;
      if (opened || outwaited) {
        this.#sessionInfoSource = null;
        console.log(
          `lotsman: LOTSMAN_APP_SESSION_INFO_SERVER=${name} — ${opened ? 'opened' : 'no server by that name answered with tools in time'}`,
        );
        return GLib.SOURCE_REMOVE;
      }
      return GLib.SOURCE_CONTINUE;
    });
  }

  /**
   * Arm `LOTSMAN_APP_DISMISS_FAILURE`, `LOTSMAN_APP_CHOOSE_MODEL` and `LOTSMAN_APP_SWITCH`.
   *
   * **All three are about controls that nothing outside the process can press.** `ActivateWidget` on the
   * failure dialog's response button reports `true` and dismisses nothing, `Adw.AlertDialog` has no
   * callable `response()`, and neither can a pointer (measured; `hooks.ts` has the three-way result), so
   * the sidebar row, the dialog's own Close and the dialog's model button are the last three
   * pointer-only controls in this window. A guard that cannot be observed is a guard that has not been
   * checked, and the guards in question are the ones that decide whether a failure is shown once or on
   * every state move, and whether its one button reaches the dropdown it names.
   *
   * **Armed but idle until a failure is on screen** — see `#failureHooksStep`. Nothing here runs at
   * startup, so a run that sets these hooks and never fails is a run that did what it was asked and
   * said nothing, rather than a run that switched sessions for no reason.
   */
  #applyFailureHooks(hooks: LotsmanHooks): void {
    const switchTo = hooks.switchTo ?? [];
    if (hooks.dismissFailure !== true && hooks.chooseModel !== true && switchTo.length === 0) return;
    this.#failureHooks.dismiss = hooks.dismissFailure === true;
    this.#failureHooks.chooseModel = hooks.chooseModel === true;
    this.#failureHooks.switchTo = [...switchTo];
    this.#failureHooks.waiting = true;
    this.#failureHooks.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FAILURE_HOOK_STEP_MS, () =>
      this.#failureHooksStep(),
    );
  }

  /**
   * One step of the failure-dialog hooks: dismiss, then walk the sessions.
   *
   * **`failureShown` is the trigger, because it is the one thing that says the dialog is up.** The
   * widget sets it at the moment the dialog is presented and never clears it, so the first tick that
   * finds it is the tick after the failure was photographed — a `status === 'failed'` test would fire
   * on the same snapshot, before `present()` had a frame, and the screenshot would catch a dialog on
   * its way in.
   *
   * **The dismissal is the dialog's own `close()`, and that *is* the person's Close.** This dialog has
   * one response, and `scripts/probes/alert-dialog-close.mjs` (case 1) measures that an external
   * `close()` emits `closed` and then `response("close")` — the same pair with the same argument the
   * button produces. That is still right on the `'model'` dialog, which has a second response: the
   * dismissal reports `"close"` and never the remedy.
   *
   * **The other arm is a press, and it goes through the dialog too.** `LOTSMAN_APP_CHOOSE_MODEL` reaches
   * `FailureDialog.chooseModel()` through the widget, which emits the `response` signal libadwaita's
   * own handler answers to — so the modal takes itself down and the dropdown opens in libadwaita's
   * order. Opening the dropdown directly would photograph a popover with the modal still up, which is
   * not a state a person can be in.
   */
  #failureHooksStep(): boolean {
    const hooks = this.#failureHooks;
    if (hooks.source === null) return GLib.SOURCE_REMOVE;
    if (hooks.waiting) {
      if (!this.#chat.failureShown) return GLib.SOURCE_CONTINUE;
      hooks.waiting = false;
      if (hooks.dismiss) {
        console.log('lotsman: LOTSMAN_APP_DISMISS_FAILURE — closing the failure dialog');
        hooks.dismiss = false;
        this.#chat.closeFailure();
        // **A step of its own, so the walk starts only after the dismissal has had a frame.** The
        // question these hooks exist for is whether the *same* failure comes back on the emit a
        // session switch causes, and a walk that began in the same tick would be photographed with
        // the dialog never having been visibly closed.
        return GLib.SOURCE_CONTINUE;
      }
      if (hooks.chooseModel) {
        // **One press, and the log says whether it happened.** `chooseModelInDialog` answers `false` for
        // a dialog that is not up or that carries no such response — which is the state this run *should*
        // be in with `LOTSMAN_STANDIN_CONFIG` unset, and a screenshot in that state has to be recognisable
        // as "the button was never offered" rather than as a broken fixture.
        const pressed = this.#chat.chooseModelInDialog();
        console.log(
          `lotsman: LOTSMAN_APP_CHOOSE_MODEL — ${
            pressed ? 'pressing Choose another model' : 'the dialog offers no such button'
          }`,
        );
        hooks.chooseModel = false;
        // **The timer stops here**, so a `LOTSMAN_APP_SWITCH` walk in the same run is not photographed over
        // an open popover: one press is the whole photograph, and the walk would close the session the
        // dropdown is standing in. The popover appears inside that call and paints on the next frame.
        if (pressed) {
          hooks.source = null;
          return GLib.SOURCE_REMOVE;
        }
      }
    }
    const next = hooks.switchTo.shift();
    if (next === undefined) {
      hooks.source = null;
      return GLib.SOURCE_REMOVE;
    }
    const record = this.#sessions.select(next);
    if (record === undefined) {
      console.log(`lotsman: LOTSMAN_APP_SWITCH=${next} — no such session in the list, not opened`);
    } else {
      // `#open`, because that is what a row click does — `SessionList`'s `onOpen` is a closure over
      // this method. A hook that called the widget's agent directly would skip the window's own half
      // and photograph a session the window did not open.
      console.log(`lotsman: LOTSMAN_APP_SWITCH — opening ${next}`);
      this.#open(record);
    }
    return GLib.SOURCE_CONTINUE;
  }

  /**
   * Press Stop once the turn is running, for `LOTSMAN_APP_STOP`.
   *
   * **Once, synchronously, because the turn already exists.** `AgentSession.prompt()` assigns `#turn`
   * *before its first `await`* (`agent-session.ts`; every statement above that one is synchronous),
   * and `LOTSMAN_APP_THINKING` calls it immediately above this one — so there is nothing to wait for, and a
   * poll over an already-set field either fires on its first tick or has already missed the turn.
   *
   * **Through the composer's handler, not the controller.** See `hooks.ts`: the ordering the screenshot
   * has to show — the permission dialog dismissed with `turn-cancelled` first, then the cancel sent — is
   * the *surface's* contribution, and bypassing it would photograph the controller. `pressAction()`
   * is the composer's own Stop, which is why this is still a press rather than a cancel.
   */
  #applyStopHook(hooks: LotsmanHooks): void {
    if (hooks.stop !== true && hooks.stopEscape !== true) return;
    if (!this.#chat.hasChat) {
      console.log('lotsman: LOTSMAN_APP_STOP — no session is open, so there is no turn to stop');
      return;
    }
    // **No timer, and the earlier version had one that could not do anything.** `AgentSession.prompt()`
    // assigns `#turn` *before its first `await`* (`agent-session.ts`, and every statement above that
    // is synchronous), so by the time `LOTSMAN_APP_THINKING` has called it — and it is the statement right
    // above this one — `turnRunning` is already true. A poll over that either fires on its first tick
    // or has already missed the turn, which is why the version this replaces gave up on tick 2 and left
    // its own deadline unreachable. One check, and the log says what it did.
    if (!this.#chat.turnRunning) {
      console.log('lotsman: LOTSMAN_APP_STOP — no turn is running, so nothing was stopped');
      return;
    }
    if (hooks.stopEscape === true) {
      // Escape's path and only Escape's. See `hooks.ts`: `PermissionDialog` reports a dismissal as the
      // id `'close'`, `decideFromView` maps that to `not-answered: dismissed`, and `answerFor` sends
      // `cancelled` — so `dismissPermission('dismissed')` is literally what Escape does, and the turn
      // keeps running afterwards, which is the difference from Stop that `dismissed` names.
      console.log('lotsman: LOTSMAN_APP_STOP_ESCAPE — dismissing the open permission dialog as Escape does');
      this.#chat.dismissPermission('dismissed');
      this.#chat.closePermission();
    }
    if (hooks.stop === true) {
      console.log('lotsman: LOTSMAN_APP_STOP — pressing Stop');
      this.#chat.pressAction();
    }
  }

  /**
   * Put a fixture permission request through the **real** gate, for `LOTSMAN_APP_PERMISSION`.
   *
   * **Nothing here builds a dialog.** It asks the same `AgentSession` the agent's own requests go
   * through, which means what a screenshot shows is the gate's behaviour and not a picture of one: the
   * buttons are the options this request offers, the body is what `permissionView` projects, and an
   * Escape on it produces the same `cancelled` the agent would get. A hook that constructed its own
   * dialog would photograph a widget and prove nothing about the gate.
   *
   * **The answer is logged, never recorded.** `stagePermissionRequest` does not write a transcript
   * line, and this hook deliberately does not invent one: a decision nobody made, filed in a session's
   * history, is a fabricated event — and `AGENTS.md` is explicit that the transcript is a record of
   * what happened. The line goes to stderr instead, where a dev run can see it and a session file
   * cannot.
   *
   * Only reached as the fallback the poll above decides on, so the "a real request is already up"
   * case is settled there rather than guessed at again here.
   */
  #stagePermission(): void {
    if (!this.#chat.hasChat) {
      console.log('lotsman: LOTSMAN_APP_PERMISSION — no session is open, so there is nothing to ask about');
      return;
    }
    console.log('lotsman: LOTSMAN_APP_PERMISSION — staging a fixture request through the real gate');
    void this.#chat.stagePermissionRequest().then((answer) => {
      console.log(
        `lotsman: LOTSMAN_APP_PERMISSION — the staged question was answered ${JSON.stringify(answer)}`,
      );
    });
  }

  /**
   * Serve `lotsman_screenshot` and `lotsman_restart`, and, when this copy is the result of a restart, put
   * the conversation back: open it and send the one automatic turn (the agent binds with `session/load`).
   */
  #startSelfControl(host: SelfControlHost): void {
    this.#selfControl = host;
    const surface: SelfControlSurface = {
      widget: this,
      // The conversation an agent restarting Lotsman talks through: the one running chat, else the
      // visible one (ADR 0015).
      openSessionId: () => this.#pool.selfControlChat()?.openSessionId ?? null,
      unfinished: () => this.#unfinished(),
      unsent: {
        read: () => this.#pool.selfControlChat()?.unsent ?? '',
        drop: () => this.#pool.selfControlChat()?.dropUnsent(),
      },
      // Never through `#chat`: with no conversation on screen that builds a hidden chat, and a card
      // nobody can see would hold the request forever. Refused instead, as a run request waits.
      confirm: (action, run) => {
        const chat = this.#pool.selfControlChat();
        if (chat?.confirmationReady) return chat.confirm(action, run);
        console.log('lotsman: self-control — no conversation to ask in, not run');
        return Promise.resolve({
          type: 'not-run',
          outcome: { type: 'expired', reason: 'session-ended' },
        } as const);
      },
      quit: () => {
        this.#quitting = true;
        this.close();
      },
      sessions: (request) => this.#desk.handle(request),
    };
    this.#selfControlSource = serveSelfControl(host, surface);
    this.#restartApp = () => {
      try {
        restartLotsman(host, surface);
      } catch (error) {
        console.log(`lotsman: restart — ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    this.#takeInterruption(host);
    this.#options.watchHostLink?.({
      lost: () => this.#hostLost(),
      back: (handed) => this.#hostBack(host, handed),
    });
  }

  /** The `listen` that runs the sessions ended. The chats keep what they showed last, so say that it is over. */
  #hostLost(): void {
    if (this.#closing || this.#cutByHost !== null) return;
    const here = this.#pool.all.flatMap((chat) => workOf(chat) ?? []);
    const worked = here.filter(({ turn, tasks }) => turn || tasks).map(({ id }) => id);
    this.#cutByHost = new Set([...worked, ...this.#hostActivity.keys()]);
    console.log(`lotsman: lotsman listen ended; ${this.#cutByHost.size} session(s) cut off`);
    this.#onActivity();
  }

  /**
   * The next `listen` answers: go on with what the end of the last one cut off, as a new window would. Its chats
   * are viewers of sessions that are gone, so each is replaced, with what the person had written in it.
   */
  #hostBack(host: SelfControlHost, handed: HandedOver): void {
    if (this.#closing) return;
    // The chats still hold what waited in their queues, and nobody else does.
    recordUnfinished(host, this.#unfinished());
    const left = host.takeAgain(handed);
    this.#continue?.close();
    this.#cutByHost = null;
    this.#hostActivity = new Map();
    this.#hostAgents = new Set();
    this.#desk.cutOff(
      [...left.go, ...left.offer, ...left.skipped.map(({ entry }) => entry)].map(({ id }) => id),
    );
    const shown = this.#pool.visible;
    const id = shown?.openSessionId ?? null;
    const unsent = shown && id === null ? shown.unsent : null;
    const content = this._split.showContent;
    // A copy: each one leaves the pool.
    for (const chat of Array.from(this.#pool.all)) this.#retire(chat);
    if (unsent !== null) this.#startNewChat(null, unsent);
    this._split.showContent = content;
    // The desk lives on with its notices, and hands them out itself.
    this.#goOnWith(host, { ...left, notices: {} }, handed.taken);
    const record = id === null ? undefined : this.#records.find((one) => one.id === id);
    if (!record) return;
    void Promise.allSettled(this.#retiring.values()).then(() => {
      // The person may have opened something else meanwhile.
      if (this.#closing || this.#pool.visible) return;
      const now = this._split.showContent;
      this.#open(record);
      this._split.showContent = now;
    });
  }

  /**
   * Go on with what the last copy left (ADR 0045). The session that was on screen is opened; every other
   * one is continued out of sight. The person's unsent words come back into the entry, never sent.
   */
  #takeInterruption(host: SelfControlHost): void {
    const taken = host.takeInterruption();
    if (!taken) return;
    const { left, unsent, recorded } = taken;
    const byId = (id: string | null) =>
      id === null ? undefined : this.#records.find((record) => record.id === id);
    // After a quit the window starts as it always did; the development copy goes back to where it was, so
    // a test restart needs no tap.
    const open = left.ended === 'quit' ? undefined : byId(left.open);
    const first = open ?? byId(host.lastOpen());
    if (first) this.#open(first);
    if (unsent !== null) {
      // The words need a composer on screen; without a conversation that is a new chat.
      if (!this.#pool.visible) this.#startNewChat();
      const own = left.go.find(({ id }) => id === left.open)?.messages ?? '';
      const words = withoutMessages(unsent, own);
      if (this.#pool.visible) this.#pool.visible.restoreDraft(words);
      else console.log('lotsman: resume — no composer to put the unsent text into, dropped');
    }
    this.#goOnWith(host, left, recorded);
  }

  #goOnWith(host: SelfControlHost, left: Interruption, recorded: () => void): void {
    const cut = [...left.go, ...left.offer, ...left.skipped.map(({ entry }) => entry)];
    // It goes with the continuation, so it must not stand in the entry as the person's words too.
    for (const { id, messages } of cut) if (messages) this.#drafts.without(id, messages);
    const known = new Set(cut.map(({ id }) => id));
    this.#awaited.push(...left.awaited.filter((id) => !known.has(id)));
    this.#continue = new ContinueSessions(this.#continuePorts(host));
    // Held back by `holds` from here on, so restoring them wakes nobody before its turn.
    this.#continue.take(left, () => this.#desk.restoreNotices(left.notices));
    recorded();
  }

  #continuePorts(host: SelfControlHost): ContinuePorts {
    return {
      version: APP_VERSION,
      journal: host.journal,
      records: () =>
        this.#records
          .filter((record) => !isAgentChild(record))
          .map((record) => ({
            id: record.id,
            title: labelOf(record),
            moved: isMoved(record),
            supervised: record.supervised === true,
            ...(record.parent !== undefined && record.parentDevice === undefined
              ? { parent: record.parent }
              : {}),
          })),
      room: () => roomForSession().enough,
      begin: async (id, text, auto) => {
        // A chat of it that is still shutting down would be a second agent on one session.
        await [...this.#retiring].find(([chat]) => chat.openSessionId === id)?.[1];
        if (this.#closing) return;
        const listed = this.#records.find((record) => record.id === id);
        if (!listed) throw new Error(`no session ${id}`);
        // Read again: it may have moved to another device while it waited here.
        const record = this.#fresh(listed);
        if (isMoved(record))
          throw new Error(
            fmt(_('This session continues on {device}.'), { device: record.movedTo?.name ?? '?' }),
          );
        const chat = this.#liveChat(id) ?? this.#openStored(record);
        await beginIn(chat, text, auto);
      },
      running: (id) => this.#pool.find(id)?.turnRunning === true,
      setMode: (id, mode) =>
        void this.#pool
          .find(id)
          ?.setSessionMode(mode)
          .catch(() => {}),
      open: (id) => this.#liveChat(id) !== undefined,
      cancel: (id) => this.#pool.find(id)?.stop(),
      note: (id, text) => this.#noteIn(id, text),
      takeNotices: (id) => this.#desk.takeNotices(id),
      missingFolder: (id) => this.#missingFolder(id),
      notContinued: (id, facts) => this.#desk.notContinued(id, facts),
      autoAfterRestart: () => this.#options.autoAfterRestart?.on() ?? false,
      onChange: () => this.#onActivity(),
      log: (line) => console.log(`lotsman: interrupted sessions: ${line}`),
    };
  }

  #unfinished(): Unfinished {
    return {
      sessions: this.#pool.all.flatMap((chat) => workOf(chat) ?? []),
      desk: this.#deskState(),
      open: this.#pool.visible?.openSessionId ?? null,
    };
  }

  /** What the desk owes, with those of the waiting sessions that ran in Auto. */
  #deskState(): DeskState {
    const state = this.#desk.state;
    if (state.awaited.length === 0) return state;
    const awaited = new Set(state.awaited);
    const holders = this.#records.flatMap(({ id, parent }) => (parent && awaited.has(id) ? [parent] : []));
    // Never the default of new chats: this may decide that it goes on in Auto (ADR 0045).
    const modeOf = (id: string) =>
      this.#pool.find(id)?.permissionMode ??
      (this.#continue?.restsInAuto(id) ? 'auto' : this.#lastMode.get(id));
    const autoHolders = [...new Set(holders)].filter((id) => modeOf(id) === 'auto');
    return { ...state, autoHolders };
  }

  /** A host line in a session's transcript, through its chat or, without one, straight into its record. */
  #noteIn(id: string, text: string): void {
    const icon = 'view-refresh-symbolic';
    const chat = this.#pool.find(id);
    if (chat) {
      void chat.appendHostItem({ type: 'continuation', text, icon }).catch(() => {});
      return;
    }
    this.#options.appendTurns?.(id, [
      {
        kind: 'host',
        text,
        at: new Date().toISOString(),
        sessionId: id,
        host: { type: 'continuation', icon },
      },
    ]);
  }

  #confirmStopAll(): void {
    const going = this.#continue?.view.progress;
    if (going) showResetDialog(this, stopAllConfirmation(going.total), () => this.#continue?.stopAll());
  }

  /** The strip about interrupted sessions, one per pane: on a collapsed window only one pane shows. */
  #continueStrip(content: boolean): Gtk.Widget {
    const strip = new ContinueStrip(
      {
        onContinue: () => this.#continue?.acceptOffer(),
        onDecline: () => this.#continue?.declineOffer(),
        onStop: () => this.#confirmStopAll(),
        onDismiss: () => this.#continue?.dismiss(),
        onAuto: (answer) => {
          // Only here and in Preferences: a person's tap, never an action or a tool (ADR 0045).
          if (answer === 'always') this.#options.autoAfterRestart?.switchOn();
          this.#continue?.answerAuto(answer !== 'no');
        },
        onGoOnStanding: () => this.#continue?.goOnStanding(),
        onDismissStanding: () => this.#continue?.dismissStanding(),
        onOpenStanding: (id) => this.#openListed(id),
        onRestartApp: () => this.#restartApp?.(),
        onOpenLost: (id) => {
          this.#openListed(id);
          this.#continue?.dismissLost(id);
        },
        onDismissLost: (id) => this.#continue?.dismissLost(id),
        onFolderLost: (id) => {
          this.#openListed(id);
          this.#pool.find(id)?.goOnWithFolder();
        },
      },
      content,
    );
    this.#continueStrips.push(strip);
    // Side by side with the list it would say everything twice.
    const bin = new Adw.Bin({ child: strip.widget, visible: !content });
    if (content) this._split.bind_property('collapsed', bin, 'visible', GObject.BindingFlags.SYNC_CREATE);
    return bin;
  }

  /**
   * Ask about, and run, what an agent filed with `lotsman_run`.
   *
   * Takes nothing until a conversation is open: the card is a transcript line, and a request taken with
   * nowhere to show it would be lost rather than asked about. Each one goes through the chat's
   * `confirm`, so it is the same card, book and rule as every other outward action, and the task runs
   * only after a yes; the outcome is written into the transcript beside the card.
   */
  #serveRunRequests<R>(host: RequestHost<R>): void {
    const source = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, RUN_REQUEST_POLL_SECONDS, () => {
      // Asked in the conversation on screen, and answered in that same one even if the person moves on.
      const chat = this.#pool.visible;
      if (!chat?.confirmationReady) return GLib.SOURCE_CONTINUE;
      for (const request of host.take()) {
        const note = (text: string) =>
          void chat.appendHostItem({ type: 'run-result', text, icon: 'system-run-symbolic' }).catch(() => {});
        let action: ConfirmationAction;
        try {
          action = host.action(request);
        } catch (error) {
          note(error instanceof Error ? error.message : String(error));
          continue;
        }
        const done = chat.confirm(action, () => host.run(request));
        // On every device too (#358): the card was only ever on this screen, so a person at the phone never
        // saw an agent's mcp_add or run proposal. A device's answer settles this one card, nothing more.
        const id = chat.pendingConfirmationId();
        const published = id
          ? (this.#options.windowQuestions?.publishConfirmation(action, chat.openSessionId ?? '') ?? null)
          : null;
        const stop = published?.watch((answer) =>
          chat.settleConfirmation(id!, answer === 'yes' ? 'approved' : 'declined'),
        );
        void done
          .then((ended) => {
            stop?.();
            const answer =
              ended.type === 'ran' ? 'yes' : ended.outcome.type === 'declined' ? 'no' : 'cancelled';
            published?.settle(answer);
            note(ended.type === 'ran' ? ended.value : notRunText(ended.outcome));
          })
          .catch((error: unknown) => {
            stop?.();
            published?.settle('cancelled');
            note(error instanceof Error ? error.message : String(error));
          });
      }
      return GLib.SOURCE_CONTINUE;
    });
    this.#runRequestSources.add(source);
  }

  /**
   * Put a fixture confirmation through the real `AgentSession.confirm`, for `LOTSMAN_APP_CONFIRM`.
   *
   * Waits for a filed session (the card is a transcript line), then proposes; `approved`, `declined` and
   * `expired` are then settled after `CONFIRM_SETTLE_DELAY_MS` through the book's own `answer` / `expire`,
   * so the card is seen rebuilding in place. `pending` is left open for the age refresh.
   */
  #stageConfirmation(how: string): void {
    if (how !== 'pending' && how !== 'approved' && how !== 'declined' && how !== 'expired') {
      console.log(
        `lotsman: LOTSMAN_APP_CONFIRM=${how} — expected pending, approved, declined or expired, not acted on`,
      );
      return;
    }
    let waitedMs = 0;
    const poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIRM_STAGE_POLL_MS, () => {
      waitedMs += CONFIRM_STAGE_POLL_MS;
      if (!this.#chat.confirmationReady) {
        if (waitedMs < CONFIRM_STAGE_DEADLINE_MS) return GLib.SOURCE_CONTINUE;
        console.log('lotsman: LOTSMAN_APP_CONFIRM — no session was filed in time, nothing to ask about');
      } else {
        const { id, done } = this.#chat.stageConfirmation(stagedAction());
        console.log(`lotsman: LOTSMAN_APP_CONFIRM — staged ${id}, ending as ${how}`);
        void done.then((run) => {
          console.log(`lotsman: LOTSMAN_APP_CONFIRM — ${id} ${run.type === 'ran' ? 'ran' : 'did not run'}`);
        });
        if (how !== 'pending') {
          const settle = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIRM_SETTLE_DELAY_MS, () => {
            this.#confirmSources.delete(settle);
            this.#chat.settleConfirmation(id, how);
            return GLib.SOURCE_REMOVE;
          });
          this.#confirmSources.add(settle);
        }
      }
      this.#confirmSources.delete(poll);
      return GLib.SOURCE_REMOVE;
    });
    this.#confirmSources.add(poll);
  }
}

/** A chat's state as the session desk reads it. A failed attachment wins over the turn state. */
function liveOf(chat: LotsmanChat): LiveSession {
  const attachment = chat.snapshot.attachment;
  if (attachment.status === 'failed') return { status: 'failed', failure: attachment.kind };
  if (chat.awaitingPerson) return { status: 'waiting' };
  if (chat.turnRunning) return { status: 'running' };
  return { status: 'idle' };
}

/** A chat's unfinished work for the record a restart reads (ADR 0045); `null` before it has a session. */
function workOf(chat: LotsmanChat): LiveWork | null {
  const id = chat.openSessionId;
  // A subagent goes on with its parent's turn, never by itself.
  if (id === null || chat.isSubagent) return null;
  return {
    id,
    turn: chat.turnRunning,
    tasks: chat.tasksRunning,
    // Only what other sessions wrote; a message that also holds the person's words stays theirs.
    messages: chat.queuedTexts
      .filter((text) => parseOrigin(text) !== null && !text.includes(PERSON_LINE))
      .join('\n\n'),
    auto: chat.permissionMode === 'auto',
    gone: agentDied(chat.snapshot.attachment),
    asked: chat.waitingQuestion,
  };
}

/** What `ChatPool` reads of a chat, fresh on every question. */
/** A start that came to nothing: the agent failed before the chat had a session. */
function startFailed(chat: LotsmanChat): boolean {
  return chat.openSessionId === null && chat.snapshot.attachment.status === 'failed';
}

/**
 * Why the start failed, for the agent that asked for the session: the failure's kind only. The agent's
 * own message is another session's text, and stays out of a notice.
 */
function startFailure(chat: LotsmanChat): string {
  const attachment = chat.snapshot.attachment;
  return attachment.status === 'failed' ? attachment.kind : 'start';
}

/** A proposed start as the desk filed it, while it waits on the page. */
interface PageStart {
  readonly spec: NewSessionSpec;
  readonly prompt: string;
  readonly asksFor: readonly string[];
  /** The session that asked for it. */
  readonly parent: string | null;
}

/** Sessions under the talk view: on a phone the two that matter most, and more from this height on. */
const PAGE_ROWS = 2;
const PAGE_ROWS_TALL = 5;
const TALL_PX = 900;

/** The name `model` has with its agent; `undefined` when the agent does not offer it, or nobody has asked yet. */
function offeredName(options: SessionConfigOption[] | null, model: string): string | undefined {
  const control = controlFor(projectConfigOptions(options), 'model');
  const id = resolveOffered(control, model);
  return control?.kind === 'select' ? control.values.find(({ value }) => value === id)?.name : undefined;
}

function factsOf(
  chat: LotsmanChat,
  {
    startWaits,
    ...window
  }: { readonly reserved: boolean; readonly startPending: boolean; readonly startWaits: boolean },
): ChatFacts {
  // The page of a subagent holds nothing: its parent's chat has the work, the question and the failure, and
  // the host says what its row shows. So it goes as soon as it is hidden.
  const holds = !chat.isSubagent;
  return {
    ...window,
    sessionId: chat.openSessionId,
    running:
      holds &&
      (chat.turnRunning || chat.snapshot.changingAccount === true || chat.snapshot.changingFolder === true),
    waiting: startWaits || (holds && chat.awaitingPerson),
    queued: chat.queued,
    draft: chat.unsent.trim() !== '',
    started: chat.hasChat,
    unseenFailure: holds && chat.failureUnseen,
    failed: holds && chat.lastTurnFailed,
    tasks: holds && chat.tasksRunning,
  };
}

/**
 * The action a staged card asks about, built by the same `runAction` a real `/run` uses, from a
 * fixture task. The words on the card therefore come from the app's own catalogue, translated or not,
 * exactly as they would for a person; a hand-written copy here would stay English in every locale.
 */
function stagedAction(): ConfirmationAction {
  const fixture: SkillTask = {
    id: 'tests',
    description: '',
    allowedTools: null,
    profile: null,
    rights: 'confirm',
    params: [],
    precheck: null,
    personNeeded: PERSON_NEEDED_OFF,
    cwd: '/tmp/lotsman-demo',
    body: '',
  };
  return runAction((id) => (id === fixture.id ? fixture : null), fixture.id, {});
}

GObject.registerClass(
  {
    GTypeName: MainWindow.GTypeName,
    Template,
    // **The children the constructor fills and the methods that act on the shell.** The two `*Host`
    // bins are where the TypeScript-built widgets go — the session list and `LotsmanChat` — and the
    // rest is the shell itself, named here so a method can reach it without searching the markup for
    // the right nesting.
    //
    // **Written out rather than imported from `window.blp`'s sidecar, because the sidecar cannot
    // carry these.** `closedPage` is declared *outside* the template (see
    // `window.blp`, and `chat.blp` for who parents them), and the blueprint emitter builds its
    // `InternalChildren` tuple from `template.children` alone — `@gjsify/blueprint`'s
    // `deriveExports` in `src/typed-exports.mjs`. A generated list would leave it out. The
    // `declare readonly _x` fields above are the matching half: with a literal list there is no
    // generated `Children` type to spread.
    InternalChildren: [
      'toasts',
      'split',
      'sidebarPage',
      'sidebarTitle',
      'sidebarNav',
      'listPage',
      'archivePage',
      'archiveHost',
      'searchBar',
      'searchButton',
      'searchEntry',
      'archivedBanner',
      'archivedFolderHost',
      'sidebarHost',
      'contentPage',
      'contentHeader',
      'contentTitle',
      'parentButton',
      'chatHost',
      'noticeBanner',
      'closedPage',
    ],
  },
  MainWindow,
);
