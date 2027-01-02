/**
 * The controller: the one agent subprocess a window owns, and the turns that run on it.
 *
 * **Spawned on the first prompt, not on selecting a session** (plan §6). Selecting a session shows its
 * stored transcript and starts nothing — that is what makes `#open` work with no agent on the machine,
 * and it is why the window can hold thirty sessions without thirty processes. The cost is that
 * everything about *having* an agent — the handshake, the auth notice, a bad command — happens while
 * a person is waiting for their first answer, which is why every one of those paths ends in a sentence
 * rather than an exception.
 *
 * **Streamed, not batched.** Every `session/update` goes through `toTranscript` and out to the surface
 * in arrival order, immediately. There is no queue, no debounce and no frame timer here: the first
 * token of an answer is the moment the person is waiting for, and a batcher would be a batcher that
 * occasionally holds it. Persistence is per batch for the same reason — a crash mid-turn must not lose
 * the work the agent already did.
 *
 * **The gate asks a person, and it fails closed.** Every `session/request_permission` is put to the
 * surface through `onPermission`, which shows the modal dialog of plan §7 step 6 and resolves with the
 * id of the button that was pressed — one of the agent's own options, never an id lotsman invented. The
 * decision logic is `core/permission.ts`; this file owns the *timing*: when the turn goes into
 * `waiting-for-you`, when it comes back, and the four paths where nobody chose and the answer has to
 * be `cancelled` — dismissal, Stop, a closing window, an agent that died. There is no surface (the
 * CLI, a test) and no `onPermission` at all, which leaves the old guardrail-2 behaviour: every request
 * answered `cancelled`, which is the one answer any gate may give.
 *
 * **`stop` is `session/cancel`, never a kill.** The notification goes out, the turn is awaited to its
 * own answer, and only then does the window leave `thinking`. Killing the subprocess instead would lose
 * whatever the agent had not yet flushed — the exact thing `session/cancel` exists to avoid, and the
 * same rule the CLI's Ctrl-C obeys (`AGENTS.md`).
 */

import { homedir } from 'node:os';

import { originLine, parseOrigin } from './origin-line.ts';
import {
  ERROR_CODES,
  narrowNoticeNotification,
  RpcError,
  type AcpClient,
  type McpServer,
  type RequestPermissionRequest,
  type SteerOutcome,
} from '@lotsman/acp';
import {
  narrowAsyncTaskNotification,
  narrowSubagentNotification,
  subagentIdentity,
  type AsyncTaskUpdate,
  type SubagentSpawned,
  type SubagentUpdate,
} from '@lotsman/acp/air';
import {
  callIdOfChild,
  childOfCall,
  narrowChildUpdate,
  otherSessionOfCall,
  withoutChildName,
} from '@lotsman/acp/child-sessions';
import { narrowCursorUpdate } from '@lotsman/acp/cursors';
import type { ClientGate } from '@lotsman/acp/gate';
import type {
  PermissionOption,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionId,
  SessionNotification,
  SessionUpdate,
  StopReason,
} from '@lotsman/acp/types';
import {
  asAgentChild,
  cleanMcp,
  cleanWanted,
  agentRefOf,
  type AgentRef,
  type AgentSource,
  type FolderNews,
  type FragmentAnswer,
  type HostRecord,
  type SessionRecord,
  type TaskNote,
  type TranscriptEntry,
  type TurnFailure,
  withFolder,
} from '@lotsman/session';

import {
  acceptsImages,
  IMAGE_ECHO,
  IMAGES_REFUSED_PREFIX,
  ImagesNotAcceptedError,
  previewsOf,
  promptBlocks,
  type PromptImage,
} from './prompt-images.ts';

import { agentKey } from './agents/accounts.ts';
import { sameCommand, type RecordedResolution } from './agents/resolve.ts';
import { sessionOpened } from './agents/session-tmp.ts';
import type { AgentCommand, AgentOutOfMemoryError } from './agents/stdio.ts';
import {
  adoptTasks,
  ofChild,
  NO_TASKS,
  agentTasksView,
  childStep,
  endTurn,
  foldAsyncTask,
  foldChildStep,
  foldSubagent,
  foldToolCall,
  hasRunningTask,
  isTaskOver,
  markStopping,
  mergeCallFacts,
  onlyCommand,
  setsReminder,
  type CallFacts,
  stopRunning,
  subagentState,
  type AgentTask,
  type AgentTasksView,
} from './agent-tasks.ts';
import { subagentReadOnly, type TurnState } from './composer-state.ts';
import { childUpdate, TwinUpdates, type UpdateChannel } from './twin-updates.ts';
import {
  applyConfigUpdate,
  configRequest,
  configRowInput,
  isConfigChange,
  isSwitchChange,
  configSwitchRequest,
  REFUSED,
  type ConfigRowView,
} from './config-row.ts';
import { OUTSIDE_ALLOW_ALWAYS, outsideCandidate, outsideReadRequest, readTextSlice } from './outside-read.ts';
import { autoAllowOption, DEFAULT_PERMISSION_MODE, type PermissionMode } from './permission-mode.ts';
import { withChoices, type ConfigCache } from './config-cache.ts';
import { _, fmt } from './i18n.ts';
import {
  controlFor,
  resolveOffered,
  resolveWanted,
  specChoices,
  wantedFromChoices,
  type UnofferedWish,
  type WantedOptions,
} from './new-session.ts';
import {
  reportedIn,
  unofferedSentence,
  waitingRow,
  WANTED_FIELDS,
  wantedFieldOf,
  type WantedField,
} from './wanted-options.ts';
import { CommandMemory, NO_COMMANDS, slashCommandsOf, type SlashCommand } from './slash-commands.ts';
import {
  currentLabel,
  findControl,
  isAgentDefault,
  labelOf,
  MODEL_CATEGORY,
  projectConfigOptions,
  configValue,
  type ConfigControl,
} from './config.ts';
import {
  RewindInProgressError,
  RewindRefusedError,
  rewindPoints,
  type RewindPoint,
  type RewindResult,
  type TranscriptHistory,
} from './rewind.ts';
import type { RewindTargets } from './reset-menu.ts';
import {
  NO_MCP_TOGGLES,
  activeMcpServers,
  mcpServerNames,
  mcpTogglesView,
  resumePending,
  toggleMcpServer,
  type McpOn,
  type McpTogglesView,
  type OwnMcpToggle,
} from './mcp-toggles.ts';
import { conversationRecord, unsavedMessage } from './conversation.ts';
import { needsNode } from './agents/host-agents.ts';
import { questionLine } from './questions/question-line.ts';
import { accountEntry, endedTasksNote, onAccountRef, type AccountMove } from './change-account.ts';
import type { LostFolderView } from './disk/lost-folder.ts';
import { NotRestoredError } from './disk/saved-folder.ts';
import {
  folderLine,
  folderNote,
  folderFixedText,
  loadsElsewhere,
  newsOfChange,
  type MissingFolder,
  type SavedFolderView,
} from './restore-folder.ts';
import { setupLine, setupNote, type FolderLine, type SetupEnd } from './disk/folder-ready.ts';
import type { OwnFolderWish } from './disk/own-folder.ts';
import {
  failureKind,
  type FailureKind,
  isProviderError,
  MissingFolderError,
  outOfMemoryOf,
  OwnFolderError,
  rateLimitOf,
  rateLimitSentence,
} from './failure.ts';
import { checkedAnswer, FragmentAnsweredError } from './fragment/answer.ts';
import { FragmentCalls, hasShowTool, type ShowTool } from './fragment/calls.ts';
import {
  agentReason,
  foldLastMessage,
  isSilentTurn,
  saysSomething,
  turnFailureEntry,
  type LastMessage,
} from './turn-failure.ts';
import { allowsVoiceTags, VoiceTagFilter, withoutVoiceTags } from './voice-tags.ts';
import { freeModelNotice, isLimitNoticeKind, limitNotice, type LimitNotice } from './limit-notice.ts';
import {
  HOST_CONFIRM_NO_ONCE_NOTE,
  SessionGrants,
  hostConfirmDecision,
  hostToolProblems,
  sessionAnswer,
  narrowestReject,
  toolGate,
  toolRefOf,
  type HostToolPolicy,
} from './host-tools.ts';
import {
  allowedStart,
  freeModelInUse,
  freeModelsAllowed,
  modelBlock,
  modelInUse,
  modelPolicyUnder,
  ModelDeniedError,
  type ModelBlock,
  type ModelPolicy,
} from './model-policy.ts';
import {
  answerFor,
  lacksChange,
  permissionView,
  PermissionDesk,
  type NotAnsweredReason,
  type PermissionDecision,
  type PermissionQuestion,
  type PermissionView,
} from './permission.ts';
import {
  ConfirmationBook,
  confirmThen,
  CONFIRMATION_HOST_TYPE,
  WINDOW_SCOPE,
  type ConfirmationAction,
  type ConfirmedRun,
} from './confirmation.ts';
import { endedNotes, subagentEnd, taskNoteRecord, wokeNote, type WokeContext } from './task-note.ts';
import { deliveryEntry, sendable, type DeliveryState, type Undelivered } from './delivery.ts';
import {
  MOVE_TO_BACKGROUND_MS,
  SENT_AGAIN_LINE,
  STEER_MAYBE_UNREAD_LINE,
  STEER_UNREAD_LINE,
  SteerWaits,
  type SteerWait,
} from './steering.ts';
import { openAgent, runTurn, withAuthHint, type AgentHandle, type OpenAgentOptions } from './run.ts';
import {
  cameBackEntry,
  fitsInputCap,
  isJsonValue,
  modelSwapEntry,
  noticeEntry,
  toTranscript,
} from './transcript.ts';
import {
  foldUsage,
  LimitMemory,
  NO_SESSION_USAGE,
  usageView,
  type SessionUsage,
  type UsageView,
} from './usage-state.ts';
import { COMPACTION_RUNNING, type Compaction, foldCompaction, isCompactCommand } from './compaction.ts';
import { contextLimitOf, withContextLimit } from './context-limit.ts';
import { withClaudeBackground } from './agents/claude-background.ts';
import type { AgentMcpEntry } from './agents/own-mcp-files.ts';
import {
  holdsOwnMcp,
  markedAgent,
  mcpFixedAtStart,
  mcpHoldOf,
  namesFor,
  ownMcpMark,
  type KnownMcp,
  type McpHold,
} from './agents/own-mcp.ts';
import { agentLabel } from './agents/new-chat.ts';
import { OPENCODE_COMMAND } from './agents/opencode.ts';
import { takesMcpFromEnv, withMcpEnv } from './agents/pi.ts';
import { AGENT_MODE_CATEGORY } from './composer-menu.ts';
import { sessionMeta, type SessionMeta } from './session-meta.ts';
import { serversAtStart } from './limits/agent-limits.ts';
import { LimitsError, missingToolsText, notHostOnlyText, type HostLimits } from './limits/host-limits.ts';
import { relayRequest, relayToolRef, RELAY_ONCE, runsUnasked } from './limits/relay-question.ts';
import type { RelayCall } from './limits/relay.ts';
import { canSupervise, modeToSet, onceOnly } from './supervised.ts';
import {
  agentExitedEntry,
  agentStatus,
  isEchoOf,
  isOnScreen,
  leavesRunningTurn,
  permissionDecisionEntry,
  transition,
  type AgentAttachment,
  type AgentStatus,
  type CancelledBy,
  type TurnEvent,
} from './turn.ts';

/** What the surface is told, and when. Every one of these is a decision already made in `core/`. */
export interface AgentSessionEvents {
  /** The render inputs changed: turn state, the agent's life, and where a prompt would go. */
  onSnapshot(snapshot: AgentSnapshot): void;
  /** Transcript lines that just arrived — in order, immediately, already persisted. */
  onEntries(entries: TranscriptEntry[]): void;
  /**
   * Something the person should know that is not a transcript line: the agent's auth advertisement,
   * its stderr, a cancellation that could not be sent.
   *
   * **It goes to the log, and the log is where a person looks last.** The window collects these and
   * counts them rather than showing them — there is no notice area in this layout yet, and a notice
   * area that is a text box nobody can act on is the control-this-window-forbinds. Everything a person
   * *can* act on is therefore also a `reason` on screen or a transcript line: an agent that exited
   * says so in both places, and a permission decision says what was asked and what was chosen.
   */
  onNotice?(message: string): void;
  /**
   * A message with images was refused before anything was sent, because the agent takes none.
   *
   * **The text goes back to the person.** The surface clears the draft when it hands a message over,
   * and before the first handshake nobody knows whether the agent takes images, so the refusal can
   * arrive after the entry is already empty; without this a long question typed next to a screenshot
   * was simply gone (review, 2026-12-12). The pictures are not handed back: they are what the agent
   * refused, and a message that still carried them would be refused again.
   */
  onImagesRefused?(text: string, images: readonly PromptImage[]): void;
  /**
   * A new conversation could not be started, so its first message has no session and no record.
   *
   * **The message goes back to the person whole**, as a chat nobody has written in yet: the surface puts it
   * into the entry and takes the bubble away. Kept on the pane alone it was gone with the window.
   */
  onNotStarted?(text: string, images: readonly PromptImage[]): void;
  /**
   * The spawn-time closer, handed over the moment the process exists and **before** the handshake.
   *
   * The gap this closes is a real orphan, not a theoretical one: a cold `opencode acp` takes seconds
   * to answer `initialize`, and closing the window in that window used to leave the agent running with
   * nothing owning it. The window holds it so it can end the process even though no turn has started
   * yet — see `shutdown` for the ordering, which is cancel, await, and only then terminate.
   */
  onCloser?(close: () => void): void;
  /**
   * Ask the person. **The surface shows the dialog and resolves with the response id of the button
   * that was pressed** — an id the agent itself offered, or something else, and only
   * `core/permission.ts` decides what "something else" means.
   *
   * **It resolves; it does not reject.** A dialog that is torn down by the window closing is not an
   * error, it is "nobody chose", which is `cancelled`. An implementation that rejects instead would
   * turn a closed window into a failed turn, which is a different and wrong sentence.
   *
   * Optional, and the absence is meaningful: a surface without it (the CLI, a unit test) gets every
   * request answered `cancelled`, which is guardrail 2. Adding this hook cannot make the gate *more*
   * permissive by accident — a surface that forgets to resolve hangs, and every hang path in here
   * ends in `cancel`.
   */
  onPermission?(question: PermissionQuestion): Promise<string | null | undefined>;
  /**
   * The host's gate about a question that would be answered without the person. Only `true` lets it go on.
   * Absent: there is no gate.
   */
  readonly onHostGate?: (question: PermissionQuestion) => Promise<boolean> | boolean;
  /**
   * Ask the **host** about a tool the host confirms itself (`hostTools.hostConfirmed`).
   *
   * **It answers yes or no, and a yes is worth one call.** The host shows its own dialog — the PIN,
   * the signature, whatever lotsman's dialog could not have asked for — and resolves `true` only if the
   * person got through it. lotsman then answers the agent's own `allow_once` and nothing wider, so the
   * next call asks again; see `hostConfirmDecision`.
   *
   * **Absent is a decline, and so is a throw**, which is the one direction this may fail in: a host
   * that marked a tool as its own and then has no way to confirm it has not confirmed it. lotsman's own
   * dialog is never shown for such a tool, and `onPermission` is never reached by one.
   */
  onHostConfirm?(question: PermissionQuestion): boolean | Promise<boolean>;
  /**
   * A card this surface shows was answered by another surface watching the same session (a session
   * host's viewer, plan session-host 3.2): take it down with that answer. Never sent by the controller.
   */
  onPermissionSettled?(questionId: string, optionId: string | null): void;
  /**
   * The agent's configuration row changed: new options, a set in flight, or a refusal.
   *
   * **A separate callback from `onSnapshot`, and the reason is the frequency.** The snapshot is the
   * turn state — it changes on every state move and nothing else, and the composer reads all of it.
   * The config row changes on a different clock (an agent answer, a set, an update notification that
   * arrives whenever the agent feels like it), and folding it in would mean a session answer re-rendered
   * the composer and a permission question re-read the model dropdown.
   *
   * **The row's rules are in `core/config-row.ts`; this callback carries a decided view.** A surface
   * that reassembled it from raw options would be a second opinion about what may be drawn.
   */
  onConfig?(view: ConfigRowView): void;
  /** This chat's permission mode changed; `chosen` is true when the person did it, not a chat switch. */
  onPermissionMode?(mode: PermissionMode, chosen: boolean): void;
  /**
   * The MCP server toggles changed: a switch, a new session, an agent that came or went. Carries a
   * decided view (`core/mcp-toggles.ts`), on its own clock like `onConfig`.
   */
  onMcpToggles?(view: McpTogglesView): void;
  /**
   * The agent's running work for the chat on screen changed: background jobs and subagents
   * (`agent-tasks.ts`, ADR 0016). Its own clock again — a background job reports after the turn has
   * ended, which is the case this exists for, so it cannot ride on the turn's snapshot.
   */
  onTasks?(view: AgentTasksView): void;
  /**
   * The usage indicator of the chat on screen changed: context left, rate limits, cost
   * (`usage-state.ts`, ADR 0017). Its own clock: Claude reports a limit between turns, and context
   * on every streamed message.
   */
  onUsage?(view: UsageView): void;
  /**
   * The slash commands for the chat on screen changed (`slash-commands.ts`, ADR 0018). Its own clock:
   * the agent announces them after `session/new` or a load has answered, outside any turn.
   */
  onCommands?(commands: readonly SlashCommand[]): void;
  /**
   * A new conversation got its session and its record (already persisted through `create`). The surface
   * lists it; the user's line it already drew stays where it is.
   *
   * **`current` is whether the person is still looking at the conversation that sent the prompt.** A
   * New chat pressed during the handshake moves the window on, and then the record is listed but not
   * opened — pulling the person back into a chat they left would be the surprise.
   */
  onConversation?(record: SessionRecord, current: boolean): void;
  /**
   * The session went back to a message (ADR 0044): that message and everything after it are gone from the
   * agent's conversation and from the stored transcript. The surface drops the same lines.
   */
  onRewound?(sessionId: SessionId, result: RewindResult): void;
  /** The session runs in the folder `cwd` from here on (`restoreFolder`); already persisted. */
  onFolder?(sessionId: SessionId, cwd: string): void;
  /** The session goes on with another account of its agent (`changeAccount`); already persisted. */
  onAccount?(sessionId: SessionId, account: string | null): void;
}

export interface AgentSnapshot {
  readonly state: TurnState;
  readonly attachment: AgentAttachment;
  /** The session a prompt would go to. `null` while no session is open. */
  readonly sessionId: SessionId | null;
  /** A new conversation is waiting for its first prompt, which is what creates its session. */
  readonly startsConversation: boolean;
  /**
   * The host's model rule standing in the way of a prompt, or `null`. Always `null` for a caller
   * that passed no `modelPolicy`, so a surface may hand it straight to `composerView`.
   *
   * **In the snapshot rather than on the config row**, even though it is computed from the same
   * options: it blocks the *composer*, and the composer renders from the snapshot. A surface that had
   * to read the row to know whether Send works would need both callbacks to have fired in the right
   * order.
   */
  readonly modelBlock: ModelBlock | null;
  /**
   * The model in use when it is a free one, or `null`. What a surface warns about
   * (`freeModelWarningDue`); read from the same raw options as `modelBlock`.
   */
  readonly freeModel: string | null;
  /** The held session's history being compacted, or a compaction that failed in the last turn. */
  readonly compaction: Compaction | null;
  /**
   * The rate limit or model refusal of this session, as a banner (`limit-notice.ts`), or `null`.
   * Optional because a host process from before the field sends a snapshot without it.
   */
  readonly limitNotice?: LimitNotice | null;
  /**
   * The running agent process: which launcher it is and when it started (ISO), or `null` with none
   * running. A surface compares it with when that agent's adapter last changed (`staleAdapterNotice`).
   * Optional for an older host's snapshot.
   */
  readonly agentProcess?: AgentProcess | null;
  /**
   * The conversation is being reset to an earlier message (ADR 0044). `prompt` refuses while it is, so a
   * surface holds what the person sends. Absent when not.
   */
  readonly rewinding?: true;
  /** The session is on its way to another account (ADR 0056). `prompt` waits for it. Absent when not. */
  readonly changingAccount?: true;
  /** The person can take a session here to another folder (ADR 0068). Absent when not, and from an older host. */
  readonly changesFolder?: true;
  /** It is on its way there. `prompt` waits for it. Absent when not. */
  readonly changingFolder?: true;
  /** A new chat can get a worktree of its own here (ADR 0060). Absent when not, and from an older host. */
  readonly makesOwnFolder?: true;
  /** That worktree is being made; the first message waits for it. Absent when not. */
  readonly makingFolder?: true;
  /** This host runs the person's setup command in it. Absent from an older one. */
  readonly setsUpFolder?: true;
  /** That command runs and the first message waits for it, until `startNow`. Absent when not. */
  readonly settingUp?: { readonly command: string };
  /** The same for a paired device, which is not told the command and cannot skip it. */
  readonly waitsForSetup?: true;
  /**
   * A message can go into the turn that runs now (ADR 0037). Optional for an older host's snapshot,
   * where "Send now" stays a cancel.
   */
  readonly canSteer?: boolean;
  /** A message added to the running turn that the agent has not read yet (`steering.ts`), or `null`. */
  readonly steerWait?: SteerWait | null;
  /**
   * The open session's folder is not there (ADR 0045), as far as anybody looked: when it was opened and with
   * each message. `restoreFolder` is the way on. Optional for an older host's snapshot.
   */
  readonly missingFolder?: MissingFolder | null;
  /**
   * Set on the page of a subagent the agent runs by itself (ADR 0051): whether it can be stopped now, and
   * whether a message can reach it. `state` says whether it works.
   */
  readonly subagent?: { readonly canStop: boolean; readonly canWrite: boolean };
}

/** Ends one subagent; `false` when the agent did not take it. Its end comes as a state update. */
export type SubagentStop = () => Promise<boolean>;

/** Where a subagent's session is shown (`host/child-chat.ts`). What it is told is on record already. */
export interface SubagentPage {
  /** It works. `null`: its agent offers no way to stop it, or refused one. */
  started(stop: SubagentStop | null): void;
  entries(entries: TranscriptEntry[]): void;
  ended(): void;
  /** Its agent does not take a message for it after all. */
  readOnly(): void;
}

/** A subagent's session as its parent's controller opens and writes it (ADR 0051). */
export interface SubagentSession extends BoundSession {
  readonly agentChild: true;
  /** The chat it belongs to, also for one that a subagent started. */
  readonly parent: SessionId;
  readonly name: string;
  /** Its agent said that a message can reach it. Checked again against the running agent on every use. */
  readonly canWrite: boolean;
}

const answerKey = (sessionId: SessionId, { fragment }: FragmentAnswer): string =>
  `${sessionId}\u0000${fragment}`;

/** What goes with a message to a subagent (`AgentSession.promptSubagent`). */
export interface SubagentPrompt {
  /** It goes into work that runs. */
  readonly steered?: boolean;
  /** The request went out. */
  readonly onSent?: () => void;
  /** Read once, right before it goes out: whether the person took it back. */
  readonly cancelled?: () => boolean;
  /** It answers this fragment of the subagent's. As for `AgentSession.prompt`. */
  readonly answers?: FragmentAnswer | null;
}

/** A subagent whose session this controller writes. Kept after its end: the same one can run again. */
interface Subagent {
  readonly bound: SubagentSession;
  /** Asked for again on each run: one that ended with nobody reading it is gone. */
  page: SubagentPage;
  readonly parent: SessionId;
  readonly name: string;
  /** The delegation, until it is on record. An agent may tell it only with the call, a moment later. */
  prompt: string | null;
  told: boolean;
  /** The id the agent knows its present run by (`subagentIdentity`). */
  running: SessionId | null;
  since: string;
  canWrite: boolean;
  /** Set with the first message to it: from then on its updates can come twice. */
  twins: TwinUpdates | null;
  /** A message of the person whose answer is awaited, and how the agent said meanwhile that the work ended. */
  mine: { readonly body: string; ended: 'completed' | 'failed' | 'stopped' | null } | null;
}

/** The models an agent left on its own, oldest first, and the one it is on. */
interface ModelFallback {
  readonly from: readonly string[];
  readonly to: string;
}

/** See `AgentSnapshot.agentProcess`. */
export interface AgentProcess {
  readonly agentId: string;
  readonly since: string;
}

/** The session a window is bound to. */
export interface BoundSession {
  readonly id: SessionId;
  readonly cwd: string;
  /**
   * The agent the record names, with the copy that held it. Absent for a caller that has none (a test);
   * then the window's own command is used. `source` absent means `host`, like the record's field.
   */
  readonly agent?: AgentRef;
  /** The model and effort the person picked for it (ADR 0049), as its record holds them. */
  readonly wanted?: WantedOptions;
  /** What its agent last said it runs on (ADR 0049). Shown while no agent runs, never sent. */
  readonly reported?: WantedOptions;
  /** A subagent's session (ADR 0051): its parent's controller has it, so none may start an agent on it. */
  readonly agentChild?: true;
  /** Every act in it needs a person (`supervised.ts`). */
  readonly supervised?: true;
  /** Begun under the host's limits (ADR 0062), as its record says. */
  readonly hostOnly?: true;
  /** The names of the MCP servers it has on (ADR 0052), as its record holds them. Absent: all. */
  readonly mcp?: readonly string[];
  /** Messages at the end of its record without an answer (`unansweredAtEnd`). The next prompt marks them. */
  readonly unanswered?: readonly string[];
  /** What its agent still has to hear about its folder. */
  readonly folderNews?: FolderNews;
}

/**
 * What still has to be put to the agent of one session (ADR 0049): the person's picks, and after a
 * reattach everything they want. Emptied by `#settle`, which is the only sender.
 */
interface DueOptions {
  /**
   * Which wishes to send; the value is read from `#wanted` when its turn comes. `undo` is what a refusal
   * puts back, for a pick; `null` is a wish on record, which a refusal does not touch.
   */
  readonly fields: Map<WantedField, { readonly undo: string | undefined } | null>;
  /** Picks of any other option, by control id. In memory only, for this process only. */
  readonly others: Map<string, string | boolean>;
}

const SUPERVISED_NOTE = (): string =>
  _('Lotsman may start this session by itself, so it asks you every time. That cannot be changed here.');
const NOT_ASKING = (): string =>
  _(
    'This session must ask before the agent does anything, and the agent could not be set to ask. Nothing was sent.',
  );

/** The agent a new chat was told to start on. */
export interface NewChatRef extends AgentRef {
  readonly source: AgentSource;
}

/** The command for an agent, on the copy and the account a session or a new chat names. */
export type ResolveAgent = (
  id: string,
  source: AgentSource | undefined,
  account?: string,
) => Promise<RecordedResolution>;

/** A conversation that has a directory and no session yet. `pending` is what tells it from a `BoundSession`. */
interface PendingConversation {
  readonly pending: true;
  readonly cwd: string;
  /** The agent this new chat was told to start on; absent means the window's own. */
  readonly agent?: NewChatRef;
  readonly supervised?: true;
  /** It gets a worktree of its own, made from `cwd` with the first message (ADR 0060). */
  readonly own?: OwnFolderWish;
}

interface RunningSetup {
  readonly folder: ReturnedFolder;
  readonly stop: AbortController;
  readonly now: () => void;
  readonly ended: Promise<SetupEnd>;
  end: SetupEnd | null;
  waiting: boolean;
}

/** A worktree made for a chat that has no session yet. */
export interface MadeFolder {
  /** Where the agent works; inside the worktree when a subfolder was chosen. */
  readonly cwd: string;
  readonly news: FolderNews;
  /** For the chat: what came along, and what did not work. */
  readonly lines?: readonly FolderLine[];
  /** The person's setup command. `run` settles when nothing of it runs any more, and never rejects. */
  readonly setup?: {
    readonly command: string;
    readonly log: string;
    readonly run: (stop: AbortSignal) => Promise<SetupEnd>;
  };
  /** It is that session's from here on. */
  readonly keepFor: (sessionId: SessionId) => void;
  /** No chat came about: it goes again, unless something is in it. Never rejects. */
  readonly discard: () => Promise<void>;
}

/** One that came back: the session had it before, so there is nothing to keep or to discard. */
export type ReturnedFolder = Pick<MadeFolder, 'news' | 'lines' | 'setup'>;

export interface SavedFolderHost {
  /** What is saved of the folder `cwd` is in; `null`: nothing. Cheap, it is asked when a folder is missing. */
  readonly look: (cwd: string) => Omit<SavedFolderView, 'coming' | 'stuck'> | null;
  /**
   * Bring it back to the same place. `repository`: where the person says that the repository is now. Rejects with
   * a `NotRestoredError`, and then everything that was saved is still there.
   */
  readonly restore: (cwd: string, repository: string | null) => Promise<ReturnedFolder>;
  /** It is gone, and Lotsman did not remove it: nothing is saved. As cheap as `look`. */
  readonly isLost: (cwd: string) => boolean;
  /** `cwd` is in the worktree that was made for this session: its work must not be left behind. As cheap. */
  readonly isOwn?: (cwd: string, sessionId: SessionId) => boolean;
  /** Make such a one again, on its branch. Rejects with a `NotRemadeError`, and then nothing has changed. */
  readonly remake: (cwd: string) => Promise<ReturnedFolder>;
}

/**
 * How long a close waits for a cancelled turn before ending the subprocess anyway.
 *
 * **The plan says "cancel, await the turn, then terminate. Never terminate first", and this is the
 * escape hatch that makes that rule survivable.** An agent that has been told to stop and does not stop
 * is a real thing — a stuck provider call, a wedged tool — and a window that cannot be closed because
 * lotsman is politely waiting for it is a worse defect than a lost flush. So the wait is bounded: with a
 * cooperative agent the turn settles in milliseconds and the window closes with its own `cancelled`
 * answer recorded, and only a silent one is terminated — which is what makes the pending
 * `session/prompt` reject, so the turn still settles instead of hanging.
 */
const CLOSE_GRACE_MS = 5_000;
/** How often a message to a subagent looks whether the chat's own turn has attached the agent. */
const ATTACH_POLL_MS = 50;

/**
 * How many sessions' option lists one window keeps in memory, oldest dropped first.
 *
 * **A handful, and the number is a bound rather than a policy.** A window owns one agent and prompts
 * the sessions a person clicks, so the working set is a few; the memory is not (400 models is not a
 * small array), and a bound nobody can see is how a window open all day ends up holding every model
 * list it ever saw. The oldest goes first because the newest is the one the row can be showing.
 */
const CONFIG_MEMORY_LIMIT = 8;

export interface AgentSessionOptions {
  readonly command: AgentCommand;
  /**
   * Where the options an agent last offered are kept, per agent id (`config-cache.ts`). Absent means a
   * new chat shows no options until the agent has started — the old behaviour.
   */
  readonly configCache?: ConfigCache;
  /**
   * The rate limits each agent last reported, shared by a window's chats (`LimitMemory`, ADR 0017).
   * Absent means this controller keeps its own, so a limit shows only in the chat that heard it.
   */
  readonly limitMemory?: LimitMemory;
  /**
   * The last command list each agent announced, shared by a window's chats (`CommandMemory`). Absent
   * means this controller keeps its own, so an opened conversation offers commands only once this
   * chat's agent has announced them.
   */
  readonly commandMemory?: CommandMemory;
  /** How a new chat answers permission questions until the person changes it. Default `manual`. */
  readonly permissionMode?: PermissionMode;
  /**
   * The surface shows every permission question where it was asked, so none may wait behind another
   * (`PermissionDesk` `stack`), and an "always" means this chat: lotsman remembers it itself.
   */
  readonly inlinePermissions?: boolean;
  readonly events: AgentSessionEvents;
  /** Persistence. `SessionStore.append`; a surface without a store (a test) leaves it out. */
  readonly append?: (sessionId: SessionId, entries: TranscriptEntry[]) => void;
  /** Persist a new conversation's record. `SessionStore.create`; a throw is a failed start. */
  readonly create?: (record: SessionRecord) => void;
  /**
   * Where a subagent this chat's agent runs is shown (ADR 0051); its record and its transcript are written
   * here, through `create` and `append`. Given by the session host. Absent: a subagent is a row in this chat.
   */
  readonly subagents?: (child: SubagentSession) => SubagentPage | null;
  /**
   * Persist what the person wants for a session (`withWanted`), whenever it changes. A throw is a notice:
   * the wish still holds for as long as this controller lives.
   */
  readonly saveWanted?: (sessionId: SessionId, wanted: WantedOptions) => void;
  /** Persist the model and effort the agent said it runs on (`withReported`), only when they changed. */
  readonly saveReported?: (sessionId: SessionId, reported: WantedOptions) => void;
  /** Persist which MCP servers a session has on (`withMcp`), whenever the person changes it. Names only. */
  readonly saveMcp?: (sessionId: SessionId, names: readonly string[]) => void;
  /** The stored transcript, for a rewind (`transcriptHistory`, ADR 0044). Absent: `rewind` refuses. */
  readonly history?: TranscriptHistory;
  /** Which copy `command` is, for the record a new conversation writes. Default `host`. */
  readonly source?: AgentSource;
  /**
   * The agent a stored session names, on the copy that held it (`resolveRecorded`). Asked on the first
   * prompt of such a session, never on selecting it. Absent means every session uses `command` — which
   * is also how a pinned dev agent (`LOTSMAN_APP_AGENT`) wins over a fixture record naming another agent.
   */
  readonly resolveAgent?: ResolveAgent;
  /**
   * The context limit the person set for an agent (ADR 0020), `null` for the agent's default. Asked each
   * time a process starts, so a change reaches the next start; a running process keeps the limit it was
   * started with, and `restartAgent` is how a host applies a change to it at once.
   */
  readonly contextLimit?: (agentId: string) => number | null;
  /**
   * Whether a session's folder is surely not there (`folderGone`). Asked before an agent is started for it.
   * Absent: never asked, and the agent finds out.
   */
  readonly folderGone?: (path: string) => boolean;
  /** Make a session's folder again (`makeFolder`), for `restoreFolder`. Absent: it cannot. */
  readonly makeFolder?: (path: string) => void;
  /**
   * Make a worktree for a new chat from the repository `cwd` is in (ADR 0060). Rejects with an
   * `OwnFolderError`; nothing is left of it then. Absent: no chat here gets one.
   */
  readonly makeOwnFolder?: (cwd: string, wish: OwnFolderWish, signal: AbortSignal) => Promise<MadeFolder>;
  /** The saved state of a chat's own worktree that was removed, and the way back (ADR 0060). Absent: none here. */
  readonly savedFolder?: SavedFolderHost;
  /** Persist where a session runs and what its agent has to hear about it (`withFolder`). */
  readonly saveFolder?: (sessionId: SessionId, cwd: string, news: FolderNews | null) => void;
  /**
   * Take the agent's own files of a session to another of its accounts (ADR 0056), `null` for the agent's own
   * login. Called while no agent runs. Rejects, with nothing changed, when it cannot or when `signal` calls it
   * off. A long conversation takes seconds: the host must not stand still for it. Absent: no session changes
   * its account here.
   */
  readonly toAccount?: (
    session: { readonly id: SessionId; readonly cwd: string; readonly agent: AgentRef },
    account: string | null,
    signal: AbortSignal,
  ) => Promise<AccountMove>;
  /** Persist which account holds a session (`withAccount`). */
  readonly saveAccount?: (sessionId: SessionId, account: string | null) => void;
  /**
   * The environment lotsman runs in, which the agent inherits: a context limit exported in the shell is
   * in effect too, so the indicator measures against it. Absent: none.
   */
  readonly inheritedEnv?: Readonly<Record<string, string | undefined>>;
  /** ISO clock, injected so a test can pin the transcript's timestamps. */
  readonly now?: () => string;
  /**
   * The seam for the connection. Defaults to `openAgent` (a subprocess); a test passes a function that
   * builds an `AcpClient` over `FixtureAgent.transport`, which is how this controller is covered on
   * both runtimes without a process anywhere.
   */
  readonly open?: (options: OpenAgentOptions) => Promise<AgentHandle>;
  /** Node's major version on this machine, `null` if absent (`gatherNodeMajor`); asked only after a Node-based adapter failed to start. */
  readonly nodeMajor?: () => number | null;
  /** How long the line says that a command moves to the background. Default `MOVE_TO_BACKGROUND_MS`. */
  readonly moveWaitMs?: number;
  /** How long a close waits for a cancelled turn. Default `CLOSE_GRACE_MS`. */
  readonly closeGraceMs?: number;
  /**
   * The host's own MCP servers (ACP `McpServer`), sent unchanged in `session/new` and in the reattach
   * of a stored session. Absent means `session/new` carries `[]` and a reattach adds nothing — what the
   * app and the CLI send. lotsman never edits the agent's global config for this.
   */
  readonly mcpServers?: readonly McpServer[];
  /** What a supervised session gets instead of `mcpServers`. Absent: no server at all. */
  readonly supervisedMcpServers?: readonly McpServer[];
  /** The tool of the host's own server that shows a fragment (ADR 0065). Absent: its calls are ordinary rows. */
  readonly showTool?: ShowTool;
  /** The names of those a new conversation starts with (ADR 0052). Absent: all of them. */
  readonly mcpDefaults?: readonly string[];
  /**
   * Every server name the host decides about, also one that is not in `mcpServers` now (switched off for
   * good, a missing key): none of them starts from an agent's own file while it is off. Read per start.
   */
  readonly mcpKnown?: () => readonly KnownMcp[];
  /**
   * The servers an agent's own files name for a session in a folder (`ownMcpServers`). With it the session
   * has one more switch, over those servers together (`ownMcpMark`), and `mcpDefaults` says whether it is
   * on. Absent: an agent starts its own servers as it likes.
   */
  readonly ownMcpServers?: (agent: AgentCommand, cwd: string) => readonly AgentMcpEntry[];
  /** False for an agent that starts its own servers whatever it is told (Pi without the extension): no switch. */
  readonly canHoldOwnMcp?: (agentId: string) => boolean;
  /**
   * The embedding host's rule about which models a prompt may reach (`model-policy.ts`). Absent means
   * every model the agent offers is allowed, which is lotsman's own window and the CLI.
   *
   * **Held here rather than in the widget, because the refusal has to be in front of the wire.** The
   * widget can hide a value and disable a button; only this controller sends `session/prompt`, and a
   * policy enforced solely in a surface would be a policy a second surface, a dev hook or a race
   * around the composer could walk past.
   */
  readonly modelPolicy?: ModelPolicy;
  /**
   * Per-turn context for the agent, sent in front of the prompt text and never written to the
   * transcript as the person's words. A hands-free conversation uses it for the voice instruction
   * (ADR 0010, point 2). `null`: nothing is added. It is not a mode: the agent's own options stay put.
   */
  readonly turnContext?: () => string | null;
  /**
   * The embedding host's rules about **tool calls** (`host-tools.ts`): the tools it confirms itself,
   * and whether an always-allow is the agent's to remember or lives one session. Absent, and every
   * field absent, is lotsman's own behaviour — every question to the person, every always the agent's.
   *
   * **Here for the same reason `modelPolicy` is here: this is the file that answers the wire.** A
   * surface can decline to draw a button; only `#gate` writes the `optionId` into
   * `session/request_permission`'s response, so "lotsman never approves a host-confirmed tool" is a
   * sentence only this controller can keep.
   */
  readonly hostTools?: HostToolPolicy;
  /**
   * Hold every agent to the host's own tools (ADR 0062). Each call of one is asked about here, by its real
   * name; whatever the agent asks about on its own is refused. Absent: the agent brings what it has.
   */
  readonly limits?: HostLimits;
}

/** What the controller needs of an `AgentHandle`: the connection, and a way to end it. */
interface AgentClientHandle {
  readonly client: AcpClient;
  readonly agentGroup?: string;
  readonly keepTmpFor?: AgentHandle['keepTmpFor'];
  readonly tmpFolder?: AgentHandle['tmpFolder'];
  readonly wire?: AgentHandle['wire'];
  readonly toolsListed?: AgentHandle['toolsListed'];
  close(): void | Promise<void>;
}

/** A message a turn left unread, kept to check a claim that it is being sent again. */
interface UnreadMessage {
  /** When it was recorded, which tells whether a rewind cut it. */
  readonly at: string;
  readonly sessionId: SessionId;
  readonly body: string;
  readonly images: readonly PromptImage[];
}

/** How many of them are kept: each may hold pictures of megabytes. */
const UNREAD_MAX = 8;
/** An id for a steered message comes from the surface, which may be a device. */
const STEER_ID_MAX = 64;

export class AgentSession {
  readonly #command: AgentCommand;
  readonly #events: AgentSessionEvents;
  readonly #append: (sessionId: SessionId, entries: TranscriptEntry[]) => void;
  /** Whether the host passed an `append`; without one a host entry would be drawn and never stored. */
  readonly #persists: boolean;
  readonly #create: (record: SessionRecord) => void;
  readonly #saveWanted: NonNullable<AgentSessionOptions['saveWanted']>;
  readonly #saveReported: NonNullable<AgentSessionOptions['saveReported']>;
  readonly #openSubagent: AgentSessionOptions['subagents'];
  /** The subagents' sessions this controller writes, by the id that stays the same over their runs. */
  readonly #subagents = new Map<SessionId, Subagent>();
  /** The session whose history the agent is sending again: a subagent in it is an old one. */
  #loading: SessionId | null = null;
  /** The subagents this connection holds for writing (`session/resume`), with the options each reported. */
  readonly #resumed = new Map<SessionId, SessionConfigOption[] | null>();
  /** Messages to subagents on their way or being answered: the agent has work, whatever its chat does. */
  #toSubagents = 0;
  /** The agent is started and attached for such a message, or by `warmUp`. A turn waits for it, or both would load the session. */
  #attaching: Promise<unknown> | null = null;
  readonly #history: TranscriptHistory | undefined;
  readonly #showTool: ShowTool | undefined;
  readonly #fragments: FragmentCalls | null;
  /** Answers to fragments that are on their way into the running turn (`answerKey`). */
  readonly #answering = new Set<string>();
  /** A rewind is in progress: no prompt is taken until it has ended. */
  #rewinding = false;
  /** The prompt just sent: what the first line of its turn records about it (`PromptRef`). */
  #sentPrompt: {
    readonly sessionId: SessionId;
    cursor: string | null;
    readonly model: string | null;
  } | null = null;
  /** Sessions the agent moved to another model during a turn, until the person picks one. */
  readonly #fallbacks = new Map<SessionId, ModelFallback>();
  readonly #source: AgentSource;
  readonly #resolveAgent: AgentSessionOptions['resolveAgent'];
  readonly #contextLimit: AgentSessionOptions['contextLimit'];
  readonly #folderGone: (path: string) => boolean;
  readonly #makeFolder: ((path: string) => void) | undefined;
  readonly #makeOwnFolder: AgentSessionOptions['makeOwnFolder'];
  readonly #savedFolder: SavedFolderHost | null;
  /** Set while a chat's own worktree is being made (ADR 0060). */
  #makingFolder: AbortController | null = null;
  /** Made for a chat that has no session yet, and what for: a start that failed is tried again in it. */
  #made: { readonly cwd: string; readonly wish: OwnFolderWish; readonly folder: MadeFolder } | null = null;
  /** The one the first turn that runs now starts in. */
  #startingIn: MadeFolder | null = null;
  /** Setup commands somebody did not wait for, by the session that got the folder. */
  readonly #stopSetup = new Map<SessionId, AbortController>();
  /** The setup command in `folder`, running or over. One per new chat; `now` ends the waiting, `stop` the command. */
  #setup: RunningSetup | null = null;
  readonly #saveFolder: NonNullable<AgentSessionOptions['saveFolder']>;
  /** A session's folder is stored here, so another one lasts. */
  readonly #keepsFolder: boolean;
  readonly #toAccount: AgentSessionOptions['toAccount'];
  readonly #saveAccount: NonNullable<AgentSessionOptions['saveAccount']>;
  /** The open session's folder was not there when it was last looked for. */
  #folderMissing = false;
  /** What is saved of it, when it was this chat's own worktree. */
  #saved: SavedFolderView | null = null;
  /** And this, when it was its own worktree and nobody saved it. */
  #lostFolder: LostFolderView | null = null;
  /** The folders that came back and whose setup command has not run yet, by session. */
  readonly #returned = new Map<SessionId, ReturnedFolder>();
  /** What a session's agent still has to hear about its folder; newer than a record read before it. */
  readonly #folderNews = new Map<SessionId, FolderNews | null>();
  /** What a change of the account ended in the background, until the agent has heard of it. */
  readonly #endedTasks = new Map<SessionId, readonly string[]>();
  /** The session is being loaded in another folder or on another account: a message waits for how that ends. */
  #movingSession: Promise<void> | null = null;
  /** It goes to another account: its agent ends and starts anew, and nothing else may start one. */
  #changingAccount = false;
  #changingFolder = false;
  /** Calls off the copy of a session's files on their way to another account. */
  #stopMove: AbortController | null = null;
  readonly #inheritedEnv: Readonly<Record<string, string | undefined>>;
  readonly #now: () => string;
  /** The running agent process; see `AgentSnapshot.agentProcess`. */
  #agentProcess: AgentProcess | null = null;
  readonly #open: (options: OpenAgentOptions) => Promise<AgentHandle>;
  readonly #nodeMajor: (() => number | null) | undefined;
  /** The running turn did not answer the person's stop, and a restart ends its process (`#stopAndRetire`). */
  #endedTurn = false;
  readonly #closeGraceMs: number;
  readonly #moveWaitMs: number;
  readonly #mcpServers: McpServer[] | undefined;
  readonly #mcpDefaults: McpOn;
  readonly #saveMcp: NonNullable<AgentSessionOptions['saveMcp']>;
  readonly #mcpKnown: NonNullable<AgentSessionOptions['mcpKnown']>;
  readonly #ownMcpServers: AgentSessionOptions['ownMcpServers'];
  readonly #canHoldOwnMcp: NonNullable<AgentSessionOptions['canHoldOwnMcp']>;
  /** What the agent's own files name, per agent and folder, so drawing a switch reads no file. */
  readonly #ownMcpNames = new Map<string, readonly string[]>();
  /** Servers switched on, per conversation; `#mcpOnPending` is the one that has no session yet. */
  readonly #mcpOn = new Map<SessionId, McpOn>();
  #mcpOnPending: McpOn = null;
  /** What `#mcpWaits` was when the toggles were last drawn. */
  #mcpWaited = false;
  /** The names a process got in its environment (Pi, ADR 0026), fixed for as long as it lives. */
  #mcpSpawned: string[] | null = null;
  /** The server names the agent holds for each session: what `session/new` or the last resume carried. */
  readonly #mcpHeld = new Map<SessionId, string[]>();
  readonly #modelPolicy: ModelPolicy | undefined;
  readonly #turnContext: (() => string | null) | undefined;
  readonly #hostTools: HostToolPolicy | undefined;
  readonly #limits: HostLimits | undefined;
  /** Per agent, what it had offered when the person signed in (`#offerIsOld`). */
  readonly #offeredBeforeLogin = new Map<string, string>();
  /**
   * The always-allows given in this window's sessions, under `hostTools.alwaysAllow: 'session'`.
   *
   * **In memory, keyed by the ACP session id, and never written anywhere** — see `SessionGrants`.
   * Constructed unconditionally because an empty map answers "no" to everything, so a host with no
   * policy pays one `Map` and gets lotsman's own behaviour.
   */
  readonly #grants = new SessionGrants();
  /** Directories a person allowed reading from "in this chat": in memory, per session, gone with the chat. */
  readonly #outsideDirs = new Map<SessionId, Set<string>>();
  /** Whether the host's unusable rules have been reported yet — said once, at the first question. */
  #hostToolsReported = false;
  /** Ids for the questions handed to `onHostConfirm`, which the desk never sees. */
  #hostConfirmId = 1;
  /**
   * One open question, a queue behind it, no memory. Owned here rather than by the surface because the
   * fail-closed paths are *this* file's: a Stop, a closing window and a dying agent are decided here,
   * and a desk the widget owned would be one the widget could not close on those paths. See
   * `core/permission.ts`.
   */
  readonly #desk: PermissionDesk;
  readonly #inlinePermissions: boolean;
  /** This chat's mode, in memory only: a session is a scope, not a permission (guardrail 1). */
  #permissionMode: PermissionMode;
  /** What a new chat starts with: the last mode the person chose, seeded from the host's setting. */
  #defaultPermissionMode: PermissionMode;
  readonly #modeBySession = new Map<SessionId, PermissionMode>();
  readonly #supervised = new Set<SessionId>();
  readonly #supervisedMcpServers: readonly McpServer[];
  /**
   * Confirmations of actions Lotsman itself is about to take (ADR 0011, point 3). Separate from the
   * desk on purpose — see `confirmation.ts`'s header — and in memory only, so a restart resumes none.
   */
  readonly confirmations = new ConfirmationBook();
  /** How many asks are in flight, so the state move brackets the wait and not each question. */
  #askDepth = 0;
  /** Whether the gate has been asked anything at all. See `permissionAsked`. */
  #askedPermissions = false;

  #session: BoundSession | null = null;
  /** A new conversation's directory, until its first prompt makes the session. Exclusive with `#session`. */
  #pending: PendingConversation | null = null;
  #state: TurnState = 'idle';
  #attachment: AgentAttachment = { status: 'none' };
  #compaction: Compaction | null = null;
  /** At most one banner per session. A refusal always has a session: both kinds come after a prompt. */
  readonly #limitNotices = new Map<SessionId, LimitNotice>();
  #handle: AgentClientHandle | null = null;
  /** The images of the turn that is running, from `prompt()` until it settles. */
  #turnImages: readonly PromptImage[] = [];
  /** The text of that turn, kept so a refused message can be handed back. */
  #turnText = '';
  /** The messages that turn sends, by the `at` of their lines: what to mark when it never goes out. */
  #turnLines: readonly string[] = [];
  /** Those of them that are from before it. */
  #turnEarlier: readonly Undelivered[] = [];
  /** The pictures of these, which `#turnImages` starts with. */
  #turnEarlierImages = 0;
  /** The `at` of a first message, drawn before it has a session. */
  #pendingAt: string | null = null;
  /** The window or the chat is being closed, so a cancelled turn is not the person's Stop. */
  #closing = false;
  /** What the record of each session ended in when it was bound (`BoundSession.unanswered`). */
  readonly #unanswered = new Map<SessionId, readonly string[]>();
  /** What the surface says about this one message (a dictation), in front of it like `turnContext`. */
  #turnNote: string | null = null;
  /** Of the sessions whose agent was told expression tags once; `null`: looked, and it was not. */
  readonly #voiceTags = new Map<SessionId, VoiceTagFilter | null>();
  /** Messages added to the running turn that wait for a tool to end (ADR 0037). */
  readonly #steerWaits = new SteerWaits();
  /** The command a message is sending to the background, until its call has ended. */
  #moving: {
    readonly call: string;
    readonly title: string;
    /** The agent's side said that it is on its way. Before that nothing is claimed about the command. */
    sure: boolean;
    /** The line over the composer says so; it gives up after a while, what is recorded does not. */
    shown: boolean;
    moved: boolean;
    failed: boolean;
  } | null = null;
  #movingTimer: ReturnType<typeof setTimeout> | null = null;
  /** The messages a turn left unread, by id; only these may be sent `again`. */
  readonly #unread = new Map<string, UnreadMessage>();
  /** Those of them a surface still offers to send again: until the next prompt. */
  #lost: string[] = [];
  /** How often each session was cut by a rewind: a message given to a turn before that went with it. */
  readonly #cuts = new Map<SessionId, number>();
  /** Numbers the messages whose surface gave no id. */
  #steerCount = 0;
  /** The prompt that was out got no answer: the agent died, or refused it with an error. */
  #turnFailed = false;
  /** Turns that were stopped or failed: what they had not read, they never will. */
  readonly #cutTurns = new WeakSet<Promise<void>>();
  /** What was added to the running turn, as it went out: an echo of it is not a second message. */
  #steeredTexts: string[] = [];
  /** The messages the running turn has taken, by id. */
  #steered = new Map<string, UnreadMessage>();
  /** What `#handle` was started from, so a session recorded on the other copy can replace it. */
  #handleCommand: AgentCommand | null = null;
  #agentName = '';
  /** The closer `onSpawn` handed over. Covers a close during the handshake — see `shutdown`. */
  #spawnedClose: (() => void) | null = null;
  /** True once a process exists — from spawn, before the handshake. What `agentRunning` reports. */
  #processAlive = false;
  /** Whether the running agent has set itself a reminder (`setsReminder`). */
  #reminders = false;
  /** In flight while `openAgent` runs, so a second prompt cannot start a second process. */
  #connecting: Promise<AgentClientHandle> | null = null;
  /**
   * True once `session/prompt` has gone out.
   *
   * **The line between "could not start" and "died mid-turn", and it is not the process's existence.**
   * A spawn happens before the handshake, so "a process exists" is true for a binary that is not on PATH
   * as well as for an agent that answered and then died — and the two need opposite answers. What
   * separates them is whether a turn ever left: no prompt sent means no turn ran, so the state goes back
   * to `idle` and the reason is about starting; a prompt sent and then no answer means the agent went
   * away during the turn, which is `gone` plus a transcript line.
   */
  #promptSent = false;
  /** Whether the running turn has brought anything yet (`isSilentTurn`). */
  #turnSaid = false;
  /** The agent's newest message of the running turn: what a refusal is explained with. */
  #lastMessage: LastMessage | null = null;
  /** The session the *agent* holds, which is not necessarily the one on screen. */
  #agentSession: SessionId | null = null;
  /** The turn promise, so Stop and a closing window can await the same settlement. */
  #turn: Promise<void> | null = null;
  /**
   * The session the **running turn** belongs to.
   *
   * Not `this.#session`, which is the row on screen. A person may switch rows while a turn runs, and
   * both the stop notification and the arriving updates belong to the turn's session, not the new one —
   * cancelling session B because the person is now looking at B, or filing A's answer into B's
   * transcript, are the two ways this goes wrong. The field is cleared when the turn settles.
   */
  #turnSession: SessionId | null = null;
  /** Where the connection's updates go while a turn runs; `null` between turns. See `#deliver`. */
  #turnFeed: ((notification: SessionNotification) => void) | null = null;
  /**
   * The agent's background jobs and subagents, per session. Live state, never persisted: a stored
   * session reopened tomorrow has no process behind it, so nothing in it can still be running.
   */
  readonly #tasks = new Map<SessionId, readonly AgentTask[]>();
  /** Every session this chat had its agent open; a task may end after the chat has moved on. */
  readonly #opened = new Set<SessionId>();
  /** Sessions whose newest line says that a background task ended. */
  readonly #endNoted = new Set<SessionId>();
  /** What the lines about the agent's own turns said last; see `WokeContext`. */
  readonly #woke = new Map<SessionId, WokeContext>();
  /** The message being written in a session, by kind and id. A line in the middle would split it. */
  readonly #writing = new Map<SessionId, string>();
  /** Lines about background work that wait for the message, the tool step or the turn to end. */
  readonly #heldNotes = new Map<SessionId, TranscriptEntry[]>();
  /** Each running tool call's fields so far, by session and call id; see `mergeCallFacts`. */
  readonly #callFacts = new Map<SessionId, Map<string, CallFacts>>();
  /**
   * The subagents' child sessions announced in a session this controller holds, by child id: the
   * parent whose chat shows the child's row and asks its questions, and the name it is labelled with
   * (ADR 0016). A nested child maps to the same top-level parent. Live state, never persisted.
   */
  readonly #children = new Map<
    SessionId,
    { readonly parent: SessionId; readonly name: string; readonly lostOnLoad: boolean }
  >();
  /** Every child so far, ended ones too: what a subagent left running still belongs to its parent. */
  readonly #parents = new Map<SessionId, { readonly parent: SessionId; readonly name: string }>();
  /**
   * The context and cost the agent last reported, and for which session. Only the session the agent
   * holds reports, so one is enough; another session bound shows none until its agent reports. Live
   * state, never persisted (ADR 0017).
   */
  #usage: { readonly sessionId: SessionId; readonly usage: SessionUsage } | null = null;
  /** The agents' rate limits, shared by a window's chats (`LimitMemory`, ADR 0017). */
  readonly #limitMemory: LimitMemory;
  readonly #stopLimits: () => void;
  /**
   * The agent's own configuration answer, as last reported **for `#agentSession`**.
   *
   * **Held, never derived and never persisted.** `session/new`, `session/load` / `session/resume`, a
   * `config_option_update` and the answer to a set all carry the **full** list, so the last one wins
   * and there is never a merge to get wrong. A value the agent chose stays the agent's to choose again;
   * which model and effort it named is noted for the row of a chat at rest (`#reported`), and never sent.
   * What the *person* picked is another thing and is kept, in `#wanted`; a fresh process knows nothing of
   * it and starts on its own defaults, so it is asked for
   * those values again (ADR 0049), and its `currentValue` is still the truth about what runs. Before the
   * agent has answered this is `null`, not `[]`, because "nothing yet" and "nothing to offer" must not
   * draw the same thing.
   */
  #configOptions: SessionConfigOption[] | null = null;
  /** What the person picked on a new chat's cached row; sent after `session/new`, then forgotten. */
  #pendingChoices = new Map<string, string | boolean>();
  /**
   * The model and effort the new chat's card starts on (remembered per agent, or a start's spec), by
   * value id. A pick on the row (`#pendingChoices`) wins over it; both are checked against the agent's
   * answer and only what it offers is sent (`specChoices`, ADR 0021 stage 1).
   */
  #pendingWanted: WantedOptions = {};
  /** What the last new chat started with, for the host to remember. See `startedWith`. */
  #startedWith: WantedOptions = {};
  readonly #configCache: ConfigCache | undefined;
  /**
   * The same list, kept per session the agent has been asked about, **in memory only**.
   *
   * **Why this exists: `bind(A) → bind(B) → bind(A)` with no prompt in between.** Selecting a session
   * starts nothing (plan §6), so the second `bind(B)` must empty the row — but the *agent* is still
   * holding A, so `bind(A)` again has nothing to re-request: `#bindAgent` returns early because the
   * agent's own session never changed. Clearing on the way out and nothing on the way back leaves the
   * row empty for the rest of the window's life, for a session lotsman already knows everything about.
   *
   * **A cache of what the agent last said, not configuration authority.** Nothing is written down, the
   * values are never merged or reinterpreted, and the agent's `currentValue` still wins on every answer —
   * which is what makes showing them again honest. `CONFIG_MEMORY_LIMIT` bounds it, because a model
   * list is ~400 entries and a window that prompts fifty sessions would otherwise hold fifty of them
   * to show one.
   */
  readonly #configBySession = new Map<SessionId, SessionConfigOption[]>();
  /**
   * The commands each session's agent announced (`available_commands_update`), bounded like the
   * option lists. **Kept for any session, whenever it arrives**: Claude's adapter announces right after
   * the `session/new` or `session/load` answer, which can land before `#agentSession` names the session,
   * and a list dropped then is not sent again until the agent's skills change.
   */
  readonly #commandsBySession = new Map<SessionId, readonly SlashCommand[]>();
  readonly #commandMemory: CommandMemory;
  /** The folder each session the agent was asked about runs in: what a remembered list is keyed by. */
  readonly #sessionCwd = new Map<SessionId, string>();
  /** The agent that holds each of them, for the record of a subagent it runs. */
  readonly #agentOf = new Map<SessionId, NonNullable<BoundSession['agent']>>();
  /** What `onCommands` last carried, so a bind that changes nothing says nothing. */
  #shownCommands: readonly SlashCommand[] = NO_COMMANDS;
  /** The model and effort the person picked, per session: the record's `wanted`, as last saved. */
  readonly #wanted = new Map<SessionId, WantedOptions>();
  /** The model and effort each session's agent last named: the record's `reported`, as last saved. */
  readonly #reported = new Map<SessionId, WantedOptions>();
  readonly #due = new Map<SessionId, DueOptions>();
  /**
   * The sessions whose due options are being sent, each with the process they go to. **One set at a time
   * per session**: a pick made meanwhile joins `#due` and the same loop sends it. By session, because a set
   * outlives the binding that started it: the person can open another conversation while it is in the air,
   * and that one's row must neither wait for it nor show its answer.
   */
  readonly #settling = new Map<
    SessionId,
    { readonly handle: AgentClientHandle; readonly done: Promise<UnofferedWish[]> }
  >();
  /** The last option list pushed while a set was in the air, for an answer that carries none. */
  #heldOptions: SessionConfigOption[] | null = null;
  /** The refusal sentence from the last failed set, cleared by the next set and by any new answer. */
  #configError: string | null = null;

  /**
   * Set by *this* controller's Stop, cleared when a turn starts.
   *
   * **The only evidence there ever was that a Stop was ours.** `session/cancel` is a notification and
   * nothing answers it; the `cancelled` stop reason that comes back afterwards cannot be attributed to
   * a request. So `stop()` records the intention here and `cancelledBy` is derived from it rather than
   * guessed from the agent's answer — see `CancelledBy`.
   */
  #cancelRequested = false;
  /**
   * Set when the stop was the person *leaving* the chat the turn belongs to (New chat, another row), and
   * cleared with `#cancelRequested`. It only changes how the turn ends: `left` lands on `idle`, because
   * "Stopped." belongs to the chat that was stopped, not to the one on screen now.
   */
  #leaving = false;
  /** The old process's `close()`, while it runs, so the replacement does not spawn until it has ended. */
  #retiring: Promise<void> | null = null;

  constructor(options: AgentSessionOptions) {
    this.#command = options.command;
    this.#nodeMajor = options.nodeMajor;
    this.#configCache = options.configCache;
    this.#limitMemory = options.limitMemory ?? new LimitMemory();
    // A limit another chat on this agent heard of is this chat's too.
    this.#stopLimits = this.#limitMemory.subscribe((agentId) => {
      if (agentId === this.#limitAgent()) this.#emitUsage();
    });
    this.#commandMemory = options.commandMemory ?? new CommandMemory();
    this.#inlinePermissions = options.inlinePermissions === true;
    this.#desk = new PermissionDesk({ stack: this.#inlinePermissions });
    this.#permissionMode = options.permissionMode ?? DEFAULT_PERMISSION_MODE;
    this.#defaultPermissionMode = this.#permissionMode;
    this.#events = options.events;
    this.#append = options.append ?? (() => {});
    this.#persists = options.append !== undefined;
    this.#create = options.create ?? (() => {});
    this.#saveWanted = options.saveWanted ?? (() => {});
    this.#saveReported = options.saveReported ?? (() => {});
    this.#openSubagent = options.subagents;
    this.#history = options.history;
    this.#showTool = options.showTool;
    this.#fragments = options.showTool
      ? new FragmentCalls({
          tool: options.showTool,
          // A subagent runs with the servers of its chat.
          servers: (id) => this.#activeMcp(this.#parents.get(id)?.parent ?? id),
          record: (id) => this.#history?.read(id) ?? [],
          ...(options.showTool.pages && options.history?.keepPage
            ? {
                pages: {
                  folders: (id) => this.#foldersOf(id),
                  keep: (id, name, html) => this.#history!.keepPage!(id, name, html),
                },
              }
            : {}),
        })
      : null;
    this.#source = options.source ?? 'host';
    this.#resolveAgent = options.resolveAgent;
    this.#contextLimit = options.contextLimit;
    this.#folderGone = options.folderGone ?? (() => false);
    this.#makeFolder = options.makeFolder;
    this.#makeOwnFolder = options.makeOwnFolder;
    this.#savedFolder = options.savedFolder ?? null;
    this.#saveFolder = options.saveFolder ?? (() => {});
    this.#keepsFolder = options.saveFolder !== undefined;
    this.#toAccount = options.toAccount;
    this.#saveAccount = options.saveAccount ?? (() => {});
    this.#inheritedEnv = options.inheritedEnv ?? {};
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#open = options.open ?? ((openOptions) => openAgent(openOptions));
    this.#closeGraceMs = options.closeGraceMs ?? CLOSE_GRACE_MS;
    this.#moveWaitMs = options.moveWaitMs ?? MOVE_TO_BACKGROUND_MS;
    this.#mcpServers = options.mcpServers ? [...options.mcpServers] : undefined;
    this.#supervisedMcpServers = [...(options.supervisedMcpServers ?? [])];
    // Under limits the app's servers are all an agent has, so none can be off (`mcpToggles`).
    this.#mcpDefaults = options.mcpDefaults && !options.limits ? new Set(options.mcpDefaults) : null;
    this.#mcpOnPending = this.#mcpDefaults;
    this.#saveMcp = options.saveMcp ?? (() => {});
    this.#mcpKnown = options.mcpKnown ?? (() => []);
    this.#ownMcpServers = options.ownMcpServers;
    this.#canHoldOwnMcp = options.canHoldOwnMcp ?? (() => true);
    this.#modelPolicy = modelPolicyUnder(options.limits, options.modelPolicy);
    this.#turnContext = options.turnContext;
    this.#hostTools = options.hostTools;
    this.#limits = options.limits;
    // **Bound in the constructor, not at the first ask.** The desk owns "this question is on screen",
    // and the surface is what is on screen — wiring it lazily would mean the first request of the very
    // first turn took a different path from every one after it.
    this.#desk.bind({ show: (question) => this.#present(question) });
    // **No snapshot is emitted here, and that is deliberate.** A caller that has just constructed this
    // object holds the only state there is — `snapshot` — and can read it without being called back into.
    // The alternative cost a real crash: the window constructs the controller before the composer (the
    // composer's first render needs `agent.snapshot`), so an emit from the constructor reached a
    // `#composer` field that did not exist yet and threw inside a constructor, before there was a window
    // to report it on.
  }

  /** The render inputs, as one value. The surface never reaches into the controller's fields. */
  /**
   * Whether the agent takes images in a prompt: its own word once it has answered `initialize`,
   * `null` before that (nothing is started until the first prompt). A surface refuses an image on
   * `false` and lets it through on `null`; `#deliver` checks again with the real answer.
   *
   * **Also `null` while the live process is another agent's.** The process is replaced only by the
   * next prompt (`#connect`), so after a change of agent its answer is about the agent that is
   * leaving: it refused every paste for an agent that takes images.
   */
  get acceptsImages(): boolean | null {
    if (!this.#handle) return null;
    const wanted = this.#session?.agent?.id ?? this.#pending?.agent?.id ?? this.#command.id;
    if (this.#handleCommand && this.#handleCommand.id !== wanted) return null;
    return acceptsImages(this.#handle.client.agentCapabilities);
  }

  get snapshot(): AgentSnapshot {
    return {
      state: this.#state,
      attachment: this.#attachment,
      sessionId: this.#session?.id ?? null,
      startsConversation: this.#pending !== null,
      modelBlock: this.#modelBlockShown(),
      freeModel: this.#freeModelShown(),
      compaction: this.#compaction,
      limitNotice: (this.#session && this.#limitNotices.get(this.#session.id)) ?? null,
      agentProcess: this.#agentProcess,
      canSteer: this.#canSteer(),
      steerWait: this.#steerWait(),
      missingFolder:
        this.#session && this.#folderMissing
          ? {
              cwd: this.#session.cwd,
              elsewhere: loadsElsewhere(this.#agentIdOf(this.#session)),
              ...(this.#saved ? { saved: this.#saved } : {}),
              ...(this.#lostFolder ? { lost: this.#lostFolder } : {}),
            }
          : null,
      ...(this.#rewinding ? { rewinding: true as const } : {}),
      ...(this.#changingAccount ? { changingAccount: true as const } : {}),
      ...(this.#keepsFolder ? { changesFolder: true as const } : {}),
      ...(this.#changingFolder ? { changingFolder: true as const } : {}),
      ...(this.#makeOwnFolder ? { makesOwnFolder: true as const } : {}),
      ...(this.#makingFolder ? { makingFolder: true as const } : {}),
      ...(this.#makeOwnFolder ? { setsUpFolder: true as const } : {}),
      ...(this.#setup?.waiting ? { settingUp: { command: this.#setup.folder.setup!.command } } : {}),
    };
  }

  /** Only once the prompt is out: during the handshake there is no turn the agent could add to. */
  #canSteer(): boolean {
    return (
      this.#turnFeed !== null &&
      !this.#cancelRequested &&
      !this.#rewinding &&
      this.#handle?.client.supportsSteering === true
    );
  }

  /** Also while the bound session is another one: the message waits in the turn's session. */
  #steerWait(): SteerWait | null {
    const session = this.#session?.id;
    if (session === undefined) return null;
    if (this.#turn === null) {
      const lost = this.#lost.filter((id) => this.#unread.get(id)?.sessionId === session);
      return lost.length > 0 ? { for: 'lost', unread: lost } : null;
    }
    const { wait, unread } = this.#steerWaits;
    if (wait === null || this.#cancelRequested || session !== this.#turnSession) return null;
    if (wait === 'turn') return { for: 'turn', unread };
    const tool = this.#callFacts.get(session)?.get(wait.call)?.title ?? '';
    if (this.#moving?.shown && this.#moving.call === wait.call) return { for: 'background', tool, unread };
    return { for: 'tool', tool, unread, ...(wait.sure ? {} : { maybe: true as const }) };
  }

  /**
   * What the record may say about `text` as an answer to a fragment (`checkedAnswer`). Throws
   * `FragmentAnsweredError` when it is answered, or such an answer is on its way into the running turn.
   */
  checkAnswer(
    answers: FragmentAnswer | null,
    text: string,
    sessionId = this.#session?.id,
  ): FragmentAnswer | null {
    if (answers === null || sessionId === undefined) return null;
    if (this.#answering.has(answerKey(sessionId, answers))) throw new FragmentAnsweredError();
    return checkedAnswer(this.#history?.read(sessionId) ?? [], answers, text.trim());
  }

  /** What a prompt with `own` may take along of `ats`. See `prompt`. */
  #earlier(
    sessionId: SessionId,
    ats: readonly string[],
    own: string,
    images: readonly PromptImage[],
  ): readonly Undelivered[] {
    if (ats.length === 0) return [];
    const taken = sendable(this.#history?.read(sessionId) ?? [], ats, own);
    return taken.reduce((sum, one) => sum + one.pictures, 0) <= images.length ? taken : [];
  }

  /**
   * What the record ended in when this chat was opened is no longer at its end from here on, so it says so
   * now. Not for `taken`: those go out with this turn.
   */
  #markUnanswered(sessionId: SessionId, taken: readonly Undelivered[]): void {
    const left = this.#unanswered.get(sessionId);
    this.#unanswered.delete(sessionId);
    const of = (left ?? []).filter((at) => !taken.some((one) => one.at === at));
    if (of.length > 0) this.#record(sessionId, [deliveryEntry('unanswered', of, this.#now(), sessionId)]);
  }

  /**
   * The turn ends without a prompt: its messages are on record and the agent has none of them. Without a
   * session there is no record, and the one message goes back to the person.
   */
  #undelivered(state: DeliveryState, why?: FailureKind): void {
    const sessionId = this.#turnSession;
    if (sessionId === null) this.#events.onNotStarted?.(this.#turnText, this.#turnImages);
    else if (this.#turnLines.length > 0)
      this.#record(sessionId, [deliveryEntry(state, this.#turnLines, this.#now(), sessionId, false, why)]);
  }

  /** Stop was pressed before the prompt went out: nothing to cancel, nothing to wait for. */
  #endBeforeSending(): void {
    // Closing or leaving the chat is not a word about the message; only Stop is.
    this.#undelivered(this.#closing || this.#leaving ? 'missed' : 'stopped');
    this.#move({ kind: 'turn-ended', stopReason: null, cancelledBy: this.#cancelKind() });
  }

  /**
   * `ids` name messages this session left unread, and `body` and `images` are exactly those. Spends them, and
   * returns the `at` of their lines; `null` when the claim is not true.
   */
  #sentAgain(
    sessionId: SessionId,
    ids: readonly string[],
    body: string,
    images: readonly PromptImage[],
  ): string[] | null {
    const messages = ids.map((id) => this.#unread.get(id));
    if (messages.length === 0 || messages.some((one) => one?.sessionId !== sessionId)) return null;
    const text = messages
      .map((one) => one!.body)
      .filter((part) => part !== '')
      .join('\n\n');
    const pictures = messages.flatMap((one) => one!.images);
    if (text !== body || JSON.stringify(pictures) !== JSON.stringify(images)) return null;
    for (const id of ids) this.#unread.delete(id);
    return messages.map((one) => one!.at);
  }

  /** Their turn is over without them: the record says so, and a surface may send them again. */
  #leaveUnread(messages: readonly (UnreadMessage & { readonly id: string; readonly sure: boolean })[]): void {
    const [first] = messages;
    if (!first) return;
    for (const { id, sure: _sure, ...message } of messages) {
      this.#unread.set(id, message);
      this.#lost.push(id);
    }
    for (const id of this.#unread.keys()) {
      if (this.#unread.size <= UNREAD_MAX) break;
      this.#unread.delete(id);
    }
    const text = messages.every((one) => one.sure) ? STEER_UNREAD_LINE : STEER_MAYBE_UNREAD_LINE;
    this.#record(first.sessionId, [{ kind: 'system', text, at: this.#now(), sessionId: first.sessionId }]);
  }

  /**
   * Whether the host's policy stands in the way, from the agent's **raw** last answer.
   *
   * Never from `configRow`: the row has the denied values filtered out of it, so it reports nothing
   * selected for exactly the case this has to catch (`config-row.ts`'s `modelPolicy`).
   */
  #modelBlock(): ModelBlock | null {
    return modelBlock(this.#configOptions, this.#modelPolicy);
  }

  /**
   * The same for the composer, under limits also before an agent runs: by what it last offered, so that nobody
   * writes a message to a free model that will refuse it. After a login that answer is no longer the truth.
   */
  #modelBlockShown(): ModelBlock | null {
    if (!this.#limits || this.#configOptions !== null) return this.#modelBlock();
    const { options, unknown } = this.#shownRow();
    const model = projectConfigOptions(options).find(({ category }) => category === MODEL_CATEGORY);
    if (!model || unknown?.has(model.id) || this.#offerIsOld()) return this.#modelBlock();
    return modelBlock(options, this.#modelPolicy);
  }

  /** Whether what the chat's agent last offered is from before a login. */
  #offerIsOld(): boolean {
    const chat = this.#session?.agent ?? this.#pending?.agent;
    const before = this.#offeredBeforeLogin.get(chat?.id ?? this.#command.id);
    return before !== undefined && before === JSON.stringify(this.#cachedOptions(chat));
  }

  /** The composer's two agent facts. The join between `turn.ts`'s model and `composer-state.ts`. */
  get agent(): AgentStatus {
    return agentStatus(this.#attachment);
  }

  /** The running work of the chat on screen; see `onTasks`. */
  get tasks(): AgentTasksView {
    const id = this.#session?.id;
    return id === undefined ? NO_TASKS : agentTasksView(this.#tasks.get(id) ?? []);
  }

  /** The usage indicator of the chat on screen; see `onUsage`. */
  get usage(): UsageView {
    const own =
      this.#usage !== null && this.#usage.sessionId === this.#session?.id
        ? this.#usage.usage
        : NO_SESSION_USAGE;
    return usageView(
      { ...own, ...this.#limitMemory.recall(this.#limitAgent()) },
      new Date(this.#now()),
      // The limit of the process that runs, not the setting: a change it has not seen is not in effect.
      contextLimitOf(this.#handleCommand, this.#inheritedEnv),
    );
  }

  /** Whose limits the chat on screen shows: the agent and the account its conversation runs on. */
  #limitAgent(): string {
    return this.#keyOf(this.#session?.agent ?? this.#pending?.agent);
  }

  /** The agent and the account of a chat, or the window's own (`agentKey`). */
  #keyOf(agent: AgentRef | undefined): string {
    return agentKey(agent?.id ?? this.#command.id, (agent ?? this.#command).account);
  }

  /** What the agent last offered on this account, else on any: a new account has not answered yet. */
  #cachedOptions(agent: AgentRef | undefined): SessionConfigOption[] | null {
    const cache = this.#configCache;
    return cache?.read(this.#keyOf(agent)) ?? cache?.read(agent?.id ?? this.#command.id) ?? null;
  }

  /**
   * Whether any work of this agent still runs, in any session it holds: a background job or a
   * subagent. A chat with running work is not retired (ADR 0015): ending its agent would end the work.
   */
  get tasksRunning(): boolean {
    // Only sessions of this chat: work in one it never opened has no row here and no Stop, and would keep
    // the chat alive with nothing to show for it. A subagent's work is in its parent's list.
    for (const [id, tasks] of this.#tasks) if (this.#opened.has(id) && hasRunningTask(tasks)) return true;
    return this.#toSubagents > 0;
  }

  /**
   * Whether a permission question waits for the person, inside a turn or outside one. A background
   * subagent asks after the turn has answered, when the turn state says nothing about it.
   */
  get permissionWaiting(): boolean {
    return this.#desk.busy;
  }

  /** What waits for the person's answer, in one line; `null` for nothing. The oldest when it is more. */
  get waitingQuestion(): string | null {
    const view = this.#desk.first?.view;
    if (view) return questionLine([view.tool, ...view.locations.slice(0, 1)]);
    const [confirmation] = this.confirmations.pending();
    return confirmation ? questionLine([confirmation.action.summary]) : null;
  }

  /** True while a turn is in flight. Stop and the closing window both ask this first. */
  get turnRunning(): boolean {
    return this.#turn !== null;
  }

  /**
   * The session the running turn belongs to, or `null` when none runs (or a new chat has no id yet). Not
   * the session on screen: after a switch the old turn is still being cancelled while the new one shows.
   */
  get turnSessionId(): string | null {
    return this.#turn !== null ? this.#turnSession : null;
  }

  /**
   * True once the gate has been asked anything this window — a real request, or `LOTSMAN_APP_PERMISSION`'s
   * staged one.
   *
   * **A surface needs this and nothing else can give it to the surface.** Whether a question is on
   * screen right now is the dialog's own business, and whether one has *ever* been is the gate's: a
   * staging hook that only checked "is one up now" would fire its fixture in the gap between the
   * dialog closing and the next request arriving, which is exactly the double dialog the desk's queue
   * exists to prevent. Never reset — a question asked in the first turn still counts.
   */
  get permissionAsked(): boolean {
    return this.#askedPermissions;
  }

  /** True once a process exists — during the handshake too, which is exactly when it matters. */
  get agentRunning(): boolean {
    return this.#processAlive;
  }

  /** Whether the running agent holds a reminder it set itself, which would end with it. */
  get remindersSet(): boolean {
    return this.#processAlive && this.#reminders;
  }

  /** The id of the running agent's processes (ADR 0050), or `null` without one that answered. */
  get agentGroup(): string | null {
    return this.#handle?.agentGroup ?? null;
  }

  /**
   * The config row, as decided in `core/config-row.ts`.
   *
   * **The getter a surface asks, next to `agent` and `snapshot`, for the same reason they exist:** the
   * controller holds the agent's last answer, so a surface that rendered its own copy would be a
   * second truth about what the agent offers.
   */
  get configRow(): ConfigRowView {
    const shown = this.#rowSession();
    const { options, unknown } = this.#shownRow();
    return configRowInput({
      options,
      ...(unknown ? { unknown } : {}),
      busy: shown !== null && this.#settling.has(shown),
      error: this.#configError,
      modelPolicy: this.#modelPolicy,
    });
  }

  /**
   * The options the row draws. The agent's own, once it holds the session on screen, with what is still
   * being sent shown as chosen: the row would otherwise jump to the agent's default and back on every
   * reattach. Before that, what this chat last ran on (`waitingRow`), so a pick can be made and wait. A
   * subagent has no row: its settings are its parent's process's.
   */
  #shownRow(): { readonly options: SessionConfigOption[] | null; readonly unknown?: ReadonlySet<string> } {
    const session = this.#session;
    if (session === null) return { options: this.#configOptions ?? this.#cachedForNewChat() };
    const wanted = this.#wanted.get(session.id) ?? {};
    if (this.#agentSession !== session.id) {
      const cached = this.#cachedOptions(session.agent);
      if (cached === null || session.agentChild) return { options: null };
      return waitingRow(cached, wanted, this.#reported.get(session.id));
    }
    const due = this.#due.get(session.id);
    if (this.#configOptions === null || due === undefined) return { options: this.#configOptions };
    const sending = Object.fromEntries([...due.fields.keys()].map((field) => [field, wanted[field]]));
    return { options: withChoices(this.#configOptions, specChoices(this.#configOptions, sending)) };
  }

  /**
   * The free model the next message goes to, also before an agent runs: the warning has to stand there before the
   * first message. The shipped opencode without a login takes a free model by itself, so until it has said what
   * it offers it counts as one.
   */
  #freeModelShown(): string | null {
    // Under limits none is used: the warning would offer to try one.
    if (this.#limits && !freeModelsAllowed(this.#modelPolicy)) return null;
    const { options } = this.#shownRow();
    if (options !== null) return freeModelInUse(options);
    const chat = this.#session ?? this.#pending;
    if (chat === null || this.#session?.agentChild) return null;
    const { id, bundled } = chat.agent
      ? { id: chat.agent.id, bundled: chat.agent.source === 'bundled' }
      : this.#command;
    return bundled && id === OPENCODE_COMMAND.id ? id : null;
  }

  /** The cached options of the agent `pending` starts on, without choices: the ids the row picks were made against. */
  #cachedForPending(pending: { readonly agent?: AgentRef }): SessionConfigOption[] | null {
    return this.#cachedOptions(pending.agent);
  }

  /**
   * A new chat has no agent yet, so its row is what the agent last offered (`config-cache.ts`) with the
   * person's pending choices shown as current. `null` when there is no new chat or nothing was cached.
   */
  #cachedForNewChat(): SessionConfigOption[] | null {
    const pending = this.#pending;
    if (!pending) return null;
    const cached = this.#cachedOptions(pending.agent);
    if (cached === null) return null;
    const chosen = withChoices(cached, mergedChoices(cached, this.#pendingWanted, this.#pendingChoices));
    const start = this.#limits ? allowedStart(chosen, this.#modelPolicy) : null;
    return start ? withChoices(chosen, new Map([[start.id, start.value]])) : chosen;
  }

  /**
   * Under limits: a session that just opened on a model that does not answer here has to move off it before its
   * message is sent. `preferred` is what the card showed, or what the session ran on. Nobody's pick, so it never
   * becomes a wish (ADR 0049). `false`: nothing to do, and the caller waits for nothing, not even a tick.
   */
  #mustMove(sessionId: SessionId, preferred: string | null | undefined): boolean {
    if (!this.#limits || this.#agentSession !== sessionId) return false;
    const start = allowedStart(this.#configBySession.get(sessionId), this.#modelPolicy, preferred);
    if (start !== null) this.#dueOf(sessionId).others.set(start.id, start.value);
    return start !== null;
  }

  /** Send what `#mustMove` queued. Resolves with what the agent did not offer. */
  async #moveToAllowed(sessionId: SessionId): Promise<UnofferedWish[]> {
    const unoffered = await this.#settle(sessionId);
    if (this.#wanted.get(sessionId)?.effort === undefined) return unoffered;
    // The effort levels are this model's now, and it starts on its own default.
    this.#markWanted(sessionId, ['effort']);
    return this.#settle(sessionId);
  }

  /**
   * The slash commands the chat on screen can offer: what its session's agent announced, else what
   * this agent last announced anywhere (`CommandMemory`), since an opened conversation has no agent yet.
   * A command is only ever sent as a prompt, so a list that turns out stale costs a refusal, not a run.
   */
  get commands(): readonly SlashCommand[] {
    const own = this.#session ? this.#commandsBySession.get(this.#session.id) : undefined;
    if (own !== undefined) return own;
    const agent = this.#session?.agent?.id ?? this.#pending?.agent?.id ?? this.#command.id;
    const cwd = this.#session?.cwd ?? this.#pending?.cwd;
    return cwd === undefined ? NO_COMMANDS : this.#commandMemory.recall(agent, cwd);
  }

  /** The config row as last reported, without the per-call projection. For a test that asserts on it. */
  get configOptions(): SessionConfigOption[] | null {
    return this.#configOptions;
  }

  /**
   * Point the window at a stored session. **Starts nothing.**
   *
   * Called by `#open` for every row the person clicks, which is the reason it must stay free of a
   * spawn: opening thirty sessions to look at them is how a window ends up holding thirty processes.
   * The agent binds to a session later, when a prompt asks it to (`#bindAgent`), which is the plan's
   * "selecting a session shows its stored transcript; prompting binds it".
   */
  bind(session: BoundSession | null): void {
    // Before the window points anywhere else: the turn that is running belongs to the chat being left.
    this.#leaveTurn(session?.id ?? null);
    this.confirmations.expireAll('session-ended');
    if (session !== this.#session) this.#stopMove?.abort();
    this.#session = session;
    this.#pending = null;
    void this.#dropMade();
    if (session !== null) sessionOpened(session.id);
    // Opening a chat is a try again, as New chat is: each prompt resolves its session's agent anew.
    this.#forgiveStartFailure();
    // What this controller saved is newer than a record read before it.
    if (session !== null && !this.#wanted.has(session.id)) {
      this.#wanted.set(session.id, cleanWanted(session.wanted) ?? {});
    }
    if (session !== null && !this.#reported.has(session.id)) {
      this.#reported.set(session.id, cleanWanted(session.reported) ?? {});
    }
    // The same rule: a session keeps the servers it had, whatever is on in new ones by now (ADR 0052).
    if (session !== null && !this.#mcpOn.has(session.id)) {
      const names = cleanMcp(session.mcp);
      this.#mcpOn.set(session.id, names === null ? null : new Set(names));
    }
    if (session !== null && !this.#folderNews.has(session.id))
      this.#folderNews.set(session.id, session.folderNews ?? null);
    this.#noteFolder(session, session !== null && !session.agentChild && this.#lacksFolder(session));
    if (session?.supervised) this.#supervised.add(session.id);
    if (session?.unanswered?.length) this.#unanswered.set(session.id, session.unanswered);
    else if (session !== null) this.#unanswered.delete(session.id);
    this.#permissionMode = this.#isSupervised(session?.id ?? null)
      ? 'manual'
      : ((session && this.#modeBySession.get(session.id)) ?? this.#defaultPermissionMode);
    this.#events.onPermissionMode?.(this.#permissionMode, false);
    // **The row follows the agent, and the cache makes coming back possible.** The options on screen
    // are what *the agent* reported about *the session it holds*, so a row over another session's
    // conversation is a control pointing at the wrong thing — and the row is emptied when the window
    // points at anything but that session. The empty half of the rule is the half that is easy to get
    // wrong: emptying it is only honest if coming back can fill it, and `bind(A) → bind(B) → bind(A)`
    // with no prompt between re-binds nothing (the agent still holds A), so the answer comes from
    // `#configBySession`. Never from a re-request: that would be a `session/load` on a click, which is
    // the spawn this method exists to avoid.
    if (session !== null && session.id === this.#rowSession()) {
      this.#configOptions = this.#configBySession.get(session.id) ?? null;
      this.#configError = null;
    } else {
      this.#clearConfigRow();
    }
    this.#emit();
    this.#emitConfig();
    this.#emitMcp();
    this.#emitTasks();
    this.#emitUsage();
    this.#emitCommands();
  }

  /**
   * Point the window at a conversation that does not exist yet. **Starts nothing, like `bind`.**
   *
   * The first `prompt()` starts the agent, sends `session/new` for `cwd`, writes the record and only
   * then sends the prompt — so a window nobody types in never owns a process. A start that failed
   * (a bad command, a missing login) is forgiven here: this is the "try again" the person asked for, and
   * the old failure would otherwise disable Send for the rest of the window. A `model` refusal is not
   * (the agent answered, and its dialog has its own button), and neither is an agent that exited.
   */
  startConversation(cwd: string, agent?: NewChatRef): void {
    // A running turn is stopped the way the Stop button stops it, before the pane is emptied.
    this.#leaveTurn(null);
    this.confirmations.expireAll('session-ended');
    this.#stopMove?.abort();
    this.#session = null;
    this.#pending = { pending: true, cwd, ...(agent ? { agent } : {}) };
    void this.#dropMade();
    this.#pendingChoices = new Map();
    this.#pendingWanted = {};
    this.#permissionMode = this.#defaultPermissionMode;
    this.#events.onPermissionMode?.(this.#permissionMode, false);
    this.#clearConfigRow();
    const failed = this.#attachment;
    if (failed.status === 'gone') {
      // The agent exited, so its handle is dead: retire it, and the next prompt starts a fresh agent.
      // Without this the dead handle would be reused and the composer's "Press New chat" would be a lie.
      this.#retireAfterPrevious();
      this.#attachment = { status: 'none' };
    } else {
      this.#forgiveStartFailure();
    }
    this.#mcpOnPending = this.#mcpDefaults;
    this.#state = transition(this.#state, { kind: 'chat-reset' });
    this.#compaction = null;
    this.#emit();
    this.#emitConfig();
    this.#emitMcp();
    this.#emitTasks();
    this.#emitUsage();
    this.#emitCommands();
  }

  /**
   * Drop a failed start so Send works again. A start failure (a missing program, a login trap) belongs to
   * the agent one session needed, and its cause is fixed outside the window: kept, it disabled Send for
   * every other session and for the retry after the fix. A `model`, `quota` or `rate-limit` refusal stays,
   * because the agent answered and the composer already lets the person send again.
   */
  #forgiveStartFailure(): void {
    const failed = this.#attachment;
    if (
      failed.status !== 'failed' ||
      failed.kind === 'model' ||
      failed.kind === 'quota' ||
      failed.kind === 'rate-limit'
    )
      return;
    this.#attachment = this.#handle ? { status: 'attached', name: this.#agentName } : { status: 'none' };
  }

  /**
   * Name the agent the waiting new chat starts on, before its first prompt. Does nothing once the
   * conversation has a session: an existing chat keeps the agent that holds its history.
   */
  chooseNewChatAgent(agent: NewChatRef | null): void {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = {
      pending: true,
      cwd: pending.cwd,
      ...(agent ? { agent } : {}),
      ...(pending.supervised ? { supervised: true } : {}),
      ...(pending.own ? { own: pending.own } : {}),
    };
    // Another agent offers other options, so a choice made for the first one means nothing here.
    this.#pendingChoices = new Map();
    this.#pendingWanted = {};
    this.#emitConfig();
    this.#emitMcp();
    this.#emitCommands();
  }

  /**
   * The model and effort the waiting new chat should start on, by value id — what New chat remembered
   * for this agent, or a start's `NewSessionSpec`. Replaces earlier wishes and drops row picks, so the
   * card shows exactly this. Sent after `session/new` only as far as the agent offers it; the rest is
   * said in the row's caption, never silently replaced. Does nothing once the chat has a session.
   */
  chooseNewChatOptions(wanted: WantedOptions): void {
    if (!this.#pending) return;
    this.#pendingWanted = { ...wanted };
    this.#pendingChoices = new Map();
    this.#emitConfig();
  }

  /**
   * The MCP servers the waiting new chat starts with, by name: exactly these, not the defaults. For a start's
   * spec and a session started over (ADR 0052). Does nothing once the chat has a session.
   */
  chooseNewChatServers(names: readonly string[]): void {
    if (!this.#pending || this.#limits) return;
    this.#mcpOnPending = new Set(names);
    this.#emitMcp();
  }

  /**
   * The model and effort the last new chat of this controller started with, as the person chose them
   * (a remembered wish or a pick on the card) and the agent offered them. Empty for options the agent
   * chose itself: those are its default, and remembering them would pin a default the agent may change.
   */
  get startedWith(): WantedOptions {
    return this.#startedWith;
  }

  /**
   * Make the waiting new chat a supervised one (`supervised.ts`). There is no way back, for it or for its
   * session. Throws when there is no such chat, so that a caller never takes silence for a yes.
   */
  superviseNewChat(): void {
    const pending = this.#pending;
    if (!pending) throw new Error('there is no new chat to supervise');
    this.#pending = { ...pending, supervised: true };
    // A mode picked before this would still be sent.
    this.#pendingChoices = new Map();
    // The defaults name the person's servers, and this chat has others.
    this.#mcpOnPending = null;
    this.#permissionMode = 'manual';
    this.#events.onPermissionMode?.('manual', false);
    this.#emitMcp();
  }

  /** `null` is the conversation that has no session yet. */
  #isSupervised(sessionId: SessionId | null): boolean {
    return sessionId === null ? this.#pending?.supervised === true : this.#supervised.has(sessionId);
  }

  /** The same for a question: also of a session this controller cannot place, asked while it runs a supervised one. */
  #supervisedNow(asking: SessionId | null): boolean {
    return [asking, this.#agentSession].some((id) => id !== null && this.#supervised.has(id));
  }

  #agentIdOf(session: BoundSession): string {
    return this.#handleCommand?.id ?? session.agent?.id ?? this.#command.id;
  }

  /** A mode that answers by itself is not for a supervised chat: the row shows Manual again. */
  #staysManual(mode: PermissionMode): boolean {
    if (mode === 'manual' || !this.#isSupervised(this.#session?.id ?? null)) return false;
    this.#configError = SUPERVISED_NOTE();
    this.#emitConfig();
    this.#events.onPermissionMode?.('manual', false);
    return true;
  }

  /**
   * The agent's own mode is the one that asks, or no prompt goes out. Before every prompt: the agent may have
   * left it since the last one.
   */
  async #holdMode(handle: AgentClientHandle, sessionId: SessionId, agentId: string): Promise<void> {
    const controls = (): ConfigControl[] =>
      projectConfigOptions(this.#configBySession.get(sessionId) ?? null);
    const due = modeToSet(agentId, controls());
    if (!due) return;
    if (due === 'unknown') throw new Error(NOT_ASKING());
    await this.#sendConfig(sessionId, handle, due.control, due.value, false);
    if (modeToSet(agentId, controls())) throw new Error(NOT_ASKING());
  }

  /** Name the folder the waiting new chat runs in. An existing chat keeps the folder it was made in. */
  chooseNewChatFolder(cwd: string): void {
    const pending = this.#pending;
    if (!pending) return;
    // The wish for a worktree was about the repository of the folder before.
    const { own: _own, ...rest } = pending;
    this.#pending = { ...rest, cwd };
    // The folder decides which servers the agent's own files name.
    this.#emitMcp();
  }

  /**
   * The waiting new chat gets a worktree of its own, made with its first message (ADR 0060); `null`: it runs in
   * the chosen folder itself. Throws where none can be made, so that nobody takes silence for a yes. Answers with
   * the wish as it was understood: a host from before `from` and `common` drops them.
   */
  chooseNewChatOwnFolder(wish: OwnFolderWish | null): OwnFolderWish | null {
    const pending = this.#pending;
    if (!pending) return null;
    if (wish !== null && !this.#makeOwnFolder) throw new OwnFolderError({ why: 'unable' });
    const { own: _own, ...rest } = pending;
    const kept = wish && {
      branch: wish.branch,
      ...(wish.from === undefined ? {} : { from: wish.from }),
      ...(wish.common === undefined ? {} : { common: wish.common }),
    };
    this.#pending = { ...rest, ...(kept === null ? {} : { own: kept }) };
    return kept;
  }

  /** The worktree for `pending`: the one of a start that failed after it was made, or a new one. */
  async #ownFolderFor(pending: PendingConversation, wish: OwnFolderWish): Promise<MadeFolder> {
    const left = this.#made;
    if (
      left &&
      left.cwd === pending.cwd &&
      left.wish.branch === wish.branch &&
      left.wish.from === wish.from &&
      !this.#folderGone(left.folder.cwd)
    )
      return left.folder;
    // First, because the new one may get the same branch name.
    await this.#dropMade();
    if (!this.#makeOwnFolder) throw new OwnFolderError({ why: 'unable' });
    const making = new AbortController();
    this.#makingFolder = making;
    if (this.#cancelRequested) making.abort();
    this.#emit();
    try {
      const folder = await this.#makeOwnFolder(pending.cwd, wish, making.signal);
      this.#made = { cwd: pending.cwd, wish, folder };
      return folder;
    } finally {
      this.#makingFolder = null;
      this.#emit();
    }
  }

  /**
   * The person's setup command in a new worktree, before the agent starts there. Over when it is, or when somebody
   * does not want to wait; then it goes on beside the chat. One that a try before this has brought to its end is not
   * run again.
   */
  async #setUp(folder: ReturnedFolder): Promise<void> {
    const { setup } = folder;
    if (!setup) return;
    const before = this.#setup;
    if (before?.folder === folder) {
      if (before.stop.signal.aborted) await before.ended;
      else return;
    }
    const stop = new AbortController();
    let now = (): void => undefined;
    const skipped = new Promise<void>((resolve) => (now = resolve));
    const running: RunningSetup = {
      folder,
      stop,
      now,
      ended: setup.run(stop.signal),
      end: null,
      waiting: true,
    };
    this.#setup = running;
    const over = running.ended.then((end) => void (running.end = end));
    this.#emit();
    await Promise.race([over, skipped]);
    running.waiting = false;
    this.#emit();
  }

  /** Do not wait for the setup command: it goes on, the first message goes out, and the agent is told. */
  startNow(): void {
    this.#setup?.now();
  }

  #newsOf(folder: ReturnedFolder): FolderNews {
    const { news, setup } = folder;
    const running = this.#setup?.folder === folder ? this.#setup : null;
    return setup && running && (news.how === 'own' || news.how === 'back' || news.how === 'again')
      ? { ...news, setup: setupNote(setup.command, running.end, setup.log) }
      : news;
  }

  /** What the chat says of its new folder, and what its agent is told of the setup, now or once it is over. */
  #tellOfFolder(session: BoundSession, folder: ReturnedFolder, ranFor: ReturnedFolder = folder): void {
    const { setup } = folder;
    const running = this.#setup?.folder === ranFor ? this.#setup : null;
    if (running) this.#setup = null;
    const say = (lines: readonly FolderLine[]): void => this.#sayOfFolder(session.id, lines);
    say([...(folder.lines ?? []), ...(setup && running?.end ? [setupLine(setup.command, running.end)] : [])]);
    if (!setup || !running || running.end !== null) return;
    this.#stopSetup.set(session.id, running.stop);
    void running.ended.then((end) => {
      this.#stopSetup.delete(session.id);
      say([setupLine(setup.command, end)]);
      if (folder.news.how !== 'own' && folder.news.how !== 'back') return;
      const news = { ...folder.news, setup: setupNote(setup.command, end, setup.log) };
      this.#folderNews.set(session.id, news);
      this.#saveFolder(session.id, session.cwd, news);
    });
  }

  #sayOfFolder(sessionId: SessionId, lines: readonly FolderLine[]): void {
    if (lines.length > 0)
      this.#record(
        sessionId,
        lines.map((line) => this.#folderEntry(sessionId, line)),
      );
  }

  #folderEntry(sessionId: SessionId, { title, detail, severity }: FolderLine): TranscriptEntry {
    const notice = { title, ...(detail ? { detail } : {}), ...(severity ? { severity } : {}) };
    return { kind: 'system', text: title, at: this.#now(), sessionId, notice };
  }

  /** The worktree no chat came about for. One that a start is using right now is that start's to give back. */
  async #dropMade(): Promise<void> {
    const made = this.#made;
    this.#made = null;
    if (made && made.folder !== this.#startingIn) await made.folder.discard();
  }

  /**
   * Put the next prompt on a fresh agent process, for after a login.
   *
   * The agent reads its credentials at start, so a login made in the meantime is invisible to the process
   * that is running — measured as the reason the window restarts it. Only between turns: a turn in flight
   * is left alone and the call is a no-op, because ending the process under it would be the cancel nobody
   * asked for. A failure (an `auth` trap, a refusal) is forgiven, since the cause is what the person just
   * fixed; the conversation the window points at stays, and the next prompt binds it again.
   *
   * `stop` is the person's word that a running turn may end (*Restart Agent* in a row's menu, #433): it is
   * cancelled first and gets the grace time a close gives it. Whoever asks has said what gets lost.
   *
   * `loginOf` names the agent that was signed in or out: its limits may be another account's.
   */
  async restartAgent(
    options: {
      readonly reattach?: boolean;
      readonly keepLimits?: boolean;
      readonly loginOf?: string;
      readonly stop?: boolean;
    } = {},
  ): Promise<boolean> {
    // Before the turn check, and by name: a login counts also while a turn runs or no agent does.
    if (options.loginOf !== undefined) {
      this.#limitMemory.forget(options.loginOf);
      if (this.#limits)
        this.#offeredBeforeLogin.set(
          options.loginOf,
          JSON.stringify(this.#configCache?.read(options.loginOf) ?? null),
        );
    }
    if (this.#rewinding || this.#changingAccount || this.#changingFolder) return false;
    if (this.#turn && !options.stop) return false;
    if (options.stop) await this.#stopAndRetire();
    // With `stop`, a message that waited may have begun its turn by now: that turn starts the agent.
    if (!this.#turn) this.#setAttachment({ status: 'none' });
    // A login may be another account's; an agent that is only loaded again, or rests, keeps its own limits.
    if (!options.reattach && !options.keepLimits) this.#forgetLimits();
    if (!options.stop) await this.#retireAfterPrevious();
    this.#emit();
    if (options.reattach && this.#session && !this.#turn) await this.#reattachNow(this.#session);
    return true;
  }

  /**
   * Cancel, wait for the turn, then end the agent, in the order of `shutdown`. Recorded in `#retiring` from
   * the start: a message that waited behind the turn goes out the moment it ends, and must reach the new
   * process and not the one that is leaving.
   */
  async #stopAndRetire(): Promise<void> {
    const turn = this.#turn;
    const previous = this.#retiring;
    const retiring = (async () => {
      await previous;
      this.stop();
      if (turn) await Promise.race([turn, this.#after(this.#closeGraceMs)]);
      // A background subagent's question waits outside a turn, and goes with the process that asked.
      if (this.#desk.busy) this.#failClosed('turn-cancelled');
      this.#endedTurn = turn !== null && this.#turn === turn;
      await this.#retire();
    })();
    this.#retiring = retiring;
    await retiring;
    if (this.#retiring === retiring) this.#retiring = null;
    // One that did not answer the cancel ends with its process.
    if (turn && this.#turn === turn) await turn;
    this.#endedTurn = false;
  }

  /**
   * Start the agent and load the bound session now rather than on the next prompt, so its options (the
   * model list) are there to pick from at once (issue #433: a restart for a newer adapter). A failure is a
   * notice only, and the next prompt tries again the usual way, with its usual failure handling.
   */
  async #reattachNow(session: BoundSession): Promise<void> {
    try {
      await this.#attach(session);
    } catch (error) {
      this.#setAttachment({ status: 'none' });
      this.#events.onNotice?.(
        `could not start the agent again: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Start the agent if it is not running and have it load `session`. Nothing while a turn runs. */
  async #attach(session: BoundSession): Promise<void> {
    if (session.agentChild) throw new Error(`session ${session.id} belongs to its parent's agent`);
    this.#checkFolder(session);
    const resolve = session.agent ? this.#resolveAgent : undefined;
    const handle = await this.#connect(resolve ? await this.#commandFor(session, resolve) : this.#command);
    if (this.#turn || this.#session?.id !== session.id) return;
    await this.#bindAgent(handle, session);
  }

  /**
   * Start the agent and have it load the open session, so that the next prompt need not wait for it: a
   * conversation begins, and its first words are about to come (ADR 0069). Nothing is sent to a model.
   *
   * **It says nothing when it fails**: the prompt tries again and tells why. So it does not touch a failure
   * that is on screen either, nor an agent that was ended because memory ran out, nor a folder that still has
   * to be made or set up: all that belongs to a message.
   */
  async warmUp(): Promise<void> {
    const before = this.#attachment;
    if (this.#turn || this.#attaching || this.#movingSession || this.#rewinding) return;
    if (before.status === 'failed' || (before.status === 'gone' && before.forMemory)) return;
    const session = this.#session;
    const pending = this.#pending;
    const work = session
      ? this.#agentSession === session.id || session.agentChild || this.#returned.has(session.id)
        ? null
        : this.#attach(session)
      : pending && !pending.own
        ? this.#connectFor(pending)
        : null;
    if (!work) return;
    this.#attaching = work;
    try {
      await work;
    } catch {
      if (this.#attachment.status === 'attaching') this.#setAttachment(before);
    } finally {
      if (this.#attaching === work) this.#attaching = null;
    }
  }

  /** Once nobody starts the agent or loads the session any more, however that ended. */
  async #attached(): Promise<void> {
    while (this.#attaching !== null) await this.#attaching.catch(() => undefined);
  }

  /** The process a new chat will talk to; `session/new` waits for its first message. */
  async #connectFor(pending: PendingConversation): Promise<void> {
    if (this.#folderGone(pending.cwd)) return;
    const resolve = pending.agent ? this.#resolveAgent : undefined;
    const at = { id: '', cwd: pending.cwd, ...(pending.agent ? { agent: pending.agent } : {}) };
    await this.#connect(resolve ? await this.#commandFor(at, resolve) : this.#command);
  }

  // ─── rewind (ADR 0044) ─────────────────────────────────────────────────────────────────────

  /**
   * The messages the open session can go back to, oldest first. Empty while its agent is not running or
   * has another session loaded: only the agent knows. `prepareRewind` starts it.
   */
  rewindPoints(): readonly RewindPoint[] {
    const session = this.#session;
    if (!session || !this.#handle || !this.#history || this.#agentSession !== session.id) return [];
    return rewindPoints(this.#history.read(session.id), this.#handle.client.userMessages(session.id));
  }

  /** `rewindPoints`, with the agent started and the session loaded first when needed. */
  async prepareRewind(): Promise<readonly RewindPoint[]> {
    if (this.#movingSession) await this.#movingSession;
    await this.#attached();
    if (this.#session && this.#agentSession !== this.#session.id && !this.#turn) {
      const work = this.#attach(this.#session);
      this.#attaching = work;
      try {
        await work;
      } catch (error) {
        // The caller says why. The chat is as before: the next message tries again.
        this.#setAttachment({ status: 'none' });
        throw error;
      } finally {
        if (this.#attaching === work) this.#attaching = null;
      }
    }
    return this.rewindPoints();
  }

  /**
   * What the open session can go back to, for a menu. With `start` the agent is started first when it does
   * not run; without, nothing is started and `loaded` says whether anybody knows. Plain values: a viewer
   * in another process asks for it too.
   */
  async rewindTargets(start = false): Promise<RewindTargets> {
    if (start) await this.prepareRewind();
    const session = this.#session;
    const client = this.#handle?.client;
    if (!this.#history) return { loaded: true, offered: false, points: [] };
    if (!session || !client || this.#agentSession !== session.id)
      return { loaded: false, offered: false, points: [] };
    return {
      loaded: true,
      offered: client.userMessages(session.id).some((message) => message.cursorId !== null),
      points: this.rewindPoints(),
    };
  }

  /**
   * Go back to before the message of `cursorId`: the agent forgets it and everything after it, and the
   * stored transcript loses the same lines (kept aside, `SessionStore.truncate`). The next prompt goes on
   * from there. Only this session: another one it started is its own process and keeps running.
   *
   * A running turn is stopped by the agent as part of it, background work too. An agent that cannot do
   * that refuses, and `RewindRefusedError` says what runs. **The agent goes first**: a transcript cut for
   * a rewind that was then refused would have lost lines the agent still answers from.
   */
  async rewind(cursorId: string): Promise<RewindResult> {
    if (this.#rewinding) throw new RewindRefusedError('busy', _('The chat is already being reset.'));
    if (this.#changingAccount)
      throw new RewindRefusedError('busy', _('The chat is on its way to another account.'));
    if (this.#changingFolder)
      throw new RewindRefusedError('busy', _('The chat is on its way to another folder.'));
    this.#rewinding = true;
    this.#emit();
    try {
      return await this.#rewindNow(cursorId);
    } finally {
      this.#rewinding = false;
      this.#emit();
    }
  }

  async #rewindNow(cursorId: string): Promise<RewindResult> {
    const session = this.#session;
    const history = this.#history;
    if (!session || !history) throw new Error('no stored session is open, so there is nothing to rewind');
    // Between Send and the prompt going out there is a message the agent knows nothing of yet.
    if (this.#turn && !this.#promptSent)
      throw new RewindRefusedError('starting', _('The message is still being sent. Try again in a moment.'));
    const points = await this.prepareRewind();
    const point = points.find((candidate) => candidate.cursorId === cursorId);
    const client = this.#handle?.client;
    if (!point || !client || this.#session?.id !== session.id)
      throw new RewindRefusedError('unavailable', _('The agent cannot go back to this message.'));
    // An open question belongs to work that is about to go. Unanswered, it would hold up the stop. An
    // agent that refuses instead of stopping leaves the work, so the question stays open too.
    if (this.permissionWaiting && (await client.rewindStopsWork())) this.#failClosed('turn-cancelled');
    await this.#askToRewind(client, session, cursorId);
    // What the dropped turns proposed must not run on a later yes. Again after the wait, as the turn
    // that is stopping can still propose something.
    this.confirmations.expireScope(WINDOW_SCOPE, 'turn-cancelled');
    // The stopped turn has answered by now; its last lines are recorded before they are cut.
    if (this.#turn) await Promise.race([this.#turn, this.#after(this.#closeGraceMs)]);
    this.confirmations.expireScope(WINDOW_SCOPE, 'turn-cancelled');
    try {
      history.cut(session.id, point, this.#now());
    } catch (error) {
      throw new Error(
        fmt(_('The agent went back, but the stored transcript could not be shortened: {reason}'), {
          reason: describe(error),
        }),
        { cause: error },
      );
    }
    this.#forgetSteered(session.id, point.at);
    // Said about turns that are gone.
    this.#limitNotices.delete(session.id);
    if (this.#session?.id === session.id) {
      this.#compaction = null;
      this.#forgetRefusal();
    }
    // Lines that still waited to be written, and the causes told so far, belong to the dropped turns.
    this.#heldNotes.delete(session.id);
    this.#writing.delete(session.id);
    this.#woke.delete(session.id);
    this.#forgetTasks(session.id);
    if (this.#usage?.sessionId === session.id) {
      this.#usage = { sessionId: session.id, usage: NO_SESSION_USAGE };
      this.#emitUsage();
    }
    const modelNotRestored = !(await this.#restoreModel(session.id, point.model));
    const result: RewindResult = { point, model: this.#modelInUse()?.currentValue ?? null, modelNotRestored };
    this.#events.onRewound?.(session.id, result);
    this.#emit();
    return result;
  }

  /**
   * What was added to a turn at or after `from` went with it: nothing of it can be sent again, and no
   * claim to repeat it counts. A message whose answer is still out is told apart by `#cuts` in `steer`.
   */
  #forgetSteered(sessionId: SessionId, from: string): void {
    this.#cuts.set(sessionId, (this.#cuts.get(sessionId) ?? 0) + 1);
    for (const messages of [this.#unread, this.#steered]) {
      for (const [id, message] of messages) {
        if (message.sessionId !== sessionId || message.at < from) continue;
        messages.delete(id);
        this.#steerWaits.refused(id);
      }
    }
    this.#lost = this.#lost.filter((id) => this.#unread.has(id));
  }

  async #askToRewind(client: AcpClient, session: BoundSession, cursorId: string): Promise<void> {
    const sessionId = session.id;
    let reason: string;
    try {
      const outcome = await client.rewind(sessionId, cursorId);
      if (outcome.rewound) return;
      reason = outcome.reason;
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      // The agent may have closed the session over it ("Load the session again") and does not say so in
      // a way to rely on. So it is loaded again: at once, or by the next prompt while a turn still ends.
      if (error.code === ERROR_CODES.INTERNAL_ERROR && this.#agentSession === sessionId) {
        this.#agentSession = null;
        if (this.#session?.id === sessionId) await this.#reattachNow(session);
      }
      throw new RewindRefusedError('refused', describe(error));
    }
    const running = (this.#tasks.get(sessionId) ?? [])
      .filter((task) => !isTaskOver(task.state))
      .map((task) => task.title);
    const sentence =
      reason === 'busy' || reason === 'backgroundWork'
        ? _('The agent cannot go back while it is working. Stop the work or wait for it, then try again.')
        : fmt(_('The agent did not go back: {reason}'), { reason });
    throw new RewindRefusedError(
      reason,
      running.length === 0
        ? sentence
        : `${sentence} ${fmt(_('Still running: {names}'), { names: running.join(', ') })}`,
      running,
    );
  }

  /** The agent's model option as it last reported it. */
  #modelInUse(): Extract<ConfigControl, { kind: 'select' }> | null {
    const control = projectConfigOptions(this.#configOptions).find(
      (candidate) => candidate.category === MODEL_CATEGORY,
    );
    return control?.kind === 'select' ? control : null;
  }

  /**
   * Take back a fallback: the agent keeps the model of the dropped turns, so a chat that fell back to a
   * weaker model would stay on it. **Only when the agent was seen to move the model itself.** Any other
   * difference may be the person's own pick, made here before a restart or in another window, and that is
   * left alone. `sentTo` is the model of the message: one sent after the fallback stays on that model.
   * `false`: the model to return to is not in use afterwards.
   */
  async #restoreModel(sessionId: SessionId, sentTo: string | null): Promise<boolean> {
    // A set in the air may be the person's pick of another model.
    await this.#settling.get(sessionId)?.done;
    const control = this.#modelInUse();
    const fallback = this.#fallbacks.get(sessionId);
    if (!fallback || control === null || control.currentValue !== fallback.to) return true;
    if (sentTo === null || sentTo === fallback.to) return true;
    // Fallen twice: a message sent in between was sent to the first substitute.
    const wanted = fallback.from.includes(sentTo) ? sentTo : fallback.from[0]!;
    if (this.#agentSession !== sessionId) return false;
    // Not the person's pick, so it is sent but never becomes a wish (ADR 0049).
    this.#dueOf(sessionId).others.set(control.id, wanted);
    await this.#settle(sessionId);
    if (this.#modelInUse()?.currentValue !== wanted) return false;
    this.#fallbacks.delete(sessionId);
    // The effort levels are this model's now, and it starts on its own default.
    if (this.#wanted.get(sessionId)?.effort !== undefined) {
      this.#markWanted(sessionId, ['effort']);
      await this.#settle(sessionId);
    }
    return true;
  }

  /** The agent changed the model from `before` while it worked, and not on a `/model` of the person's. */
  #noteFallback(before: string | null): void {
    const sessionId = this.#agentSession;
    const now = this.#modelInUse()?.currentValue ?? null;
    if (sessionId === null || before === null || now === null || now === before) return;
    if (this.#turnFeed === null || this.#turnSession !== sessionId || this.#rewinding) return;
    if (/^\/model(\s|$)/.test(this.#turnText)) {
      this.#fallbacks.delete(sessionId);
      // The person's own pick, typed instead of clicked.
      this.#rewant(sessionId, 'model', isAgentDefault(now) ? undefined : now);
      return;
    }
    const earlier = this.#fallbacks.get(sessionId);
    const from = earlier?.to === before ? earlier.from : [];
    this.#fallbacks.set(sessionId, { from: [...from, before], to: now });
  }

  /** Empty the row. A set in flight goes on: it belongs to its session, not to the row (`#settling`). */
  #clearConfigRow(): void {
    this.#configOptions = null;
    this.#configError = null;
  }

  /**
   * Moving the window away from the chat a turn belongs to stops that turn — through `stop()`, so the
   * cancel goes out and an open permission settles `cancelled` — and the answer it streams until it
   * settles stays in its own record (`#record`). The decision is `leavesRunningTurn`.
   *
   * **A person who is looking at another chat must not be left with a turn running behind it.** It would
   * keep the composer on Stop for a chat they are no longer in, and the old answer would stream into the
   * new pane.
   */
  #leaveTurn(target: SessionId | null): void {
    if (!leavesRunningTurn(this.#turn !== null, this.#turnSession, target)) return;
    this.#leaving = true;
    if (!this.#cancelRequested) this.stop();
  }

  /** How this controller's own cancel is told apart when the turn settles. See `CancelledBy`. */
  #cancelKind(): CancelledBy {
    return this.#leaving ? 'left' : 'window';
  }

  /**
   * Re-announce the current state without changing anything.
   *
   * **A caller needs this exactly once: after its own widgets exist.** The constructor deliberately does
   * not emit (see there), so a surface that builds its widgets from `snapshot` has to ask for the first
   * render explicitly — and asking is safer than being called into, because the widgets are already built
   * by then. Every later change emits on its own, because every later change is an event.
   */
  refresh(): void {
    this.#emit();
  }

  /**
   * Record a line the host wrote into the conversation on screen, and draw it.
   *
   * Goes through the same `#record` as the agent's lines — persisted first, then drawn — so a host
   * line sits in the transcript in the order it happened and survives a resume. **Throws when there
   * is no session yet**: a new conversation has no record until its first prompt answers, and a line
   * drawn but filed nowhere would vanish on the next resume, which is the silent loss a host most
   * needs to hear about. For the same reason it **throws when the host configured no `append`**: the
   * default is a no-op, and a no-op would draw a line that is gone on the next resume. Also throws for an
   * empty `type` or `text`, which no surface could show, and for `data` that is over the input cap or is
   * not JSON all the way down (a function, `undefined` member, `Map`, `BigInt`, a cycle), because the
   * store would write something other than what the host handed over.
   */
  appendHostEntry(input: { type: string; text: string; data?: unknown; icon?: string }): TranscriptEntry {
    if (typeof input.type !== 'string' || input.type === '') throw new Error('a host entry needs a type');
    if (typeof input.text !== 'string' || input.text.trim() === '')
      throw new Error('a host entry needs a text');
    if (input.icon !== undefined && typeof input.icon !== 'string')
      throw new Error('a host entry icon is a name');
    if (input.data !== undefined && !isJsonValue(input.data))
      throw new Error('host entry data must be JSON: no functions, undefined, Map, BigInt or cycles');
    if (input.data !== undefined && !fitsInputCap(input.data))
      throw new Error('host entry data is too large to store');
    if (!this.#persists) {
      throw new Error('no appendTurns was configured, so a host entry could not be stored');
    }
    const session = this.#session;
    if (!session) {
      throw new Error(
        'no session to record a host entry in: a new conversation is filed after its first prompt is answered',
      );
    }
    const host: HostRecord = { type: input.type };
    if (input.data !== undefined) host.data = input.data;
    if (input.icon) host.icon = input.icon;
    const entry: TranscriptEntry = {
      kind: 'host',
      text: input.text,
      at: this.#now(),
      sessionId: session.id,
      host,
    };
    this.#record(session.id, [entry]);
    return entry;
  }

  /**
   * Put an outward action to the person in the window, and run `run` only on an explicit yes.
   *
   * The card is a host line in the transcript (`type: 'confirmation'`), so it is stored with the
   * session and drawn in order; the widget keeps it live while it is pending. Fails closed: with no
   * session to record the line in, the question could not be seen, so nothing runs.
   */
  confirm<T>(action: ConfirmationAction, run: () => T | Promise<T>): Promise<ConfirmedRun<T>> {
    return confirmThen(
      this.confirmations,
      WINDOW_SCOPE,
      action,
      run,
      (confirmation) => {
        this.appendHostEntry({
          type: CONFIRMATION_HOST_TYPE,
          text: action.summary,
          data: { id: confirmation.id, action: { ...action, details: [...action.details] } },
          icon: 'dialog-warning-symbolic',
        });
      },
      { supersede: false },
    );
  }

  /**
   * Send a prompt and run one turn.
   *
   * **The person's own words are recorded before anything is sent.** The prompt is appended to the
   * store and handed to the surface first, so the message is on screen while the handshake is still
   * running; a prompt that appeared only after `session/prompt` was accepted would look lost for the
   * seconds a cold agent takes to answer `initialize`.
   *
   * Resolves when the turn has settled. The window's `onSend` is a callback and ignores the promise;
   * `stop()` and `shutdown()` are what wait on it. Rejects with `RewindInProgressError` while the
   * conversation is being reset (`AgentSnapshot.rewinding`): nothing was recorded or sent.
   *
   * `note` is context for this one message, sent in front of it and never recorded or shown: how
   * the message came about (dictated), where `turnContext` is what holds for every turn.
   *
   * `again`: the ids (`steer`) of the messages this one repeats. They are in the transcript already, added
   * to a turn that ended before the agent read them (ADR 0037), so the record gets a line that says it was
   * sent again, not a second copy. The caller only claims that, and may be a device: unless this session
   * left those very messages unread, the message is recorded in full. A prompt the record does not show must not exist.
   *
   * `earlier`: messages of this session that never reached the agent, by the `at` of their lines, which go
   * out in front of this one as one turn (`delivery.ts`). `text` may be empty then. Their words come from the
   * record, never from the caller, and only undelivered ones are taken. `images` has their pictures first; with
   * fewer than they had, none of them is taken.
   *
   * `answers`: `text` answers this fragment (ADR 0065), and its line says so. Rejects with `FragmentAnsweredError`
   * when that one is answered: nothing was recorded or sent. Any other claim that is not true is left out.
   */
  async prompt(
    text: string,
    images: readonly PromptImage[] = [],
    note: string | null = null,
    again: readonly string[] = [],
    earlier: readonly string[] = [],
    answers: FragmentAnswer | null = null,
  ): Promise<void> {
    if (this.#movingSession) await this.#movingSession;
    // Refused, not kept for later: it was written for the conversation that is going, and by the time the
    // rewind has ended another session may be open. The caller still has the text.
    if (this.#rewinding) throw new RewindInProgressError();
    if (this.#session?.agentChild)
      throw new Error(`session ${this.#session.id} belongs to its parent's agent`);
    // Whatever was waiting for a yes was asked about a situation the person has just left.
    this.confirmations.expireScope(WINDOW_SCOPE, 'new-message');
    // Exclusive by construction (`bind` clears the one, `startConversation` the other).
    const target = this.#session ?? this.#pending;
    const own = text.trim();
    const answer =
      target && !('pending' in target) && again.length === 0
        ? this.checkAnswer(answers, own, target.id)
        : null;
    const taken = target && !('pending' in target) ? this.#earlier(target.id, earlier, own, images) : [];
    const earlierImages = taken.reduce((sum, one) => sum + one.pictures, 0);
    const ownImages = images.slice(earlierImages);
    const body = [...taken.map((one) => one.text), own].filter((part) => part !== '').join('\n\n');
    // Also the answer to "why did nothing happen when I pressed Send": there is no session to prompt, and
    // `composerView` has already disabled the button and said so on screen. Not throwing here is what
    // keeps that a dead button rather than a dead button *and* a stack trace nobody can see.
    if (!target || (body === '' && images.length === 0)) return;
    // The composer shows Stop while a turn runs, so this should be unreachable — and a second turn on
    // one session id would have the agent interleaving two answers into one transcript.
    if (this.#turn) return;
    this.#turnImages = images;
    this.#turnText = own === '' && ownImages.length === 0 ? body : own;
    this.#turnNote = note;
    this.#turnEarlier = taken;
    this.#turnEarlierImages = earlierImages;
    const previews = ownImages.length > 0 ? { images: previewsOf(ownImages) } : {};

    this.#cancelRequested = false;
    this.#leaving = false;
    this.#turnFailed = false;
    this.#lost = [];
    // An agent that exited mid-turn left its session behind (issue #274): this prompt starts a fresh
    // process, which `#runTurn` reattaches to the session (`session/load`, else `session/resume`).
    if (this.#attachment.status === 'gone') this.#attachment = { status: 'none' };
    // A refusal is the answer to its own turn: this one may reach another model, or the limit has ended.
    this.#forgetRefusal();
    // A failed compaction was about the last turn; `/compact` is one from its first moment.
    this.#compaction = isCompactCommand(body) ? COMPACTION_RUNNING : null;
    if (!('pending' in target)) {
      this.#flushNotes(target.id);
      this.#turnSession = target.id;
      this.#markUnanswered(target.id, taken);
      const before = taken.map((one) => one.at);
      const repeated = taken.length === 0 ? this.#sentAgain(target.id, again, body, images) : null;
      const at = this.#now();
      if (repeated !== null) {
        this.#turnLines = repeated;
        this.#record(target.id, [{ kind: 'system', text: SENT_AGAIN_LINE, at, sessionId: target.id }]);
      } else if (own === '' && ownImages.length === 0) this.#turnLines = before;
      else {
        this.#turnLines = [...before, at];
        this.#record(target.id, [
          {
            kind: 'user',
            text: own,
            at,
            sessionId: target.id,
            prompt: true,
            ...previews,
            ...(answer ? { answers: answer } : {}),
          },
        ]);
      }
    } else {
      this.#turnLines = [];
      // **Drawn now, written when the session exists.** There is no id to file the line under until
      // `session/new` answers, and the person must not watch an empty pane through a cold handshake.
      // `#startConversation` appends the same line to the new record.
      this.#pendingAt = this.#now();
      this.#events.onEntries([{ kind: 'user', text: body, at: this.#pendingAt, prompt: true, ...previews }]);
    }
    this.#move({ kind: 'prompt' });

    const run = 'pending' in target ? this.#runNewConversation(body, target) : this.#runTurn(body, target);
    const turn = run.finally(() => {
      const ended = this.#turnSession;
      const cut = this.#cancelRequested || this.#turnFailed;
      if (cut) this.#cutTurns.add(turn);
      // A turn that was sent and failed has its line on the newest message; the ones it took along say so too.
      if (ended !== null && this.#promptSent && this.#turnFailed && this.#turnEarlier.length > 0) {
        const of = this.#turnEarlier.map((one) => one.at);
        this.#record(ended, [deliveryEntry('unanswered', of, this.#now(), ended)]);
      }
      this.#turn = null;
      this.#turnImages = [];
      this.#turnText = '';
      this.#turnNote = null;
      this.#turnLines = [];
      this.#turnEarlier = [];
      this.#turnEarlierImages = 0;
      this.#turnSession = null;
      this.#steeredTexts = [];
      this.#endMoving();
      const unread = this.#steerWaits.clear();
      const steered = this.#steered;
      this.#steered = new Map();
      if (unread.length > 0) {
        // Measured: Claude forgets such a message on a cancel, so "sent" would be wrong in the record.
        if (cut)
          this.#leaveUnread(
            unread.flatMap(({ message, sure }) => {
              const known = steered.get(message);
              return known ? [{ ...known, id: message, sure }] : [];
            }),
          );
        this.#emit();
      }
      // One the agent never closed ends with its turn; a failure stays to be read.
      if (this.#compaction?.state === 'running') {
        this.#compaction = null;
        this.#emit();
      }
      // A subagent call belongs to the turn that made it; one the agent never closed must not spin on.
      // A child session's subagent is left running: a background one outlives the turn (ADR 0016).
      if (ended !== null) {
        this.#updateTasks(ended, (tasks) => endTurn(tasks, this.#now));
        this.#callFacts.delete(ended);
        this.#flushNotes(ended);
      }
    });
    this.#turn = turn;
    await turn;
    // Cleared after the turn, not before the next one: `#reportFailure` reads it while the turn is still
    // settling, and a failure in *this* turn must not be attributed to a later one.
    this.#promptSent = false;
  }

  /**
   * Add a message to the running turn (ADR 0037). Only on the person's explicit "Send now"; the ordinary
   * way is `prompt` once the turn has ended.
   *
   * `promptRequired` also covers what this method will not send: no turn the agent could add to, a slash
   * command (the agent runs one only at the start of a turn), images or a model that `prompt` would refuse
   * with its own words. The caller keeps the message then, and it goes out as a prompt. The line is
   * recorded when the agent has taken it, not before.
   *
   * `id` is the surface's own name for the message: `steerWait` and a later `prompt(…, again)` use it.
   *
   * `answers` as for `prompt`, but an answered one is `promptRequired`: sent as a prompt it is refused with its reason.
   */
  async steer(
    text: string,
    images: readonly PromptImage[] = [],
    note: string | null = null,
    id: string | null = null,
    answers: FragmentAnswer | null = null,
  ): Promise<SteerOutcome> {
    const sessionId = this.#turnSession;
    if (answers === null || sessionId === null) return this.#addToTurn(text, images, note, id, null);
    let answer: FragmentAnswer | null;
    try {
      answer = this.checkAnswer(answers, text, sessionId);
    } catch {
      return 'promptRequired';
    }
    if (answer === null) return this.#addToTurn(text, images, note, id, null);
    // Its line comes when the agent has taken it, and a second one must not pass meanwhile.
    const key = answerKey(sessionId, answer);
    this.#answering.add(key);
    try {
      return await this.#addToTurn(text, images, note, id, answer);
    } finally {
      this.#answering.delete(key);
    }
  }

  async #addToTurn(
    text: string,
    images: readonly PromptImage[],
    note: string | null,
    id: string | null,
    answers: FragmentAnswer | null,
  ): Promise<SteerOutcome> {
    const body = text.trim();
    const handle = this.#handle;
    const sessionId = this.#turnSession;
    if (!this.#canSteer() || !handle || sessionId === null) return 'promptRequired';
    if (body.startsWith('/') || (body === '' && images.length === 0)) return 'promptRequired';
    if (images.length > 0 && !acceptsImages(handle.client.agentCapabilities)) return 'promptRequired';
    if (this.#modelBlock() !== null) return 'promptRequired';
    // As for a prompt: a yes that was asked for belongs to the situation before this message.
    this.confirmations.expireScope(WINDOW_SCOPE, 'new-message');
    const sent = note ? `${note}\n\n${body}` : body;
    this.#steeredTexts.push(body, sent);
    const taken = id === null || id === '' || id.length > STEER_ID_MAX || this.#steerIdUsed(id);
    const message = taken ? `steer ${++this.#steerCount}` : id;
    const turn = this.#turn;
    this.#steerWaits.ask(message, this.#callFacts.get(sessionId)?.keys() ?? []);
    const question = this.#askDepth > 0;
    // While a question is open the command waits for the person, not the message for the command.
    const command =
      handle.client.supportsBackground && this.#state !== 'waiting-for-you'
        ? onlyCommand(this.#callFacts.get(sessionId))
        : null;
    if (command !== null) this.#startMoving(command, this.#callFacts.get(sessionId)?.get(command)?.title);
    const cuts = this.#cuts.get(sessionId);
    let outcome: SteerOutcome;
    try {
      const request = { sessionId, prompt: promptBlocks(sent, images) };
      if (command === null) outcome = await handle.client.steer(request);
      else {
        const answer = await handle.client.steerToBackground(request, command);
        outcome = answer.outcome;
        this.#sureMoving(sessionId, command, answer.moving);
      }
    } catch (error) {
      if (!this.#moving?.sure) this.#endMoving();
      this.#steerWaits.refused(message);
      this.#events.onNotice?.(`the message was not added to the running turn: ${describe(error)}`);
      return 'failed';
    }
    if (outcome !== 'injected') {
      if (!this.#moving?.sure) this.#endMoving();
      this.#steerWaits.refused(message);
      return outcome;
    }
    if (this.#cuts.get(sessionId) !== cuts) {
      // The turn it went into was taken back while the agent answered. Recorded now, it would stand in the
      // transcript of a conversation that has never had it.
      this.#steerWaits.refused(message);
      return 'promptRequired';
    }
    const at = this.#now();
    this.#record(sessionId, [
      {
        kind: 'user',
        text: body,
        at,
        sessionId,
        prompt: true,
        steered: true,
        ...(images.length > 0 ? { images: previewsOf(images) } : {}),
        ...(answers ? { answers } : {}),
      },
    ]);
    if (turn !== null && this.#turn === turn) {
      this.#steered.set(message, { at, sessionId, body, images });
      this.#steerWaits.taken(message, question || this.#askDepth > 0);
      this.#emit();
    } else if (turn !== null && this.#cutTurns.has(turn)) {
      // The answer came after the end of a turn that was cut off: nobody is left to read it.
      this.#leaveUnread([{ id: message, at, sessionId, body, images, sure: true }]);
      this.#emit();
    }
    return outcome;
  }

  /** A command is asked to go to the background. Until the agent's side agrees (`#sureMoving`) it is not said. */
  #startMoving(call: string, title = ''): void {
    // A second message while the same command is on its way changes nothing about it.
    if (this.#moving?.call === call) return;
    this.#endMoving();
    this.#moving = { call, title, sure: false, shown: false, moved: false, failed: false };
  }

  /**
   * The answer: it moves, or the message was added plainly because the command has not started. After
   * `MOVE_TO_BACKGROUND_MS` only the waiting line gives up: the move or the loss is recorded whenever it comes.
   */
  #sureMoving(sessionId: SessionId, call: string, moving: boolean): void {
    // An earlier message's "no" has cleared it, and the command started meanwhile.
    if (moving && this.#moving === null && this.#callFacts.get(sessionId)?.has(call))
      this.#startMoving(call, this.#callFacts.get(sessionId)?.get(call)?.title);
    const now = this.#moving;
    if (now?.call !== call || now.sure) return;
    if (!moving || now.failed) {
      this.#endMoving();
      if (moving && !now.moved && !this.#cancelRequested) this.#noteMove(sessionId, 'lost', now.title);
      return;
    }
    now.sure = now.shown = true;
    this.#movingTimer = setTimeout(() => {
      now.shown = false;
      this.#emit();
    }, this.#moveWaitMs);
  }

  #endMoving(): void {
    if (this.#movingTimer !== null) clearTimeout(this.#movingTimer);
    this.#movingTimer = null;
    this.#moving = null;
  }

  /** What became of the command: said in the transcript, because "Send now" is what moved or ended it. */
  #noteMove(sessionId: SessionId, event: 'moved' | 'lost', title: string): void {
    const task = { event, title } as const;
    this.#record(sessionId, [
      { kind: 'system', text: taskNoteRecord(task), at: this.#now(), sessionId, task },
    ]);
  }

  #steerIdUsed(id: string): boolean {
    return this.#steered.has(id) || this.#unread.has(id) || this.#steerWaits.has(id);
  }

  /**
   * Stop the running turn.
   *
   * **Does not settle the turn, and does not kill anything.** It sends `session/cancel` and returns;
   * the surface leaves `thinking` when the turn answers, which is the only moment it has actually
   * stopped. A window that left `thinking` on the click would claim a stop that has not happened yet,
   * and would hide the tail of an answer that is still arriving.
   *
   * A Stop that arrives during the handshake — seconds after the click, against a cold agent — is
   * recorded in `#cancelRequested` and acted on in `#runTurn`: no prompt is in flight yet, so nothing
   * is sent and the turn ends where it began. That is also the only path on which the turn settles with
   * **no** `stopReason`, and it is reported as a stop because that is what the person asked for.
   */
  stop(): void {
    this.confirmations.expireScope(WINDOW_SCOPE, 'turn-cancelled');
    if (!this.#turn) return;
    this.#cancelRequested = true;
    this.#makingFolder?.abort();
    this.#setup?.stop.abort();
    if (this.#turnSession) this.#stopSetup.get(this.#turnSession)?.abort();
    // **Stop with a dialog open closes the dialog, and the answer is `cancelled`.** The person pressed
    // the button that says the turn is over; a question left up after that would be asking them to
    // decide about work they just stopped, and the agent is not going to act on the answer anyway.
    this.#failClosed('turn-cancelled');
    const handle = this.#handle;
    const sessionId = this.#turnSession;
    // Nothing to cancel against while the handshake is still running — there is no prompt in flight
    // and, for an agent that has not answered `session/new` yet, nothing certain to name. The flag
    // above is what stops the turn once there is.
    if (!handle || !sessionId) return;
    try {
      handle.client.cancel({ sessionId });
    } catch (error) {
      // The connection is already gone, which means the turn is about to settle with no answer anyway:
      // there is nothing left to cancel, and the person is already looking at an agent that exited.
      this.#events.onNotice?.(`session/cancel could not be sent: ${describe(error)}`);
    }
  }

  /**
   * Cancel, wait for the turn, then end the agent. Plan §6, in that order.
   *
   * **The window calls this from `close-request` and closes itself when it returns.** Terminating
   * first would SIGTERM the agent out of the turn it is in the middle of — the ordering the plan rules
   * out and the one the CLI's Ctrl-C path exists to avoid. The wait is bounded by `closeGraceMs`; that
   * constant says why.
   *
   * The spawn-time closer is what ends a process that exists while no turn does — the handshake. A
   * close there has nothing to await, and without that closer the window would go away leaving a
   * running agent behind it, which is the orphan `onSpawn` exists to prevent.
   */
  async shutdown(graceMs = this.#closeGraceMs): Promise<void> {
    this.confirmations.expireAll('session-ended');
    this.#stopMove?.abort();
    // A retired chat must not keep redrawing for a window-wide store it no longer shows.
    this.#stopLimits();
    // A close with a dialog up: same rule as Stop, and it comes first so the dialog is gone before the
    // window's `close-request` handler returns. `window-closed` rather than `turn-cancelled` because
    // the turn is still running when the person closes the window — it is the window that ended, not
    // the turn — and the transcript should say which.
    this.#failClosed('window-closed');
    if (this.#turn) {
      this.#closing = true;
      this.stop();
      await Promise.race([this.#turn, this.#after(graceMs)]);
      this.#closing = false;
    }
    this.#setup?.stop.abort();
    for (const setup of this.#stopSetup.values()) setup.abort();
    void this.#dropMade();
    const close = this.#handle?.close ?? this.#spawnedClose;
    this.#handle = null;
    this.#spawnedClose = null;
    this.#connecting = null;
    this.#processAlive = false;
    this.#agentProcess = null;
    close?.();
  }

  // ─── the turn ──────────────────────────────────────────────────────────────────────────────

  /**
   * The first turn of a conversation that has no session yet: connect, `session/new`, write the record,
   * then the ordinary turn. A failure at any step is a sentence like any other (`#reportFailure`); one
   * before `session/new` leaves nothing on disk, so there is no record to be wrong about.
   */
  async #runNewConversation(body: string, pending: PendingConversation): Promise<void> {
    let own: MadeFolder | null = null;
    // A new try: an agent that runs already would not say that the reason of the last one is over.
    const failed = this.#attachment;
    if (failed.status === 'failed' && failed.kind === 'folder') this.#forgiveStartFailure();
    try {
      if (this.#attaching !== null) await this.#attaching.catch(() => undefined);
      // A chosen agent is resolved the way a recorded one is (copy and all); a copy that is gone is a
      // sentence, never a quiet start on the other agent.
      const chosen = pending.agent && this.#resolveAgent ? pending.agent : null;
      if (this.#folderGone(pending.cwd)) throw new MissingFolderError(pending.cwd, 'new');
      // Before the agent starts: its own files in that folder say which servers it has.
      if (pending.own) own = this.#startingIn = await this.#ownFolderFor(pending, pending.own);
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
      if (own) {
        await this.#setUp(own);
        if (this.#cancelRequested) {
          this.#endBeforeSending();
          return;
        }
      }
      const cwd = own?.cwd ?? pending.cwd;
      const command = chosen
        ? await this.#commandFor({ id: '', cwd, agent: chosen }, this.#resolveAgent!)
        : this.#command;
      const source = chosen ? chosen.source : this.#source;
      const account = command.account;
      const handle = await this.#connect(command);
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
      // Before `session/new`: a refused first message leaves no session behind at the agent.
      if (this.#turnImages.length > 0 && !acceptsImages(handle.client.agentCapabilities)) {
        throw new ImagesNotAcceptedError();
      }
      // Taken once: a switch flipped while the agent answers belongs to the next turn.
      const mcp = this.#activeMcp(null);
      const mcpOn = this.#mcpOnPending;
      const mcpNames = this.#mcpNames(null, command.id);
      // A name that has no server today stays on record: it was switched on, and a key may be missing only now.
      const recorded = mcpOn === null || pending.supervised ? mcpNames : this.#mcpRecord(command.id, mcpOn);
      const answer = await withAuthHint('session/new', () =>
        handle.client.newSession({
          cwd,
          mcpServers: this.#wired(handle, mcp),
          ...this.#sessionMeta(null, command.id),
        }),
      );
      if (pending.supervised) this.#supervised.add(answer.sessionId);
      const at = this.#now();
      // By identity: a New chat pressed during the handshake replaced `#pending`, and the window is
      // then showing another empty chat that this session must not take over — nor its wishes.
      const current = this.#pending === pending;
      const fresh = Array.isArray(answer.configOptions) ? answer.configOptions : null;
      const cached = this.#cachedForPending(pending);
      // Matched against the answer (`resolveWanted`), so "Fable 5.2" goes out as the agent's own id.
      const wanted = current
        ? resolveWanted(fresh, wantedFromChoices(cached, this.#pendingChoices, this.#pendingWanted))
        : {};
      // Read before the chat has a session: the card's own words.
      const onCard = current ? modelInUse(this.#cachedForNewChat()) : null;
      const made = conversationRecord({
        id: answer.sessionId,
        agent: command.id,
        agentSource: source,
        agentAccount: account,
        cwd,
        prompt: body,
        at,
        supportsLoadSession: handle.client.supportsLoadSession,
        supportsResumeSession: handle.client.supportsResumeSession,
        wanted,
        ...(pending.supervised ? { supervised: true } : {}),
        ...(this.#limits ? { hostOnly: true } : {}),
        // Also when there are none: a record without the field means every server (ADR 0052).
        mcp: recorded,
      });
      const news = own && this.#newsOf(own);
      const record = own ? withFolder(made, cwd, news) : made;
      try {
        this.#create(record);
      } catch (error) {
        throw new Error(unsavedMessage(describe(error)), { cause: error });
      }
      handle.keepTmpFor?.(record.id);
      const folder = own;
      if (own) {
        own.keepFor(record.id);
        this.#folderNews.set(record.id, news);
        if (this.#made?.folder === own) this.#made = null;
        this.#startingIn = own = null;
      }
      const session: BoundSession = {
        id: answer.sessionId,
        cwd,
        agent: { ...agentRefOf(record), source },
        ...(pending.supervised ? { supervised: true } : {}),
        ...(this.#limits ? { hostOnly: true } : {}),
      };
      if (current) {
        this.#session = session;
        this.#pending = null;
      }
      if (current) this.#modeBySession.set(session.id, this.#permissionMode);
      this.#agentSession = session.id;
      this.#opened.add(session.id);
      this.#agentOf.set(session.id, { ...agentRefOf(record), source });
      // The announcement may have come in before the window knew this session was its own.
      this.#sessionCwd.set(session.id, cwd);
      this.#rememberCommands(session.id);
      if (current) this.#emitCommands();
      this.#mcpHeld.set(session.id, mcpNames);
      this.#mcpOn.set(session.id, new Set(recorded));
      if (current) {
        const flipped = this.#mcpOnPending;
        this.#mcpOnPending = this.#mcpDefaults;
        if (flipped !== mcpOn && flipped !== null)
          this.#storeMcp(session.id, new Set(this.#mcpRecord(command.id, flipped)));
      }
      this.#turnSession = session.id;
      // Named as the surface has it: a later line about it must find the bubble that is on screen.
      const line = this.#pendingAt ?? at;
      this.#turnLines = [line];
      // Persisted only; the surface drew this line before the handshake began.
      this.#append(session.id, [
        {
          kind: 'user',
          text: body,
          at: line,
          sessionId: session.id,
          prompt: true,
          ...(this.#turnImages.length > 0 ? { images: previewsOf(this.#turnImages) } : {}),
        },
      ]);
      if (folder) this.#tellOfFolder(session, folder);
      this.#wanted.set(session.id, wanted);
      const due = this.#dueOf(session.id);
      if (current) {
        for (const [id, value] of this.#pendingChoices) {
          if (wantedFieldOf(cached, id) === null) due.others.set(id, value);
        }
        this.#pendingChoices = new Map();
        this.#pendingWanted = {};
      }
      this.#markWanted(session.id);
      // A supervised one is opened without the person's settings, so its defaults are not theirs.
      this.#takeConfigOptions(answer.configOptions, session.id, { cache: !pending.supervised });
      let unoffered = this.#isDue(session.id) ? await this.#settle(session.id) : [];
      if (this.#mustMove(session.id, onCard)) unoffered = await this.#moveToAllowed(session.id);
      this.#startedWith = Object.fromEntries(
        WANTED_FIELDS.filter(
          (field) => wanted[field] !== undefined && !unoffered.some((wish) => wish.field === field),
        ).map((field) => [field, this.#wanted.get(session.id)?.[field] ?? wanted[field]]),
      ) as WantedOptions;
      this.#events.onConversation?.(record, current);
      this.#emit();
      this.#emitMcp();
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
      await this.#deliver(handle, body, session);
    } catch (error) {
      // Stopped while the folder was being made: that is no failure.
      if (own === null && this.#cancelRequested && error instanceof OwnFolderError) this.#endBeforeSending();
      else this.#reportFailure(error);
    } finally {
      this.#startingIn = null;
      // It waits for the next try of the same chat; without one it goes.
      if (own && this.#pending !== pending) {
        if (this.#made?.folder === own) this.#made = null;
        void own.discard();
      }
    }
  }

  /**
   * Said before a process is started for it: the agent would refuse the session in words of its own, if it
   * says anything at all. One that has the session loaded goes on; what it needs is its business.
   */
  #checkFolder(session: BoundSession): void {
    const lacking = this.#lacksFolder(session);
    if (this.#session?.id === session.id) this.#noteFolder(session, lacking);
    if (lacking) throw new MissingFolderError(session.cwd);
    this.#checkLimits(session);
  }

  /**
   * Measured: an agent keeps what it read in the history, also what a limited one would never read, and Pi even
   * tells the model of the tools it had. So the limits hold for a session only from its first message on.
   */
  #checkLimits(session: BoundSession): void {
    if (this.#limits && !session.hostOnly) throw new LimitsError(notHostOnlyText());
  }

  /**
   * A message brings the folder back that was saved and removed (ADR 0060, point 18), before any process is started
   * for it. Where that does not work the message stays as one that was not delivered, and the card says what to do.
   */
  async #folderForTurn(session: BoundSession, host: SavedFolderHost): Promise<void> {
    if (this.#session?.id === session.id) this.#noteFolder(session, true);
    const saved = host.look(session.cwd);
    if (!saved) return;
    try {
      await this.#bringBack(session, host, saved, null);
    } catch (error) {
      // Whoever was at it has put it back, or brought it back.
      if (!this.#lacksFolder(session)) {
        this.#haveFolder();
        return;
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new MissingFolderError(session.cwd, 'session', reason);
    }
  }

  #noteFolder(session: BoundSession | null, isMissing: boolean): void {
    const saved = isMissing && session ? (this.#savedFolder?.look(session.cwd) ?? null) : null;
    const stuck = this.#folderMissing ? this.#saved?.stuck : undefined;
    this.#folderMissing = isMissing;
    this.#saved = saved && { ...saved, ...(stuck ? { stuck } : {}) };
    const isLost = isMissing && session !== null && saved === null && this.#savedFolder?.isLost(session.cwd);
    this.#lostFolder = isLost ? (this.#lostFolder ?? {}) : null;
  }

  /**
   * Its own worktree was saved and removed while the chat was open, by a window that does not host it. Looks at
   * Lotsman's own note first, so no other session's folder is touched: that one may be on a disk that hangs.
   */
  lookAtOwnFolder(): void {
    const session = this.#session;
    if (!session || this.#turn || this.#movingSession) return;
    if (this.#processAlive && !this.#lacksFolder(session)) return;
    // It got its name back, or somebody else brought it back.
    if (this.#folderMissing && (this.#saved || this.#lostFolder) && !this.#lacksFolder(session))
      this.#haveFolder();
    const host = this.#savedFolder;
    if (this.#folderMissing || !host || !(host.look(session.cwd) || host.isLost(session.cwd))) return;
    if (!this.#lacksFolder(session)) return;
    this.#noteFolder(session, true);
    this.#emit();
  }

  #lacksFolder(session: BoundSession): boolean {
    if (this.#processAlive && this.#agentSession === session.id) return this.#restsInLost(session);
    return this.#folderGone(session.cwd);
  }

  /** An agent at rest whose own worktree somebody removed: whatever it did next would be in a folder that is not there. */
  #restsInLost(session: BoundSession): boolean {
    if (this.tasksRunning || this.permissionWaiting || this.confirmations.pending().length > 0) return false;
    return this.#savedFolder?.isLost(session.cwd) === true;
  }

  /**
   * The way on for the open session when its folder is gone (ADR 0045): the folder made again, empty, or the
   * session moved to the folder `to`. **Only for a tap of the person's**: nothing here calls it. Sends nothing;
   * the agent is told with the next message, whoever writes it and after whatever restart (`folderNote`).
   *
   * Another folder is taken only from an agent measured to load a session there, and stored only once it has
   * done so: another version of it may not, and the session would be lost in a folder it was never in.
   *
   * A worktree of Lotsman's own whose state is saved comes back as it was (ADR 0060). `how` is for when it did
   * not: `repository`, `to` is where that is now; `without`, an empty folder after all. `again`: one that somebody
   * else removed is made on its branch, which only happens when the person says so.
   */
  async restoreFolder(to: string | null = null, how?: 'repository' | 'without' | 'again'): Promise<void> {
    const session = this.#session;
    if (!session || session.agentChild || this.#turn || this.#rewinding || this.#movingSession)
      throw new Error(_('Its folder cannot be changed now.'));
    if (!this.#lacksFolder(session)) {
      this.#haveFolder();
      return;
    }
    if (this.#processAlive && this.#agentSession === session.id) {
      // It is still in the folder that was removed, also when one of the same name is there again.
      const ending = this.#retireAfterPrevious();
      this.#movingSession = ending.catch(() => undefined);
      try {
        await ending;
      } finally {
        this.#movingSession = null;
      }
      this.#setAttachment({ status: 'none' });
    }
    if (this.#savedFolder && this.#saved && (to === null ? how !== 'without' : how === 'repository')) {
      await this.#bringBack(session, this.#savedFolder, this.#saved, to);
      return;
    }
    if (how === 'again') {
      await this.#makeAgain(session);
      return;
    }
    if (to === null) {
      if (!this.#makeFolder) throw new Error(_('The folder cannot be created here.'));
      try {
        this.#makeFolder(session.cwd);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(fmt(_('The folder could not be created: {reason}'), { reason }), { cause: error });
      }
      this.#newFolder(session, { how: 'made' });
      return;
    }
    if (!loadsElsewhere(this.#agentIdOf(session)))
      throw new Error(_('This agent cannot go on with a chat in another folder.'));
    if (!to.startsWith('/') || this.#folderGone(to)) throw new MissingFolderError(to, 'new');
    const moved: BoundSession = { ...session, cwd: to };
    this.#session = moved;
    const moving = this.#attach(moved).then(
      () => {
        // Another chat was opened meanwhile: nothing was loaded, so nothing is stored.
        if (this.#session !== moved || this.#agentSession !== moved.id) return;
        this.#newFolder(moved, { how: 'moved', from: session.cwd });
      },
      (error: unknown) => {
        if (this.#session === moved) {
          this.#session = session;
          this.#folderMissing = true;
        }
        this.#setAttachment({ status: 'none' });
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          fmt(_('The chat could not be opened in {folder}: {reason}'), { folder: to, reason }),
          {
            cause: error,
          },
        );
      },
    );
    this.#movingSession = moving.catch(() => undefined);
    try {
      await moving;
    } finally {
      this.#movingSession = null;
      this.#emit();
    }
  }

  async #bringBack(
    session: BoundSession,
    host: SavedFolderHost,
    saved: SavedFolderView,
    repository: string | null,
  ): Promise<void> {
    const { stuck: _stuck, ...about } = saved;
    const isOpen = (): boolean => this.#session?.id === session.id;
    if (isOpen()) this.#saved = { ...about, coming: true };
    try {
      await this.#returnTo(session, host.restore(session.cwd, repository));
    } catch (error) {
      const why = error instanceof NotRestoredError ? error.problem.why : 'failed';
      if (isOpen())
        this.#saved = { ...about, stuck: why === 'repository' || why === 'lacks' ? 'repository' : 'other' };
      throw error;
    } finally {
      this.#emit();
    }
  }

  /** Its own worktree that somebody removed, anew on its branch. */
  async #makeAgain(session: BoundSession): Promise<void> {
    if (!this.#savedFolder?.isLost(session.cwd)) throw new Error(_('The folder cannot be created here.'));
    const isOpen = (): boolean => this.#session?.id === session.id;
    if (isOpen()) this.#lostFolder = { coming: true };
    try {
      await this.#returnTo(session, this.#savedFolder.remake(session.cwd));
    } catch (error) {
      if (isOpen()) this.#lostFolder = { stuck: true };
      throw error;
    } finally {
      this.#emit();
    }
  }

  async #returnTo(session: BoundSession, coming: Promise<ReturnedFolder>): Promise<void> {
    // A message that is written meanwhile waits for it.
    this.#movingSession = coming.then(
      () => undefined,
      () => undefined,
    );
    this.#emit();
    try {
      const folder = await coming;
      if (folder.setup) this.#returned.set(session.id, folder);
      this.#newFolder(session, folder.news as Exclude<FolderNews, { how: 'own' }>);
      this.#sayOfFolder(session.id, folder.lines ?? []);
    } finally {
      this.#movingSession = null;
    }
  }

  /** The person's setup command in a folder that came back, with the first message that needs it. */
  async #setUpAgain(session: BoundSession): Promise<void> {
    const folder = this.#returned.get(session.id);
    if (!folder) return;
    await this.#setUp(folder);
    if (this.#cancelRequested) return;
    this.#returned.delete(session.id);
    const { lines: _said, ...rest } = folder;
    const news = this.#newsOf(folder);
    this.#folderNews.set(session.id, news);
    this.#saveFolder(session.id, session.cwd, news);
    this.#tellOfFolder(session, rest, folder);
  }

  /**
   * Go on with another account of the session's agent, with the whole conversation (ADR 0056); `null` is the
   * agent's own login. Sends nothing.
   *
   * **Nothing is interrupted**: refused while a turn or a question is open, and while something runs in the
   * background, unless `endTasks` says that the person agreed to end that. The agent ends first, because it writes to the session's file until it has, and two agents never hold one
   * session. The record changes only once the agent has loaded the session on the new account; until then
   * every failure, a crash included, leaves it on the old one.
   */
  async changeAccount(account: string | null, endTasks = false): Promise<void> {
    const session = this.#session;
    const move = this.#toAccount;
    if (!session || session.agentChild || !move)
      throw new Error(_('This chat cannot go on with another account.'));
    if (
      this.#turn ||
      this.#rewinding ||
      this.#movingSession ||
      this.#toSubagents > 0 ||
      this.permissionWaiting ||
      this.confirmations.pending().length > 0
    )
      throw new Error(
        _('The agent is still working or waits for your answer. Change the account when it has finished.'),
      );
    if (this.tasksRunning && !endTasks)
      throw new Error(_('Work still runs in the background. Change the account when it has ended.'));
    if (this.#folderGone(session.cwd)) throw new MissingFolderError(session.cwd);
    const agent: AgentRef = session.agent ?? {
      id: this.#command.id,
      source: this.#source,
      ...(this.#command.account === undefined ? {} : { account: this.#command.account }),
    };
    if ((agent.account ?? null) === account) return;
    this.#changingAccount = true;
    const moving = this.#changeAccountNow(session, agent, account, move);
    this.#movingSession = moving.catch(() => undefined);
    this.#emit();
    try {
      await moving;
    } finally {
      this.#movingSession = null;
      this.#changingAccount = false;
      this.#emit();
      this.#emitUsage();
    }
  }

  async #changeAccountNow(
    session: BoundSession,
    agent: AgentRef,
    account: string | null,
    move: NonNullable<AgentSessionOptions['toAccount']>,
  ): Promise<void> {
    // Kept apart from the move: it ends with the agent, also when the chat then stays on its account.
    this.#noteEndedTasks(session.id);
    await this.#attached();
    await this.#retireAfterPrevious();
    this.#setAttachment({ status: 'none' });
    const stop = new AbortController();
    this.#stopMove = stop;
    // A reason to end, not a break: whatever was copied goes, and the session is on its old account.
    const checkStays = (): void => {
      if (this.#session !== session) throw new Error(_('Another chat was opened meanwhile.'));
      if (stop.signal.aborted) throw new Error(_('The chat was closed meanwhile.'));
    };
    let files: AccountMove;
    try {
      files = await move({ id: session.id, cwd: session.cwd, agent }, account, stop.signal);
    } catch (error) {
      checkStays();
      throw error;
    } finally {
      this.#stopMove = null;
    }
    const moved: BoundSession = { ...session, agent: onAccountRef(agent, account) };
    try {
      checkStays();
      this.#session = moved;
      await this.#attach(moved);
      if (this.#session !== moved || this.#agentSession !== moved.id)
        throw new Error(_('Another chat was opened meanwhile.'));
      this.#saveAccount(session.id, account);
    } catch (error) {
      if (this.#session === moved) this.#session = session;
      // The process first: it could still write to the copy that is taken away.
      await this.#retireAfterPrevious();
      this.#setAttachment({ status: 'none' });
      files.undo();
      throw new Error(
        fmt(_('The chat could not be opened with {account}, so it stays where it was: {reason}'), {
          account: files.label,
          reason: describe(error),
        }),
        { cause: error },
      );
    }
    files.settle();
    // Said by the account the session has left.
    this.#limitNotices.delete(session.id);
    this.#forgiveStartFailure();
    this.#events.onAccount?.(session.id, account);
    this.#record(session.id, [accountEntry(this.#now(), session.id, account, files.label, files.note)]);
  }

  /**
   * Go on in the folder `to` while the one of now is there, with the whole conversation (ADR 0068). Sends nothing;
   * the agent is told with the next message. **Only for a person's choice**: a folder decides which rules and
   * rights an agent reads.
   *
   * In the order of `changeAccount`, and refused where that is. The record changes only once the agent has loaded
   * the session there; until then every failure, a crash included, leaves the chat where it was.
   *
   * `endTurn`: the running turn may end for it. It gets a moment to end by itself, then it is stopped. A message
   * that waited behind it goes to the agent in the new folder.
   */
  async changeFolder(to: string, endTasks = false, endTurn = false): Promise<void> {
    const session = this.#session;
    if (!session || session.agentChild || !this.#keepsFolder)
      throw new Error(_('Its folder cannot be changed now.'));
    if (
      (!endTurn && (this.#turn || this.permissionWaiting || this.confirmations.pending().length > 0)) ||
      this.#rewinding ||
      this.#movingSession ||
      this.#toSubagents > 0
    )
      throw new Error(
        _('The agent is still working or waits for your answer. Change the folder when it has finished.'),
      );
    if (this.tasksRunning && !endTasks)
      throw new Error(_('Work still runs in the background. Change the folder when it has ended.'));
    if (!loadsElsewhere(this.#agentIdOf(session))) throw new Error(folderFixedText('agent'));
    if (this.#savedFolder?.isOwn?.(session.cwd, session.id)) throw new Error(folderFixedText('own'));
    if (!to.startsWith('/') || this.#folderGone(to)) throw new MissingFolderError(to, 'new');
    if (to === session.cwd) return;
    this.#changingFolder = true;
    const moving = this.#changeFolderNow(session, to);
    this.#movingSession = moving.catch(() => undefined);
    this.#emit();
    try {
      await moving;
    } finally {
      this.#movingSession = null;
      this.#changingFolder = false;
      this.#emit();
    }
  }

  async #changeFolderNow(session: BoundSession, to: string): Promise<void> {
    const stop = new AbortController();
    this.#stopMove = stop;
    const moved: BoundSession = { ...session, cwd: to };
    try {
      if (this.#turn && !this.permissionWaiting)
        await Promise.race([this.#turn, this.#after(this.#closeGraceMs)]);
      this.#noteEndedTasks(session.id);
      if (this.#turn || this.permissionWaiting || this.confirmations.pending().length > 0)
        await this.#stopAndRetire();
      await this.#attached();
      await this.#retireAfterPrevious();
      if (this.#session !== session) throw new Error(_('Another chat was opened meanwhile.'));
      if (stop.signal.aborted) throw new Error(_('The chat was closed meanwhile.'));
      this.#session = moved;
      await this.#attach(moved);
      if (this.#session !== moved || this.#agentSession !== moved.id)
        throw new Error(_('Another chat was opened meanwhile.'));
      const news = newsOfChange(this.#folderNews.get(session.id) ?? null, session.cwd, to);
      this.#saveFolder(session.id, to, news);
      this.#folderNews.set(session.id, news);
    } catch (error) {
      if (this.#session === moved) this.#session = session;
      await this.#retireAfterPrevious();
      this.#setAttachment({ status: 'none' });
      throw new Error(
        fmt(_('The chat could not be opened in {folder}, so it stays where it was: {reason}'), {
          folder: to,
          reason: describe(error),
        }),
        { cause: error },
      );
    } finally {
      this.#stopMove = null;
    }
    // An "always" was given for what a command does in the old folder.
    this.#grants.forget(session.id);
    this.#events.onFolder?.(session.id, to);
    const text = folderLine(to, { how: 'changed', from: session.cwd }, homedir());
    this.#record(session.id, [{ kind: 'system', text, at: this.#now(), sessionId: session.id }]);
    this.#haveFolder();
  }

  /** What still runs ends with the agent, and the agent hears of it with its next message. */
  #noteEndedTasks(sessionId: SessionId): void {
    const ending = this.tasks.running.map(({ title }) => title);
    if (ending.length > 0)
      this.#endedTasks.set(sessionId, [...(this.#endedTasks.get(sessionId) ?? []), ...ending]);
  }

  #newFolder(session: BoundSession, news: Exclude<FolderNews, { how: 'own' }>): void {
    // What it lost first stays what the agent has to hear, when it has not heard that yet.
    const before = this.#folderNews.get(session.id);
    const told = news.how === 'moved' && before?.how === 'moved' ? before : news;
    this.#folderNews.set(session.id, told);
    this.#saveFolder(session.id, session.cwd, told);
    this.#events.onFolder?.(session.id, session.cwd);
    const text = folderLine(session.cwd, news, homedir());
    this.#record(session.id, [{ kind: 'system', text, at: this.#now(), sessionId: session.id }]);
    this.#haveFolder();
  }

  #haveFolder(): void {
    this.#folderMissing = false;
    this.#saved = null;
    this.#lostFolder = null;
    this.#forgiveStartFailure();
    this.#emit();
  }

  /** The agent a session needs: its own copy when the window can tell, else the window's. */
  async #commandFor(
    session: BoundSession,
    resolve: NonNullable<AgentSessionOptions['resolveAgent']>,
  ): Promise<AgentCommand> {
    const resolution = await resolve(
      session.agent?.id ?? this.#command.id,
      session.agent?.source,
      session.agent?.account,
    );
    // A copy that is gone is a sentence naming why, never a quiet fall to the other one.
    if ('problem' in resolution) throw new Error(resolution.problem);
    return resolution.agent.command;
  }

  /**
   * The prompt as sent: the host's per-turn context first, the person's words unchanged after it.
   * **A slash command goes without it**: ACP runs a command only when the prompt *starts* with `/name`,
   * so the voice instruction in front would turn `/compact` into a sentence about compacting.
   */
  #withTurnContext(body: string, session: BoundSession): string {
    if (body.startsWith('/')) return body;
    const news = this.#folderNews.get(session.id) ?? null;
    const folder = news === null ? null : folderNote(session.cwd, news);
    const ended = this.#endedTasks.get(session.id);
    const tasks = ended === undefined ? null : endedTasksNote(ended);
    const context = [this.#turnContext?.(), folder, tasks, this.#turnNote]
      .filter((part) => part)
      .join('\n\n');
    this.#expectVoiceTags(session.id, context);
    return context ? `${context}\n\n${body}` : body;
  }

  /** From its first tag on, an agent may write them in any answer: it repeats what is in its history. */
  #expectVoiceTags(id: SessionId, context: string): void {
    if (this.#voiceTags.get(id)) return;
    const told =
      allowsVoiceTags(context) ||
      (!this.#voiceTags.has(id) &&
        (this.#history?.read(id) ?? []).some((entry) => entry.spoken !== undefined));
    this.#voiceTags.set(id, told ? new VoiceTagFilter() : null);
  }

  /** The record, and everything made of it, has the words of an answer without the tags (`voice-tags.ts`). */
  #withoutTags(sessionId: SessionId, entries: readonly TranscriptEntry[]): TranscriptEntry[] {
    const filter = this.#voiceTags.get(sessionId);
    if (!filter) return [...entries];
    return entries.flatMap((entry) => {
      if (entry.kind === 'agent' && !entry.fragment) {
        const piece = filter.feed(entry.text);
        return piece ? [{ ...entry, ...piece }] : [];
      }
      const { agentTitle } = entry;
      const shown =
        agentTitle === undefined
          ? entry
          : { ...entry, text: withoutVoiceTags(entry.text), agentTitle: withoutVoiceTags(agentTitle) };
      return [...this.#restOfAnswer(sessionId), shown];
    });
  }

  /** What was held back because it looked like the beginning of a tag. */
  #restOfAnswer(sessionId: SessionId): TranscriptEntry[] {
    const rest = this.#voiceTags.get(sessionId)?.end();
    return rest ? [{ kind: 'agent', ...rest, at: this.#now(), sessionId }] : [];
  }

  async #runTurn(body: string, session: BoundSession): Promise<void> {
    try {
      if (this.#attaching !== null) await this.#attaching.catch(() => undefined);
      // No resolver means one command for the whole window, and no extra await: the turn's timing is
      // measured in microtask ticks by the tests that pin it.
      if (this.#savedFolder && this.#lacksFolder(session) && this.#savedFolder.look(session.cwd))
        await this.#folderForTurn(session, this.#savedFolder);
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
      this.#checkFolder(session);
      if (this.#returned.has(session.id)) {
        await this.#setUpAgain(session);
        if (this.#cancelRequested) {
          this.#endBeforeSending();
          return;
        }
      }
      const resolve = session.agent ? this.#resolveAgent : undefined;
      const handle = await this.#connect(resolve ? await this.#commandFor(session, resolve) : this.#command);
      // Stop pressed during the handshake: no prompt was sent, so there is nothing to cancel and
      // nothing to wait for.
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
      await this.#bindAgent(handle, session);
      // **The same check again, and it is not a duplicate.** The one above guards the handshake, which
      // is quick; `bindAgent` then awaits `session/load`, and on a cold agent that is the *replay of
      // the whole history* — seconds, not milliseconds. A Stop pressed in that window sets
      // `#cancelRequested` and sends `session/cancel`, which arrives with no turn to cancel, and then
      // the code below would set `#promptSent` and send the prompt anyway: the agent gets
      // cancel-then-prompt, answers in full, and the window sits in `thinking` after the person
      // pressed Stop. Since prompting a session is what *causes* the load, this is the first prompt of
      // every session rather than an edge case.
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
      // Awaited only when a resume is due: an unchanged list must add no tick to the turn, whose
      // timing the tests measure in microtasks.
      if (this.#mcpResumeDue(handle, session)) {
        await this.#resumeMcp(handle, session);
        if (this.#cancelRequested) {
          this.#endBeforeSending();
          return;
        }
      }
      await this.#deliver(handle, body, session);
    } catch (error) {
      this.#reportFailure(error);
    }
  }

  /**
   * Put a changed MCP list in front of the agent, before the prompt that should see it.
   *
   * **`session/resume` or nothing.** An agent without it keeps the list it has (the toggles are disabled
   * for it, `mcpTogglesView`); starting a new session instead would lose the conversation. The held list
   * is only updated on an answer, so a refused resume is retried by the next turn.
   */
  #mcpResumeDue(handle: AgentClientHandle, session: BoundSession): boolean {
    return (
      handle.client.supportsResumeSession &&
      // An agent may start its own process again for it, and work in the background would go with it.
      !this.tasksRunning &&
      resumePending(this.#mcpHeld.get(session.id) ?? null, this.#mcpNames(session.id, session.agent?.id))
    );
  }

  async #resumeMcp(handle: AgentClientHandle, session: BoundSession): Promise<void> {
    const active = this.#activeMcp(session.id);
    let answer: Awaited<ReturnType<AgentClientHandle['client']['resumeSession']>>;
    this.#loading = session.id;
    try {
      answer = await withAuthHint('resuming the session', () =>
        handle.client.resumeSession({
          sessionId: session.id,
          cwd: session.cwd,
          mcpServers: this.#wired(handle, active),
          ...this.#sessionMeta(session.id, this.#agentIdOf(session)),
        }),
      );
    } finally {
      this.#loading = null;
    }
    this.#mcpHeld.set(session.id, this.#mcpNames(session.id, session.agent?.id));
    if (answer.configOptions) {
      // A resume may start the agent's own process again, on its defaults.
      const told = this.#beforeAnswer(session.id);
      this.#markWanted(session.id);
      this.#takeConfigOptions(answer.configOptions, session.id);
      if (this.#isDue(session.id)) await this.#settle(session.id);
      told();
    }
    this.#emitMcp();
  }

  /** The servers a conversation runs with; `null` is the conversation that has no session yet. */
  #activeMcp(sessionId: SessionId | null): McpServer[] {
    return activeMcpServers(this.#serversOf(sessionId), this.#mcpOnOf(sessionId));
  }

  /** The servers a conversation can have: the person's, or for a supervised one only those its host named. */
  #serversOf(sessionId: SessionId | null): readonly McpServer[] {
    return this.#isSupervised(sessionId) ? this.#supervisedMcpServers : (this.#mcpServers ?? []);
  }

  /** What every call that opens a conversation tells the agent beside its servers. */
  #sessionMeta(sessionId: SessionId | null, agentId: string): SessionMeta {
    const command = { ...(this.#handleCommand ?? this.#command), id: agentId };
    const supervised = this.#isSupervised(sessionId);
    const show = supervised ? undefined : this.#showTool;
    return sessionMeta(agentId, {
      hold: this.#mcpHold(sessionId, command),
      show: show && hasShowTool(this.#activeMcp(sessionId), show) ? show : undefined,
      supervised,
      limited: this.#limits ? mcpServerNames(this.#activeMcp(sessionId)) : undefined,
    });
  }

  /** `servers` as they go to the agent: under the host's limits through the relay, never directly. */
  #wired(handle: AgentClientHandle | null, servers: McpServer[]): McpServer[] {
    if (!this.#limits) return servers;
    if (!handle?.wire) throw new LimitsError('this agent was not started under the limits of the app');
    return handle.wire(servers);
  }

  /**
   * What a conversation has: its servers that are there, and the mark of the agent's own ones when those
   * start. The held list, the record and the comparison all speak of this.
   */
  #mcpNames(sessionId: SessionId | null, agentId = this.#mcpAgent(sessionId)): string[] {
    const names = mcpServerNames(this.#activeMcp(sessionId));
    if (this.#ownMcpMark(agentId) === null) return names;
    return this.#ownMcpOn(sessionId, agentId) || !this.#canHoldOwnMcp(agentId)
      ? [...names, ownMcpMark(agentId)]
      : names;
  }

  /** What a new session keeps on record: every name that is on, without the marks of other agents. */
  #mcpRecord(agentId: string, on: ReadonlySet<string>): string[] {
    const mark = this.#ownMcpMark(agentId);
    const offered = mcpServerNames(this.#mcpServers ?? []).filter((name) => on.has(name));
    // In the order of the list the agent was handed; a name without a server comes after it.
    return namesFor(agentId, [...new Set([...offered, ...on])]).filter(
      (name) => name === mark || markedAgent(name) === null,
    );
  }

  /** The agent of a conversation; the live process's where the record names none. */
  #mcpAgent(sessionId: SessionId | null): string {
    const of = sessionId === null ? this.#pending?.agent : this.#session?.agent;
    return of?.id ?? this.#handleCommand?.id ?? this.#command.id;
  }

  /** The mark of the agent's own servers, or `null` where nobody can switch them. */
  #ownMcpMark(agentId: string): string | null {
    // Under limits they never start, so there is nothing to switch.
    return this.#ownMcpServers && !this.#limits && holdsOwnMcp(agentId) ? ownMcpMark(agentId) : null;
  }

  #ownMcpOn(sessionId: SessionId | null, agentId: string): boolean {
    // A supervised one has what its host named and nothing else, whatever the switches say.
    if (this.#isSupervised(sessionId)) return false;
    const on = this.#mcpOnOf(sessionId);
    return on === null || this.#ownMcpMark(agentId) === null || on.has(ownMcpMark(agentId));
  }

  /** The names in the agent's files that Lotsman has no server for; read once per agent and folder. */
  #ownNames(agent: AgentCommand, cwd: string): readonly string[] {
    const key = [agent.id, agent.account ?? '', agent.env?.['HOME'] ?? '', cwd].join('\n');
    let names = this.#ownMcpNames.get(key);
    if (!names) {
      names = (this.#ownMcpServers?.(agent, cwd) ?? [])
        .filter((entry) => entry.enabled)
        .map((entry) => entry.name);
      this.#ownMcpNames.set(key, names);
    }
    const known = new Set([
      ...mcpServerNames(this.#mcpServers ?? []),
      ...this.#mcpKnown().map(({ name }) => name),
    ]);
    return names.filter((name) => !known.has(name));
  }

  /** What the agent's own files may start in a conversation (ADR 0052 point 8). */
  #mcpHold(sessionId: SessionId | null, command: AgentCommand): McpHold {
    const known = this.#mcpKnown();
    const list = mcpServerNames(this.#activeMcp(sessionId));
    const on = this.#isSupervised(sessionId) ? new Set(list) : this.#mcpOnOf(sessionId);
    const more = mcpServerNames(this.#mcpServers ?? []).filter(
      (name) => !known.some((entry) => entry.name === name),
    );
    return mcpHoldOf({
      agentId: command.id,
      // A host that gave no `ownMcpServers` has no such switch: the agent's own ones start as ever.
      on:
        this.#ownMcpOn(sessionId, command.id) && on !== null ? new Set([...on, ownMcpMark(command.id)]) : on,
      list,
      known: [...known, ...more.map((name) => ({ name, offered: true }))],
      // Read anew: what was drawn a while ago may not be what the file says now.
      named: () => (this.#ownMcpServers?.(command, this.#mcpCwd() ?? '/') ?? []).map(({ name }) => name),
    });
  }

  #mcpCwd(): string | null {
    return this.#session?.cwd ?? this.#startingIn?.cwd ?? this.#pending?.cwd ?? null;
  }

  /** What the process on screen would be started with that it then keeps (`mcpFixedAtStart`). */
  #mcpFixed(agentId: string): string[] | null {
    const shown = this.#session?.id ?? null;
    const names = this.#mcpNames(shown, agentId);
    // They start too where nobody can switch them, and then no list has their mark.
    if (this.#limits) return serversAtStart(agentId) ? names : null;
    const own = this.#ownMcpOn(shown, agentId) ? [ownMcpMark(agentId)] : [];
    return mcpFixedAtStart(agentId, [...new Set([...names, ...own])], this.#mcpCwd());
  }

  #mcpOnOf(sessionId: SessionId | null): McpOn {
    if (this.#limits) return null;
    return sessionId === null ? this.#mcpOnPending : (this.#mcpOn.get(sessionId) ?? null);
  }

  /** The person changed a session's servers: for this controller, and on record for the next one. */
  #storeMcp(sessionId: SessionId, on: ReadonlySet<string>): void {
    this.#mcpOn.set(sessionId, on);
    try {
      this.#saveMcp(sessionId, [...on]);
    } catch (error) {
      this.#events.onNotice?.(`the chosen MCP servers could not be saved: ${describe(error)}`);
    }
  }

  /**
   * The servers the conversation on screen actually runs with — the full `McpServer` objects, not
   * just their names (`mcpToggles`). What a "what does this session have" view connects to.
   */
  get activeMcpServers(): McpServer[] {
    return this.#activeMcp(this.#session?.id ?? null);
  }

  /** The toggles for the conversation on screen. Under limits there is nothing to choose, so none is shown. */
  get mcpToggles(): McpTogglesView {
    const shown = this.#session?.id ?? null;
    const servers = this.#serversOf(shown);
    const own = this.#ownMcpToggle(shown);
    const alsoOn = own === null ? this.#mcpNames(shown).filter((name) => markedAgent(name) !== null) : [];
    if (servers.length === 0 && own === null)
      return alsoOn.length > 0 ? { ...NO_MCP_TOGGLES, alsoOn } : NO_MCP_TOGGLES;
    const view = mcpTogglesView({
      alsoOn,
      servers,
      ...(own ? { own } : {}),
      on: this.#mcpOnOf(shown),
      agentHolds: shown !== null && this.#agentSession === shown,
      resume: this.#handle ? this.#handle.client.supportsResumeSession : null,
      // Only an agent that has the whole list from its start gets any change this way.
      respawn:
        this.#handleCommand !== null &&
        takesMcpFromEnv(this.#handleCommand) &&
        this.#handle?.client.supportsLoadSession === true,
      waiting: this.#mcpWaits(),
    });
    return this.#limits ? { ...view, visible: false, selectable: false } : view;
  }

  /** The switch over the agent's own servers: there when its files name one that Lotsman has not. */
  #ownMcpToggle(shown: SessionId | null): OwnMcpToggle | null {
    const agentId = this.#mcpAgent(shown);
    const mark = this.#ownMcpMark(agentId);
    const cwd = this.#mcpCwd();
    if (mark === null || cwd === null || this.#isSupervised(shown) || !this.#canHoldOwnMcp(agentId))
      return null;
    const ref = shown === null ? this.#pending?.agent : this.#session?.agent;
    const { account } = ref ?? this.#handleCommand ?? this.#command;
    const agent = [this.#handleCommand, this.#command].find(
      (command) => command?.id === agentId && command.account === account,
    ) ?? { id: agentId, title: agentId, program: agentId, args: [], ...(account ? { account } : {}) };
    const names = this.#ownNames(agent, cwd);
    return names.length === 0 ? null : { mark, agent: agentLabel(agentId), names };
  }

  /** Switch one server for the conversation on screen. Applies from the next turn. */
  setMcpServer(name: string, on: boolean): void {
    if (!this.mcpToggles.selectable) return;
    const shown = this.#session?.id ?? null;
    const servers = this.#serversOf(shown);
    const mark = this.#isSupervised(shown) ? null : this.#ownMcpMark(this.#mcpAgent(shown));
    const next = toggleMcpServer(servers, this.#mcpOnOf(shown), name, on, mark);
    if (shown === null) this.#mcpOnPending = next;
    else if (next !== null) this.#storeMcp(shown, next);
    this.#emitMcp();
  }

  /** The person changed the servers of the chat on screen, and background work holds the change up. */
  #mcpWaits(): boolean {
    const shown = this.#session?.id ?? null;
    return (
      shown !== null &&
      this.tasksRunning &&
      resumePending(this.#mcpHeld.get(shown) ?? null, this.#mcpNames(shown))
    );
  }

  #emitMcp(): void {
    this.#mcpWaited = this.#mcpWaits();
    this.#events.onMcpToggles?.(this.mcpToggles);
  }

  /** Send the prompt and settle the turn. Shared by an opened session and a new conversation. */
  async #deliver(handle: AgentClientHandle, body: string, session: BoundSession): Promise<void> {
    if (handle.toolsListed) {
      const lacking = await handle.toolsListed();
      if (lacking.length > 0) {
        const text = missingToolsText(lacking);
        this.#record(session.id, [{ kind: 'system', text, at: this.#now(), sessionId: session.id }]);
        this.#events.onNotice?.(text);
      }
      if (this.#cancelRequested) {
        this.#endBeforeSending();
        return;
      }
    }
    if (this.#isSupervised(session.id)) {
      const agentId = this.#agentIdOf(session);
      if (!canSupervise(agentId)) throw new Error(NOT_ASKING());
      await this.#holdMode(handle, session.id, agentId);
    }
    // **The last gate in front of the wire, and the only one that catches `'unknown'`.** By here the
    // handshake is done and `session/new`/`session/load` has answered, so `#configOptions` is the
    // agent's own word on which model this prompt would reach — which makes "lotsman cannot tell" a
    // real answer rather than "not yet", and a prompt is not sent to a model nobody named. The
    // composer's own block is the *visible* half and deliberately narrower (`model-policy.ts`); this
    // is the half that holds when a dev hook, another surface or a race gets past it.
    // Before `#promptSent`, because no prompt went out: the turn ends as a refusal, not as a death.
    const block = this.#modelBlock();
    if (block !== null) throw new ModelDeniedError(block);
    // Trap 2: an image goes only to an agent that said it takes them. Known for certain only here,
    // after the handshake; before `#promptSent`, because nothing was sent.
    const images = this.#turnImages;
    if (images.length > 0 && !acceptsImages(handle.client.agentCapabilities)) {
      throw new ImagesNotAcceptedError();
    }
    if (this.#turnEarlier.length > 0) {
      const of = this.#turnEarlier.map((one) => one.at);
      const alone = of.length === this.#turnLines.length;
      this.#record(session.id, [deliveryEntry('sent', of, this.#now(), session.id, alone)]);
    }
    // From here a turn exists: if the promise below rejects, the agent went away *during* it, and the
    // transcript line the plan asks for is the honest record. See `#reportFailure`.
    this.#promptSent = true;
    // The turn's updates go through the connection-lifetime listener (`#watchTasks`), which hands them
    // to this feed while it is set — up to the moment the turn has settled, so nothing that arrives
    // between the prompt's answer and this line falls between the turn and the out-of-turn path.
    // What goes over the wire: the person's words behind the turn's context and the message's note.
    const sent = this.#withTurnContext(body, session);
    // Told once the agent answers it: one that dies or refuses before has not heard it, and hears it next time.
    const news = this.#folderNews.get(session.id);
    const ended = this.#endedTasks.get(session.id);
    let telling = sent !== body && Boolean(news ?? ended);
    const told = (): void => {
      if (!telling) return;
      telling = false;
      if (this.#endedTasks.get(session.id) === ended) this.#endedTasks.delete(session.id);
      if (!news) return;
      // Something newer came up meanwhile: the setup is over, and the agent has not heard that.
      if (this.#folderNews.get(session.id) !== news) return;
      this.#folderNews.set(session.id, null);
      this.#saveFolder(session.id, session.cwd, null);
    };
    this.#sentPrompt = {
      sessionId: session.id,
      cursor: null,
      model: this.#agentSession === session.id ? (this.#modelInUse()?.currentValue ?? null) : null,
    };
    this.#turnSaid = false;
    this.#lastMessage = null;
    this.#turnFeed = (notification) => {
      if (saysSomething(notification.update)) {
        this.#turnSaid = true;
        told();
      }
      this.#lastMessage = foldLastMessage(this.#lastMessage, notification.update);
      this.#onUpdate(notification, body, sent, session.id);
    };
    // A viewer elsewhere reads the last snapshot it was sent: from here on a message can join the turn.
    if (handle.client.supportsSteering) this.#emit();
    let stopReason: StopReason;
    try {
      ({ stopReason } = await runTurn(handle.client, {
        sessionId: session.id,
        text: sent,
        ...(images.length > 0 ? { images } : {}),
        onUpdate: () => {},
      }));
      told();
    } finally {
      this.#turnFeed = null;
      this.#record(session.id, this.#restOfAnswer(session.id));
      this.#flushNotes(session.id);
      this.#sentPrompt = null;
    }
    // An answered turn is the end of the limit, whatever the provider had said about when. A Stop or
    // the model's own refusal is not an answer.
    const silent = isSilentTurn({
      body,
      stopReason,
      said: this.#turnSaid,
      tasksRunning: this.tasksRunning,
    });
    if (stopReason === 'refusal') {
      // Read through a cast: the compiler does not see the feed above write the field.
      const last = this.#lastMessage as LastMessage | null;
      const reason = last?.whole ? last.text : undefined;
      const at = this.#now();
      this.#recordFailure({ kind: 'refusal', ...(reason ? { reason } : {}) }, at);
      this.#limitNotices.set(session.id, limitNotice('refusal', '', at, null));
    } else if (silent) this.#recordFailure({ kind: 'empty' });
    else if (stopReason !== 'cancelled') {
      this.#limitNotices.delete(session.id);
      this.#limitMemory.answered(this.#handleAgent(), this.#modelId());
    }
    this.#move({ kind: 'turn-ended', stopReason, cancelledBy: this.#cancelledBy(stopReason) });
  }

  /**
   * Where the agent's `cancelled` answer came from — ours, or its own.
   *
   * A Stop we sent is only a Stop if the agent agreed: `#cancelRequested` is set by `stop()` and
   * cleared when a turn starts, so an agent that abandons a turn nobody cancelled reports `agent` and
   * lands on `idle` rather than claiming a person pressed Stop.
   */
  #cancelledBy(stopReason: string): CancelledBy {
    if (stopReason !== 'cancelled') return 'none';
    return this.#cancelRequested || this.#rewinding ? this.#cancelKind() : 'agent';
  }

  #onUpdate(notification: SessionNotification, body: string, sent: string, sessionId: SessionId): void {
    // **The config row moves on its own notification, before the transcript filter below.** A
    // `config_option_update` is the agent saying what its options now are, and it is the *only* way
    // the row learns about a change it did not ask for: opencode pushes one when the model changes and
    // answers the list for the rest, so waiting for a set answer would leave the row stale after an
    // agent-side change. It carries no transcript text — `toTranscript` returns nothing for it, which
    // is why wiring it here does not add a line to anybody's history.
    // …and only for the session the agent holds: a `config_option_update` naming another session is
    // another conversation's configuration (opencode announces child sessions), and applying it would
    // put a model picker showing somebody else's model over this one.
    if (notification.sessionId === sessionId) {
      if (notification.update.sessionUpdate === 'config_option_update' && this.#turnFeed !== null) {
        const before = this.#currentModel();
        this.#takeConfigUpdate(notification.update);
        this.#noteModelSwap(sessionId, before);
      } else this.#takeConfigUpdate(notification.update);
      this.#beforeUpdate(sessionId, notification.update);
      this.#foldCall(sessionId, notification.update);
      this.#takeUsage(sessionId, notification.update);
      this.#takeCompaction(notification.update);
    }
    const entries = this.#toEntries(notification).filter((entry) => {
      // Not ours: an update for another session is another conversation (opencode announces child
      // sessions), and filing it in this record would make the file disagree with the agent.
      if (notification.sessionId !== sessionId) return false;
      // Our own prompt, echoed back — see `isEchoOf` for why this filter exists and why it is an
      // equality test rather than "drop the first user chunk".
      if (entry.kind !== 'user') return true;
      // An echoed image block is the picture the prompt's own line already shows.
      if (this.#turnImages.length > 0 && entry.text === IMAGE_ECHO) return false;
      // The agent echoes what it was sent, which is the context and the note in front of the words:
      // an echo of that is ours as well, and it must not put the note into a second bubble.
      if (this.#steeredTexts.some((steered) => isEchoOf(entry.text, steered))) return false;
      return !isEchoOf(entry.text, body) && !isEchoOf(entry.text, sent);
    });
    this.#record(sessionId, this.#withPromptRef(sessionId, this.#withoutTags(sessionId, entries)));
    // The step that just ended may have been the one a line waited for.
    if (notification.sessionId === sessionId && !this.#midAnswer(sessionId)) this.#flushNotes(sessionId);
  }

  /** What belongs to the session alone: where it works, and the temporary folder of its agent. */
  #foldersOf(sessionId: SessionId): string[] {
    const parent = this.#parents.get(sessionId)?.parent;
    const cwdOf = (id: SessionId) =>
      this.#session?.id === id ? this.#session.cwd : this.#sessionCwd.get(id);
    const folders = [cwdOf(parent ?? sessionId), this.#handle?.tmpFolder];
    return folders.filter((folder) => folder !== undefined);
  }

  #toEntries(notification: SessionNotification): TranscriptEntry[] {
    const at = this.#now();
    const entries = toTranscript(notification, at);
    const { sessionId, update } = notification;
    return this.#fragments?.take(sessionId, update, at, entries) ?? entries;
  }

  /** The first line after the agent announced the prompt's cursor carries it (`PromptRef`), once. */
  #withPromptRef(sessionId: SessionId, entries: TranscriptEntry[]): TranscriptEntry[] {
    const sent = this.#sentPrompt;
    const [first, ...rest] = entries;
    if (sent === null || sent.cursor === null || sent.sessionId !== sessionId || first === undefined)
      return entries;
    this.#sentPrompt = null;
    const promptRef = { cursor: sent.cursor, ...(sent.model !== null ? { model: sent.model } : {}) };
    return [{ ...first, promptRef }, ...rest];
  }

  /**
   * Listen for the agent's async-task updates for as long as the connection lives, not per turn: a
   * background job's end arrives after the prompt that started it has answered (ADR 0016).
   *
   * They come on the wire channel because the v1 schema does not define them; `narrowAsyncTaskNotification`
   * picks them out of it and leaves every other unknown message alone.
   */
  #watchTasks(client: AcpClient): void {
    client.onWireMessage((message) => {
      if (message.method === 'quota/status_update')
        this.#limitMemory.takeStatus(this.#handleAgent(), message.params);
      const told = narrowChildUpdate(message.method, message.params);
      if (told) {
        if (told.subagent) this.#takeSubagent(told.root, told.subagent);
        if (told.update) this.#takeChildStep(told.child, told.update, 'wrapped');
        return;
      }
      if (message.method !== 'session/update') return;
      const cursor = narrowCursorUpdate(message.params);
      if (cursor) {
        // Without a message id it is the cursor of the prompt this client sent (`cursors.ts`).
        const sent = this.#sentPrompt;
        if (sent?.sessionId === cursor.sessionId && cursor.rewindable && cursor.messageId === null)
          sent.cursor ??= cursor.cursorId;
        return;
      }
      const task = narrowAsyncTaskNotification(message.params);
      if (task) {
        const { update } = task;
        const moving = this.#moving;
        if (moving && update.sessionUpdate === 'async_task_spawned' && update.toolCallId === moving.call) {
          moving.moved = true;
          if (task.sessionId === this.#turnSession) this.#noteMove(task.sessionId, 'moved', update.name);
        }
        this.#takeAsyncTask(task.sessionId, task.update);
        return;
      }
      const noticed = narrowNoticeNotification(message.params);
      if (noticed) {
        // On record like the answer it stands beside: an agent that got no `session.notices` writes it there.
        if (!this.#holds(noticed.sessionId)) return;
        if (this.#turnFeed !== null) this.#turnSaid = true;
        this.#record(noticed.sessionId, [noticeEntry(this.#now(), noticed.sessionId, noticed.notice)]);
        return;
      }
      const subagent = narrowSubagentNotification(message.params);
      if (subagent) this.#takeSubagent(subagent.sessionId, subagent.update);
    });
    client.onSessionUpdate((notification) => {
      if (this.#handle !== null && this.#handle.client !== client) return;
      if (notification.update.sessionUpdate === 'available_commands_update') {
        this.#takeCommands(notification.sessionId, notification.update.availableCommands);
      }
      // Inside a turn: the turn's own path, with its echo filter.
      if (this.#turnFeed !== null) {
        this.#turnFeed(notification);
      } else if (notification.sessionId === this.#agentSession) {
        // **Outside a turn, the held session still speaks** (ADR 0016): with `backgroundSubagents` the
        // turn ends at its result, and the agent's follow-up to a subagent's report — text, tool calls,
        // their permission requests — arrives after it. Recorded and drawn like a turn's, with no prompt
        // to filter an echo of. A load's replay never lands here: `#agentSession` names the new session
        // only once the load has answered. The adapter announces such a turn as an async task ("Claude is
        // working"), so the strip shows that the agent works.
        this.#onUpdate(notification, '', '', notification.sessionId);
      }
      this.#takeChildStep(notification.sessionId, notification.update, 'own');
    });
    // Nothing the process ran survives it, whether it exited, crashed or was closed.
    client.onClosed((reason) => {
      if (this.#handle?.client === client || this.#handle === null) {
        // Before its tasks end: a look in between would find a session that finished its work.
        this.#letGoOfDeadAgent(client, reason);
        this.#stopAllTasks();
        for (const [id, child] of this.#subagents) this.#subagentEnded(id, child, 'stopped');
        this.#subagents.clear();
        this.#resumed.clear();
        this.#children.clear();
        this.#parents.clear();
        // A process that died while idle is not running an old adapter any more.
        if (this.#agentProcess !== null) {
          this.#agentProcess = null;
          this.#emit();
        }
      }
    });
  }

  /**
   * An agent that died between turns holds no session any more. Kept, it counted as loaded: a reset was
   * offered and then failed, and so did the next message. A turn's own end is `#reportFailure`'s.
   *
   * **`gone` when background work ended with it**: the record of interrupted sessions (ADR 0045) keeps a
   * session whose agent died at work, as a reboot ends the agents first. At rest there is nothing to keep.
   */
  #letGoOfDeadAgent(client: AcpClient, reason: Error | undefined): void {
    if (this.#turn || this.#handle?.client !== client) return;
    if (outOfMemoryOf(reason) !== null) {
      this.#noteIdleOutOfMemory(reason);
      return;
    }
    // Set before the process is let go, which ends its tasks.
    this.#setAttachment(
      this.tasksRunning
        ? { status: 'gone', reason: reason?.message ?? 'the agent process ended' }
        : { status: 'none' },
    );
    void this.#retireAfterPrevious();
  }

  /**
   * Memory ran out between turns: a build the agent left running, for example. No prompt is waiting that
   * would report it, so it goes on record here, and the dead process is let go for the next message.
   */
  #noteIdleOutOfMemory(reason: Error | undefined): void {
    const ended = outOfMemoryOf(reason);
    if (ended === null || this.#turn || !this.#handle) return;
    const sessionId = this.#agentSession;
    if (sessionId) this.#record(sessionId, [this.#outOfMemoryEntry(ended, sessionId)]);
    void this.#retireAfterPrevious();
    this.#setAttachment({ status: 'none' });
  }

  #outOfMemoryEntry(ended: AgentOutOfMemoryError, sessionId: SessionId): TranscriptEntry {
    const bytes = ended.peakBytes;
    return turnFailureEntry(this.#now(), { kind: 'memory', ...(bytes === null ? {} : { bytes }) }, sessionId);
  }

  /** Whether `sessionId` is a session this controller holds on its connection: its own, or its turn's. */
  #holds(sessionId: SessionId): boolean {
    return sessionId === this.#agentSession || sessionId === this.#turnSession;
  }

  /**
   * A subagent announced or ended. **Only in a session this controller holds**, or in a child of one: a
   * child of a session nobody here opened has no chat to be shown in, and its questions would have no
   * person to go to. Kept after it ended, so a late update of it is still recognised as its own.
   */
  #takeSubagent(sentIn: SessionId, sent: SubagentUpdate): void {
    // A later run of an ended subagent is the same subagent, under an id of its own (`subagentIdentity`).
    const run = sent.subagentSessionId;
    const update = { ...sent, subagentSessionId: subagentIdentity(run) };
    const parentId = subagentIdentity(sentIn);
    if (update.sessionUpdate === 'subagent_state_update') {
      // **By the child, not by the parent's hold**: after a switch to another conversation the parent is
      // no longer held, and a dropped end would leave the row running and the chat alive for ever.
      const known = this.#children.get(update.subagentSessionId);
      if (known === undefined) return;
      this.#updateTasks(known.parent, (tasks) => foldSubagent(tasks, update, this.#now));
      const session = this.#subagents.get(update.subagentSessionId);
      // The answer to the person's message is the end of its run, and comes right after this.
      if (session?.mine) {
        session.mine.ended = subagentState(update.state);
        return;
      }
      if (session) this.#subagentEnded(update.subagentSessionId, session, subagentState(update.state));
      // A finished child asks nothing more; its row keeps what the person needs to see.
      this.#children.delete(update.subagentSessionId);
      return;
    }
    // What a load replays has ended long ago, and its record is written.
    if (this.#loading === parentId) return;
    const via = this.#children.get(parentId);
    // **Any session opened here, not only the one held now**: a child announced while another conversation
    // is open would otherwise be unknown when its question comes under its parent's id (ADR 0051).
    const ours = this.#holds(parentId) || this.#opened.has(parentId);
    const parent = via?.parent ?? (ours ? parentId : null);
    if (parent === null) return;
    const child = update.subagentSessionId;
    // The agent chose this id. One that is a conversation of its own here is not a subagent of another.
    // Nothing is noted of it, so a question under that id is asked as another session's.
    if (child === parent || this.#holds(child) || this.#opened.has(child) || this.#isForeign(child, parent))
      return;
    this.#children.set(child, { parent, name: update.name, lostOnLoad: update.lostOnLoad === true });
    this.#parents.set(child, { parent, name: update.name });
    this.#updateTasks(parent, (tasks) => foldSubagent(tasks, update, this.#now));
    this.#subagentRuns(child, run, parent, update);
    const early = this.#tasks.get(child);
    if (early === undefined) return;
    this.#tasks.delete(child);
    this.#updateTasks(parent, (tasks) => adoptTasks(tasks, early, child, update.name));
  }

  /**
   * A subagent works: its session is on record and its page says so. A record from an earlier process is
   * continued, so one subagent has one session however often it runs.
   */
  #subagentRuns(id: SessionId, run: SessionId, parent: SessionId, update: SubagentSpawned): void {
    let session = this.#subagents.get(id);
    if (session === undefined) {
      const opened = this.#createSubagent(id, parent, update);
      if (opened === null) return;
      session = {
        ...opened,
        parent,
        name: update.name,
        prompt: this.#delegationOf(id, parent),
        told: false,
        running: null,
        since: '',
        canWrite: opened.bound.canWrite,
        twins: null,
        mine: null,
      };
      this.#subagents.set(id, session);
    } else {
      if (session.running !== null) return;
      session.page = this.#openSubagent!(session.bound) ?? session.page;
    }
    session.running = run;
    session.since = this.#now();
    if (update.prompt !== null) session.prompt = update.prompt;
    this.#tellPrompt(id, session);
    const client = this.#handle?.client;
    const how =
      update.stop === 'close' && client?.supportsCloseSession
        ? 'close'
        : update.stop === 'cancel' || (update.stop === undefined && client?.stopsSubagents)
          ? 'cancel'
          : null;
    session.page.started(how === null ? null : () => this.#stopSubagent(id, how));
  }

  /**
   * Whether the session `id` is on record as somebody else's: a chat of its own, or a subagent of another chat
   * or another agent. Letting this chat's agent claim it would mix two conversations.
   */
  #isForeign(id: SessionId, parent: SessionId): boolean {
    const known = this.#subagents.get(id);
    if (known) return known.parent !== parent;
    // Asked before the chat is attached as well: then what was bound says whose it is.
    const agent =
      this.#agentOf.get(parent) ?? (this.#session?.id === parent ? this.#session.agent : undefined);
    const owner = this.#history?.ownerOf?.(id) ?? null;
    return owner !== null && (owner.parent !== parent || owner.agent !== agent?.id);
  }

  /**
   * The session of a new subagent, on record, and its page. `null`: nobody shows it, or it could not be written.
   * One already on record is this parent's own (`#isForeign`) and is continued.
   */
  #createSubagent(
    id: SessionId,
    parent: SessionId,
    { name, write }: SubagentSpawned,
  ): { bound: SubagentSession; page: SubagentPage } | null {
    const agent = this.#agentOf.get(parent);
    const cwd = this.#sessionCwd.get(parent);
    if (this.#openSubagent === undefined || agent === undefined || cwd === undefined) return null;
    // A supervised chat is held in the mode that asks before each prompt; nothing holds a subagent in one.
    const canWrite =
      write === 'resume' &&
      this.#handle?.client.supportsResumeSession === true &&
      !this.#isSupervised(parent);
    const bound: SubagentSession = { id, cwd, agent, agentChild: true, parent, name, canWrite };
    const page = this.#openSubagent(bound);
    if (page === null) return null;
    const at = this.#now();
    const record = conversationRecord({
      id,
      agent: agent.id,
      agentSource: agent.source ?? 'host',
      agentAccount: agent.account,
      cwd,
      prompt: '',
      at,
      supportsLoadSession: false,
      // What a chat's record says of itself as well: how it can be continued.
      supportsResumeSession: canWrite,
    });
    try {
      this.#create(asAgentChild({ ...record, agentTitle: name }, parent));
    } catch (error) {
      // On record already: it ran in an earlier process, or before this chat was opened again.
      if ((this.#history?.ownerOf?.(id) ?? null) === null) {
        this.#events.onNotice?.(`a subagent's session was not saved: ${describe(error)}`);
        return null;
      }
    }
    return { bound, page };
  }

  /** What the subagent was asked to do, as the call that started it says. */
  #delegationOf(id: SessionId, parent: SessionId): string | null {
    return this.#tasks.get(parent)?.find((task) => task.childSessionId === id)?.prompt ?? null;
  }

  /** The delegation goes first, with the line that says an agent wrote it (`originLine`). */
  #tellPrompt(id: SessionId, session: Subagent): void {
    const { prompt } = session;
    if (prompt === null) return;
    session.prompt = null;
    session.told = true;
    const from = this.#handleCommand?.title ?? this.#command.id;
    this.#tellSubagent(id, session, [
      { kind: 'user', text: `${originLine(from)}\n${prompt}`, at: this.#now(), sessionId: id, prompt: true },
    ]);
  }

  #tellSubagent(id: SessionId, session: Subagent, entries: TranscriptEntry[]): void {
    if (entries.length === 0) return;
    this.#append(id, entries);
    session.page.entries(entries);
  }

  #subagentEnded(id: SessionId, session: Subagent, state: 'completed' | 'failed' | 'stopped'): void {
    if (session.running === null) return;
    session.running = null;
    this.#tellSubagent(id, session, [subagentEnd(id, session.name, state, session.since, this.#now())]);
    session.page.ended();
  }

  /**
   * Write to a subagent of the open session (ADR 0051): over this chat's connection, the only one that may hold
   * it. An agent that does not run is started and given the chat first, as a prompt to the chat would. Resolves
   * when the subagent has answered; what goes wrong is a line in its transcript.
   *
   * Throws, with nothing recorded, when the chat is not the one open here or the subagent takes no message.
   */
  async promptSubagent(child: SubagentSession, text: string, options: SubagentPrompt = {}): Promise<void> {
    const parent = this.#session;
    const body = text.trim();
    if (parent === null || parent.id !== child.parent)
      throw new Error(`session ${child.parent} is not open here`);
    if (this.#rewinding) throw new RewindInProgressError();
    if (this.#movingSession) await this.#movingSession;
    const session = this.#subagents.get(child.id) ?? this.#adoptSubagent(child);
    if (!session?.canWrite || this.#isSupervised(parent.id)) throw new Error(subagentReadOnly());
    if (session.mine !== null) throw new Error('a message to it is being answered; wait or stop it');
    const answer = this.checkAnswer(options.answers ?? null, body, child.id);
    // One that ended with nobody reading it lost its page, and the message may come from a new one.
    if (session.running === null) session.page = this.#openSubagent!(session.bound) ?? session.page;
    const mine: NonNullable<Subagent['mine']> = { body, ended: null };
    session.mine = mine;
    session.twins ??= new TwinUpdates();
    this.#toSubagents += 1;
    const steered = options.steered ? { steered: true as const } : {};
    this.#tellSubagent(child.id, session, [
      {
        kind: 'user',
        text: body,
        at: this.#now(),
        sessionId: child.id,
        prompt: true,
        ...steered,
        ...(answer ? { answers: answer } : {}),
      },
    ]);
    const joined = session.running !== null;
    let ended: 'completed' | 'failed' | 'stopped' | null = joined ? null : 'stopped';
    try {
      const client = await this.#clientFor(parent, child, session);
      // The host's rule about models, as for the chat's own prompt (`#deliver`). A subagent has its own model.
      const block = modelBlock(this.#resumed.get(child.id), this.#modelPolicy);
      if (block !== null) throw new ModelDeniedError(block);
      if (options.cancelled?.() !== true) {
        // Its own row, count and Stop, as when the agent starts it.
        if (!joined)
          this.#takeSubagent(parent.id, {
            sessionUpdate: 'subagent_spawned',
            subagentSessionId: child.id,
            name: session.name,
            task: null,
            prompt: null,
            lostOnLoad: true,
            stop: 'close',
            write: 'resume',
          });
        const answer = client.prompt({ sessionId: child.id, prompt: promptBlocks(body) });
        options.onSent?.();
        const { stopReason } = await answer;
        ended = mine.ended ?? (stopReason === 'cancelled' ? 'stopped' : 'completed');
      }
    } catch (error) {
      ended = mine.ended ?? (joined ? null : 'failed');
      // Gone with the agent: its end is on record, and says so.
      if (this.#subagents.get(child.id) === session)
        this.#tellSubagent(child.id, session, [
          {
            kind: 'system',
            text: fmt(_('The message did not go through: {reason}'), { reason: describe(error) }),
            at: this.#now(),
            sessionId: child.id,
          },
        ]);
    } finally {
      session.mine = null;
      this.#toSubagents -= 1;
      if (ended !== null) this.#endSubagentRun(child.id, session, ended);
      this.#emit();
    }
  }

  #endSubagentRun(id: SessionId, session: Subagent, state: 'completed' | 'failed' | 'stopped'): void {
    // It never started, so its chat knows of nothing that ended. The line is what a restart looks for.
    if (session.running === null) {
      const at = this.#now();
      if (this.#subagents.get(id) === session)
        this.#tellSubagent(id, session, [subagentEnd(id, session.name, state, at, at)]);
      return;
    }
    this.#takeSubagent(session.parent, {
      sessionUpdate: 'subagent_state_update',
      subagentSessionId: id,
      state: state === 'stopped' ? 'cancelled' : state,
    });
  }

  /** A subagent from an earlier process: on record as this chat's, and nothing here has heard of it yet. */
  #adoptSubagent(child: SubagentSession): Subagent | null {
    if (this.#openSubagent === undefined || this.#isForeign(child.id, child.parent)) return null;
    const page = this.#openSubagent(child);
    if (page === null) return null;
    const session: Subagent = {
      bound: child,
      page,
      parent: child.parent,
      name: child.name,
      prompt: null,
      told: true,
      running: null,
      since: '',
      canWrite: child.canWrite,
      twins: null,
      mine: null,
    };
    this.#subagents.set(child.id, session);
    return session;
  }

  /** The connection that holds the chat `parent` and its subagent `child`, ready to take a message for it. */
  async #clientFor(parent: BoundSession, child: SubagentSession, session: Subagent): Promise<AcpClient> {
    // A turn of the chat may be starting the agent right now. It is waited for, not raced.
    while (this.#turn !== null && this.#agentSession !== parent.id)
      await new Promise((resolve) => setTimeout(resolve, ATTACH_POLL_MS));
    // Its process is not looked up again: another one would end what its subagents do.
    const held = this.#agentSession === parent.id && this.#processAlive ? this.#handle : null;
    const attaching = (async () => {
      if (held) return held.client;
      if (this.#attachment.status === 'gone') this.#attachment = { status: 'none' };
      this.#checkFolder(parent);
      const resolve = parent.agent ? this.#resolveAgent : undefined;
      const handle = await this.#connect(resolve ? await this.#commandFor(parent, resolve) : this.#command);
      await this.#bindAgent(handle, parent);
      return handle.client;
    })();
    this.#attaching = attaching;
    let client: AcpClient;
    try {
      client = await attaching;
    } finally {
      if (this.#attaching === attaching) this.#attaching = null;
    }
    if (!client.supportsResumeSession) {
      session.canWrite = false;
      session.page.readOnly();
      throw new Error(subagentReadOnly());
    }
    if (!this.#resumed.has(child.id)) {
      const answer = await withAuthHint('resuming the subagent', () =>
        client.resumeSession({
          sessionId: child.id,
          cwd: child.cwd,
          // Its chat's servers and its chat's rule about the agent's own ones.
          mcpServers: this.#wired(this.#handle, this.#activeMcp(parent.id)),
          ...this.#sessionMeta(parent.id, this.#agentIdOf(parent)),
        }),
      );
      this.#resumed.set(child.id, answer.configOptions ?? null);
    }
    return client;
  }

  /** Its parent goes on. An agent that refuses the call is not asked again. */
  async #stopSubagent(id: SessionId, how: 'close' | 'cancel'): Promise<boolean> {
    const session = this.#subagents.get(id);
    const client = this.#handle?.client;
    if (!session || session.running === null || !client) return false;
    try {
      // Before the answer: a message right behind the stop must resume it again.
      if (how === 'close') this.#resumed.delete(id);
      if (how === 'close') await client.closeSession({ sessionId: session.running });
      else client.cancel({ sessionId: session.running });
      return true;
    } catch (error) {
      this.#events.onNotice?.(`the subagent was not stopped: ${describe(error)}`);
      if (session.running !== null) session.page.started(null);
      return false;
    }
  }

  /**
   * A child session's own updates: its tool calls move its row in the parent's chat, and its transcript goes
   * into its own record.
   */
  #takeChildStep(sentIn: SessionId, sent: SessionUpdate, channel: UpdateChannel): void {
    const sessionId = subagentIdentity(sentIn);
    const session = this.#subagents.get(sessionId);
    const update = session?.bound.canWrite ? childUpdate(sessionId, sent) : sent;
    if (session?.twins?.isNew(channel, update) === false) return;
    if (update.sessionUpdate === 'config_option_update' && this.#resumed.has(sessionId))
      this.#resumed.set(sessionId, update.configOptions);
    if (session) {
      if (session.prompt === null && !session.told)
        session.prompt = this.#delegationOf(sessionId, session.parent);
      this.#tellPrompt(sessionId, session);
      const body = session.mine?.body;
      this.#tellSubagent(
        sessionId,
        session,
        this.#toEntries({ sessionId, update }).filter(
          (entry) => entry.kind !== 'user' || body === undefined || !isEchoOf(entry.text, body),
        ),
      );
    }
    const child = this.#children.get(sessionId);
    const step = child && childStep(update);
    if (child && step) this.#updateTasks(child.parent, (tasks) => foldChildStep(tasks, sessionId, step));
  }

  /** A subagent's scripts and watchers are listed, noted and stopped in its parent's chat (ADR 0016). */
  #takeAsyncTask(sentIn: SessionId, update: AsyncTaskUpdate): void {
    const sessionId = this.#parents.has(subagentIdentity(sentIn)) ? subagentIdentity(sentIn) : sentIn;
    const child = this.#parents.get(sessionId);
    if (child === undefined) {
      this.#updateTasks(sessionId, (tasks) => foldAsyncTask(tasks, update, this.#now));
      return;
    }
    // The owner is who the agent is asked to stop it at: the run that started it, not the one it is filed under.
    const [own, owner] = ofChild(update, sentIn, child.name);
    this.#updateTasks(child.parent, (tasks) => foldAsyncTask(tasks, own, this.#now, owner));
  }

  /**
   * Who a permission request is from: a session this controller holds, a known child (asked in its
   * parent's chat, labelled with its name), or a session it cannot place (`foreign`: a subagent whose
   * spawn has not arrived) — asked in this chat all the same, labelled as such.
   * `owner` is the record the decision is filed in, `null` when this chat holds no session yet.
   *
   * **A request in the chat's own session can still be a child's** (`childOfCall`, ADR 0051): opencode asks
   * for a subagent under the parent's id. An ended child counts too, because it can run again. `child` is
   * the session a grant is kept for, so an "always" given to a subagent never answers its parent.
   */
  #requester(
    asker: unknown,
    toolCallId?: unknown,
  ): {
    readonly owner: SessionId | null;
    readonly child?: SessionId;
    readonly subagent?: string;
    readonly foreign?: true;
  } {
    const held = this.#agentSession ?? this.#turnSession ?? this.#session?.id ?? null;
    if (typeof asker !== 'string') return { owner: held, foreign: true };
    const identity = subagentIdentity(asker);
    const sessionId = this.#children.has(identity) ? identity : asker;
    const known = this.#children.get(sessionId);
    if (known !== undefined) return { owner: known.parent, child: sessionId, subagent: known.name };
    const child = childOfCall(toolCallId, this.#parents.keys());
    const of = child === null ? undefined : this.#parents.get(child);
    if (child !== null && of) return { owner: of.parent, child, subagent: of.name };
    // Another session's call that nobody announced: asked as such, never taken for the chat's own.
    const other = otherSessionOfCall(toolCallId, sessionId);
    if (other !== null)
      return { owner: this.#holds(sessionId) ? sessionId : held, child: other, foreign: true };
    return this.#holds(sessionId) ? { owner: sessionId } : { owner: held, foreign: true };
  }

  #foldCall(sessionId: SessionId, update: SessionUpdate): void {
    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
      const { messageId } = update as { messageId?: unknown };
      if (!this.#cancelRequested) this.#steerWaits.wrote(typeof messageId === 'string' ? messageId : null);
      return;
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
    let calls = this.#callFacts.get(sessionId);
    if (!calls) this.#callFacts.set(sessionId, (calls = new Map()));
    const facts = mergeCallFacts(calls.get(update.toolCallId), update);
    if (facts && setsReminder(facts)) this.#reminders = true;
    // A finished call is let go of: its task, if it was one, is over, and nothing else needs its fields.
    if (update.status === 'completed' || update.status === 'failed') {
      calls.delete(update.toolCallId);
      if (this.#moving?.call === update.toolCallId) {
        const { moved, sure, title } = this.#moving;
        const lost = !moved && update.status === 'failed' && !this.#cancelRequested;
        // Failed while the agent is still being asked: whose doing that was, its answer says.
        if (lost && !sure) this.#moving.failed = true;
        else {
          this.#endMoving();
          if (lost) this.#noteMove(sessionId, 'lost', title);
        }
      }
      // A cancel ends the call as well, and then no next step reads the message.
      if (!this.#cancelRequested && this.#steerWaits.ended(update.toolCallId)) this.#emit();
    } else if (facts) {
      calls.set(update.toolCallId, facts);
      if (update.sessionUpdate === 'tool_call' && this.#steerWaits.started(update.toolCallId)) this.#emit();
    }
    this.#updateTasks(sessionId, (tasks) => foldToolCall(tasks, update, this.#now, facts));
  }

  /**
   * Forget a session's tasks. The adapter drops its own task list without a word when it reloads a
   * session or its Claude process dies, while the connection stays open; a list kept across that would
   * spin for ever. Deleted, not stopped: a task announced again after a reload is a live one.
   */
  #forgetTasks(sessionId: SessionId): void {
    this.#callFacts.delete(sessionId);
    // **A running child session's row survives.** AIR's form never announces a child again after a
    // load (`native-subagents.js`), so forgetting it would lose a subagent that still works and may still
    // ask; its own state update ends it. Not so where the agent goes silent about it (`lostOnLoad`): its
    // row would run for ever. Every other row goes, as the adapter's own list does.
    const before = this.#tasks.get(sessionId) ?? [];
    const kept = before.filter(
      (task) =>
        task.childSessionId !== undefined &&
        !isTaskOver(task.state) &&
        this.#children.get(task.childSessionId)?.lostOnLoad === false,
    );
    for (const [child, known] of [...this.#children]) {
      if (known.parent === sessionId && !kept.some((task) => task.childSessionId === child)) {
        this.#children.delete(child);
        const session = this.#subagents.get(child);
        // It may still work, but nothing more is heard of it.
        if (session) this.#subagentEnded(child, session, 'stopped');
      }
    }
    if (kept.length === before.length) return;
    if (kept.length > 0) this.#tasks.set(sessionId, kept);
    else this.#tasks.delete(sessionId);
    if (this.#session?.id === sessionId) this.#emitTasks();
  }

  #updateTasks(sessionId: SessionId, fold: (tasks: readonly AgentTask[]) => readonly AgentTask[]): void {
    const before = this.#tasks.get(sessionId) ?? [];
    const after = fold(before);
    if (after === before) return;
    this.#tasks.set(sessionId, after);
    this.#noteTasks(sessionId, before, after);
    if (this.#session?.id === sessionId) this.#emitTasks();
  }

  /** What the transcript says about it: a script or watcher ended, the agent went on by itself. */
  #noteTasks(sessionId: SessionId, before: readonly AgentTask[], after: readonly AgentTask[]): void {
    // An update names its session itself: only one this chat opened has a record it may write to.
    if (!this.#opened.has(sessionId)) return;
    // What a load replays has ended long ago, and its line is written.
    if (this.#loading === sessionId) return;
    const said = this.#woke.get(sessionId) ?? { lastReason: null, endUnanswered: false };
    const ends = endedNotes(before, after);
    this.#note(sessionId, ends);
    const woke = wokeNote(before, after, said);
    const ownTurnOver = before.some(
      (task) =>
        task.kind === 'turn' &&
        !isTaskOver(task.state) &&
        !after.some((one) => one.id === task.id && !isTaskOver(one.state)),
    );
    // The agent's own turn starts or ends: what it wrote before is a whole message.
    if ((woke !== null || ownTurnOver) && this.#turnSession !== sessionId) {
      this.#callFacts.delete(sessionId);
      this.#flushNotes(sessionId);
    }
    // Right under "the script finished", why the agent goes on is already said.
    if (woke && !this.#endNoted.has(sessionId)) this.#note(sessionId, [woke]);
    if (woke)
      this.#woke.set(sessionId, {
        lastReason: (woke.event === 'woke' && woke.reason) || said.lastReason,
        endUnanswered: false,
      });
    else if (ends.length > 0) this.#woke.set(sessionId, { ...said, endUnanswered: true });
  }

  /** Record lines about background work, or hold them while they would split what the agent writes. */
  #note(sessionId: SessionId, notes: readonly TaskNote[]): void {
    if (notes.length === 0) return;
    const at = this.#now();
    const lines = notes.map((task) => ({
      kind: 'system' as const,
      text: taskNoteRecord(task),
      at,
      sessionId,
      task,
    }));
    this.#heldNotes.set(sessionId, [...(this.#heldNotes.get(sessionId) ?? []), ...lines]);
    if (!this.#midAnswer(sessionId)) this.#flushNotes(sessionId);
  }

  #flushNotes(sessionId: SessionId): void {
    this.#writing.delete(sessionId);
    const lines = this.#heldNotes.get(sessionId);
    if (lines === undefined) return;
    this.#heldNotes.delete(sessionId);
    this.#record(sessionId, lines);
    if (lines.at(-1)?.task?.event === 'ended') this.#endNoted.add(sessionId);
  }

  /**
   * Whether the agent is in the middle of a message or a tool step. Only while a turn runs, the person's
   * or its own: after it nothing says that a message ended, and a line must not wait for ever.
   */
  #midAnswer(sessionId: SessionId): boolean {
    const working =
      this.#turnSession === sessionId ||
      (this.#tasks.get(sessionId) ?? []).some((task) => task.kind === 'turn' && !isTaskOver(task.state));
    return working && (this.#writing.has(sessionId) || (this.#callFacts.get(sessionId)?.size ?? 0) > 0);
  }

  /** An update that starts something new ends the message before it: the lines that waited go first. */
  #beforeUpdate(sessionId: SessionId, update: SessionUpdate): void {
    const { sessionUpdate } = update;
    const chunk = sessionUpdate === 'agent_message_chunk' || sessionUpdate === 'agent_thought_chunk';
    if (!chunk && sessionUpdate !== 'tool_call') return;
    const { messageId } = update as { messageId?: unknown };
    const message = chunk ? `${sessionUpdate} ${typeof messageId === 'string' ? messageId : ''}` : null;
    if (message !== null && this.#writing.get(sessionId) === message) return;
    this.#writing.delete(sessionId);
    if (!this.#midAnswer(sessionId)) this.#flushNotes(sessionId);
    if (message !== null) this.#writing.set(sessionId, message);
  }

  /**
   * End one background task. Only one its agent announced as stoppable, so an agent without async tasks
   * is never asked. The row says "Stopping" until the agent reports the end; `false` when it refused.
   */
  async stopTask(taskId: string): Promise<boolean> {
    const sessionId = this.#session?.id;
    const task = sessionId && this.#tasks.get(sessionId)?.find((one) => one.id === taskId);
    // It ended as the button was pressed: there is nothing the agent failed to do.
    if (task && isTaskOver(task.state)) return true;
    if (!sessionId || !task || !this.#handle || !task.canStop || task.stopping) return false;
    const { owner } = task;
    this.#updateTasks(sessionId, (tasks) => markStopping(tasks, taskId, true));
    let stopped = false;
    try {
      stopped = await this.#handle.client.stopAsyncTask(
        owner
          ? { sessionId: owner.sessionId, asyncTaskId: owner.taskId }
          : { sessionId, asyncTaskId: taskId },
      );
    } catch (error) {
      this.#events.onNotice?.(`the task was not stopped: ${describe(error)}`);
    }
    if (stopped) return true;
    this.#updateTasks(sessionId, (tasks) => markStopping(tasks, taskId, false));
    // The agent also refuses a task that ended while it was asked.
    const now = this.#tasks.get(sessionId)?.find((one) => one.id === taskId);
    return now === undefined || isTaskOver(now.state);
  }

  #stopAllTasks(): void {
    for (const sessionId of [...this.#tasks.keys()]) {
      this.#updateTasks(sessionId, (tasks) => stopRunning(tasks, null, this.#now));
      this.#flushNotes(sessionId);
    }
  }

  #emitTasks(): void {
    this.#events.onTasks?.(this.tasks);
    // A changed server list waits for background work, and its tooltip says so.
    if (this.#mcpWaited !== this.#mcpWaits()) this.#emitMcp();
  }

  /** The command the process was started from: that is the login a limit is about. */
  #handleAgent(): string {
    const { id, account } = this.#handleCommand ?? this.#command;
    return agentKey(id, account);
  }

  /** Fold a `usage_update` of a held session; redraw only when something the view reads moved. */
  #takeUsage(sessionId: SessionId, update: SessionUpdate): void {
    if (update.sessionUpdate !== 'usage_update') return;
    // The memory tells every subscriber, this chat included, when it changed.
    this.#limitMemory.take(this.#handleAgent(), update);
    const before = this.#usage?.sessionId === sessionId ? this.#usage.usage : NO_SESSION_USAGE;
    const after = foldUsage(before, update);
    if (after === before) return;
    this.#usage = { sessionId, usage: after };
    if (this.#session?.id === sessionId) this.#emitUsage();
  }

  /**
   * Forget the limits of the agent this chat runs, because the process is replaced on a changed login or
   * command: a limit the old login reported may belong to another account (subscription vs API key).
   */
  #forgetLimits(): void {
    if (this.#handleCommand) this.#limitMemory.forget(this.#handleAgent());
  }

  #emitUsage(): void {
    this.#events.onUsage?.(this.usage);
  }

  /** Persist, then hand the same lines to the surface. Persistence first: a crash keeps the work. */
  #record(sessionId: SessionId, entries: TranscriptEntry[]): void {
    if (entries.length === 0) return;
    this.#endNoted.delete(sessionId);
    this.#append(sessionId, entries);
    // Recorded always, drawn only for the chat on screen: a turn that is being stopped after the person
    // left it keeps filling its own record, and none of that belongs in the pane they went to.
    if (isOnScreen(sessionId, this.#session?.id ?? null)) this.#events.onEntries(entries);
  }

  // ─── the connection ────────────────────────────────────────────────────────────────────────

  /**
   * One process per window, started on the first prompt, reused for every turn after it.
   *
   * **A failure here is a sentence, not an exception.** `openAgent` rejects for a binary that is not
   * on PATH, a handshake that times out, a protocol version lotsman does not implement, and — through
   * `withAuthHint` — for `auth_required`, whose remedy is `lotsman auth` in a terminal this window does
   * not have (plan §6, trap 1). All four become `AgentAttachment: 'failed'` with the message, which is
   * what the composer puts under the entry, so the person reads what to do instead of watching a
   * spinner that will never resolve.
   */
  async #connect(launcher: AgentCommand): Promise<AgentClientHandle> {
    const command = this.#withContextLimit(launcher);
    // A session recorded on the other copy of the agent (host vs bundled) keeps its history in that
    // copy's database, so the live process is replaced rather than prompted about a session it never held.
    if (this.#handle && this.#handleCommand && !sameCommand(this.#handleCommand, command)) {
      this.#forgetLimits();
      this.#retireAfterPrevious();
    }
    // An agent whose list, or whose own servers, are fixed at start (Pi, opencode) gets a change as a new
    // process; the session is loaded again below, by `#bindAgent`. Not while work runs in the background: it
    // would end with the process.
    if (
      this.#handle &&
      this.#handle.client.supportsLoadSession &&
      !this.tasksRunning &&
      resumePending(this.#mcpSpawned, this.#mcpFixed(command.id) ?? [])
    )
      this.#retireAfterPrevious();
    // A loop: a restart may queue another retirement while this one is awaited.
    while (this.#retiring) {
      const retiring = this.#retiring;
      await retiring;
      if (this.#retiring === retiring) this.#retiring = null;
    }
    if (this.#handle) return this.#handle;
    if (this.#connecting) return this.#connecting;
    const connecting = (async () => {
      this.#setAttachment({ status: 'attaching' });
      const mcp = this.#activeMcp(this.#session?.id ?? null);
      const fixed = this.#mcpFixed(command.id);
      const plain = withClaudeBackground(command, this.#inheritedEnv);
      const handle = await this.#open({
        // Only the process sees the server list; `#handleCommand` stays the launcher, so a toggle never
        // reads as a different agent and retires the process.
        ...(this.#limits
          ? {
              command: plain,
              limited: {
                limits: this.#limits,
                servers: mcp,
                allow: (call: RelayCall, signal: AbortSignal) => this.#allowHostTool(call, signal),
              },
            }
          : {
              command: withMcpEnv(plain, mcp),
              mcpHold: this.#mcpHold(this.#session?.id ?? null, command),
            }),
        session: this.#session?.id ?? null,
        gate: this.#gate(),
        concurrentPermissions: this.#inlinePermissions,
        // The AIR task and subagent updates (ADR 0016): this controller maps each child session to its
        // parent chat and listens for the connection's lifetime, which is what declaring them needs.
        airExtensions: true,
        // The agent's stderr is not a transcript line — it is the agent talking to itself, and
        // `AGENTS.md` keeps it off stdout for the same reason. The notice channel is where it goes.
        onLog: (line) => this.#events.onNotice?.(`[agent] ${line}`),
        onNotice: (message) => this.#events.onNotice?.(message),
        onSpawn: (close) => {
          // Before the handshake — which is the entire reason `onSpawn` exists: there must be no interval
          // in which a process exists that nobody can end.
          this.#processAlive = true;
          this.#reminders = false;
          this.#agentProcess = { agentId: command.id, since: this.#now() };
          this.#spawnedClose = close;
          this.#events.onCloser?.(close);
        },
      });
      this.#handle = {
        client: handle.client,
        close: handle.close,
        ...(handle.agentGroup === undefined ? {} : { agentGroup: handle.agentGroup }),
        ...(handle.keepTmpFor ? { keepTmpFor: handle.keepTmpFor } : {}),
        ...(handle.wire ? { wire: handle.wire } : {}),
        ...(handle.toolsListed ? { toolsListed: handle.toolsListed } : {}),
      };
      this.#mcpSpawned = fixed;
      this.#watchTasks(handle.client);
      this.#handleCommand = command;
      this.#agentName = handle.agentInfo;
      this.#setAttachment({ status: 'attached', name: handle.agentInfo });
      return this.#handle;
    })();
    this.#connecting = connecting;
    try {
      return await connecting;
    } catch (error) {
      // Ended for another one that is starting by now: what is noted is that one's.
      if (this.#connecting !== null && this.#connecting !== connecting) throw error;
      this.#connecting = null;
      // A failed handshake leaves no process behind that could be running an old adapter.
      this.#agentProcess = null;
      throw error;
    }
  }

  /**
   * End the live process so another command can take its place. Only between turns (`prompt` refuses a
   * second turn), so nothing is cancelled out from under a person; the sessions the old process held are
   * not held by the new one, which is what the cleared bookkeeping says.
   */
  /**
   * `#retire`, queued behind one still running and recorded in `#retiring`. Two restarts at once (a login
   * and the provider settings, say) would otherwise both return while the first close is still ending,
   * and the next prompt would spawn a process beside the old one; `#connect` waits on `#retiring`.
   */
  /**
   * The launcher with the person's context limit in its environment (ADR 0020). **A running process keeps
   * the limit it started with**: a launcher that differs from the live one only in that limit is the live
   * one, so a changed setting never restarts a conversation behind the person's back — and never makes
   * `#connect` forget the agent's rate limits as if its login had changed.
   */
  #withContextLimit(launcher: AgentCommand): AgentCommand {
    const live = this.#handleCommand;
    if (live && sameCommand(withContextLimit(live, null), withContextLimit(launcher, null))) return live;
    return withContextLimit(launcher, this.#contextLimit?.(launcher.id) ?? null);
  }

  #retireAfterPrevious(): Promise<void> {
    const previous = this.#retiring;
    const retiring = previous ? previous.then(() => this.#retire()) : this.#retire();
    this.#retiring = retiring;
    void retiring.then(() => {
      if (this.#retiring === retiring) this.#retiring = null;
    });
    return retiring;
  }

  async #retire(): Promise<void> {
    const close = this.#handle?.close ?? this.#spawnedClose;
    this.#handle = null;
    this.#handleCommand = null;
    this.#spawnedClose = null;
    this.#connecting = null;
    this.#processAlive = false;
    this.#agentProcess = null;
    this.#agentSession = null;
    this.#mcpHeld.clear();
    this.#mcpSpawned = null;
    this.#configBySession.clear();
    // Whatever was in the air went with the process; its wishes are due again at the next reattach.
    this.#settling.clear();
    for (const sessionId of this.#due.keys()) this.#dropOthers(sessionId);
    this.#clearConfigRow();
    this.#emitConfig();
    this.#stopAllTasks();
    this.#children.clear();
    this.#parents.clear();
    // Awaited, so the replacement does not spawn while the old process is still in SIGTERM → grace
    // with its data directory and locks held. A close that throws is not a reason to refuse the new one.
    try {
      await close?.();
    } catch {
      /* the old process is gone or going; nothing here can act on it */
    }
  }

  /**
   * The gate: the agent's `session/request_permission`, put to a person.
   *
   * **Three shapes of this function, one rule.** With an `onPermission` surface the question goes to
   * the desk, which shows one dialog at a time and queues the rest. Without one — the CLI, a test —
   * the answer is `null`, the protocol's `cancelled`, which is the one answer any gate may give: there
   * was no decision to make, so no option of the agent's was picked. And if the question is *waiting*
   * when the turn dies, `#failClosed` settles it. All three end at the same place: nothing is ever
   * allowed because the agent asked, and nothing is ever left hanging.
   *
   * The turn state moves to `waiting-for-you` around the ask and back when it is answered, which is
   * what puts a Stop button next to a dialog — a dialog with a running turn is not the same thing as a
   * dialog on a window that can no longer act.
   *
   * **A host's rules are read first, and the order inside `toolGate` is the guarantee.** A
   * host-confirmed tool is recognised before any grant is consulted, so an always-allow a person gave
   * earlier in the session cannot answer it; and the host's own yes becomes an `allow_once` and never
   * anything wider. Everything a host narrows is still narrowed here rather than in a surface, because
   * this is the function that writes the option id onto the wire.
   */
  #gate(): ClientGate {
    return {
      // **A read outside the working folder is a question, never a default** (ADR 0013, guardrail 3).
      // Always asked: not after Auto, not after a host's rule, not from a stored grant. Null is the
      // refusal the agent always got; so are no surface to ask, a refusal, a cancel and a failed read.
      readTextFile: async (request) => {
        // The person's yes to one file is not the host's: under its limits no agent reads any.
        if (this.#limits) return null;
        // A subagent's read is the parent chat's question, filed under the parent.
        const sessionId = this.#requester(request.sessionId).owner ?? request.sessionId;
        const found = outsideCandidate(request.path, this.#session?.cwd ?? this.#pending?.cwd ?? null);
        if (found === null) return null;
        const question = outsideReadRequest(sessionId, found.file);
        const asked = this.#supervisedNow(sessionId) ? onceOnly(question) : question;
        const record = (decision: PermissionDecision, how?: 'chat'): void =>
          this.#record(sessionId, [permissionDecisionEntry(asked, sessionId, this.#now(), decision, how)]);
        if (this.#outsideDirs.get(sessionId)?.has(found.dir)) {
          record({ type: 'allowed', optionId: OUTSIDE_ALLOW_ALWAYS }, 'chat');
          return readTextSlice(found.file, request);
        }
        if (!this.#events.onPermission) {
          this.#askedPermissions = true;
          record({ type: 'not-answered', reason: 'dismissed' });
          return null;
        }
        const decision = await this.#ask(asked);
        record(
          decision,
          decision.type === 'allowed' && decision.optionId === OUTSIDE_ALLOW_ALWAYS ? 'chat' : undefined,
        );
        if (decision.type !== 'allowed') return null;
        if (decision.optionId === OUTSIDE_ALLOW_ALWAYS) {
          const dirs = this.#outsideDirs.get(sessionId) ?? new Set<string>();
          dirs.add(found.dir);
          this.#outsideDirs.set(sessionId, dirs);
        }
        return readTextSlice(found.file, request);
      },
      permission: (asked: RequestPermissionRequest) =>
        this.#limits ? this.#refuseOwnTool(asked) : this.#decide(asked),
    };
  }

  /**
   * The agent asks about something of its own, under limits that leave it nothing of its own. The host's tools
   * do not come this way (`#allowHostTool`), so this is refused without asking the person, and said.
   */
  #refuseOwnTool(asked: RequestPermissionRequest): string | null {
    const { title } = toolRefOf(asked);
    const sessionId = this.#requester(asked.sessionId, asked.toolCall?.toolCallId).owner;
    const optionId = narrowestReject(asked.options ?? [])?.optionId;
    const decision: PermissionDecision =
      optionId === undefined ? { type: 'not-answered', reason: 'dismissed' } : { type: 'declined', optionId };
    if (sessionId !== null)
      this.#record(sessionId, [permissionDecisionEntry(asked, sessionId, this.#now(), decision)]);
    this.#events.onNotice?.(`refused under the limits of the app: ${title}`);
    return optionId ?? null;
  }

  /**
   * One call of a host's tool, held by the relay until this answers. The same path as an agent's question, so
   * `hostConfirmed`, the host's gate, a grant for the chat and the card mean the same for every agent.
   */
  async #allowHostTool(call: RelayCall, signal: AbortSignal): Promise<boolean> {
    const sessionId = this.#turnSession ?? this.#agentSession;
    if (sessionId === null) return false;
    const chosen = await this.#decide(relayRequest(sessionId, call), call);
    return chosen === RELAY_ONCE && !signal.aborted;
  }

  async #decide(asked: RequestPermissionRequest, call?: RelayCall): Promise<string | null> {
    // **Whose question it is, from the request's own session id** (ADR 0016). A session this
    // controller holds asks in its chat; a known subagent's child session asks in its parent's chat,
    // labelled with the subagent's name; a session it cannot place asks here too, labelled "from
    // another session". **Only the chat's own sessions may be answered by Auto or a stored grant**:
    // the person chose those for this conversation's turns, not for work they cannot see.
    const from = this.#requester(asked.sessionId, asked.toolCall?.toolCallId);
    const sessionId = from.owner;
    const subagent = from.subagent;
    const supervised = this.#supervisedNow(sessionId);
    const offered = supervised ? onceOnly(asked) : asked;
    // The card and the line name the subagent already. An agent that asks under the parent's id puts the
    // name into the title as well.
    const title = asked.toolCall?.title;
    const request =
      subagent !== undefined && from.child !== offered.sessionId && typeof title === 'string'
        ? { ...offered, toolCall: { ...offered.toolCall, title: withoutChildName(title, subagent) } }
        : from.child !== undefined && this.#subagents.get(from.child)?.bound.canWrite
          ? // Asked under its own id, for work the person gave it: the call as its transcript names it.
            {
              ...offered,
              toolCall: {
                ...offered.toolCall,
                toolCallId: callIdOfChild(from.child, offered.toolCall.toolCallId),
              },
            }
          : offered;
    const elsewhere = subagent !== undefined || from.foreign === true;
    const label = from.foreign ? `another session ${from.child ?? String(request.sessionId)}` : subagent;
    // **The gate's return value is an option id or `null`, not a decision.** `PermissionGate` is
    // typed that way and the typing is the guardrail: a gate cannot answer "yes", only "this id
    // the agent offered" or "nothing", and `answerFor` is where that becomes the protocol object.
    const answer = (decision: PermissionDecision, how?: 'auto'): string | null => {
      if (sessionId !== null) {
        this.#record(sessionId, [
          permissionDecisionEntry(request, sessionId, this.#now(), decision, how, label),
        ]);
      }
      const asking = subagent === undefined ? undefined : this.#subagents.get(from.child ?? '');
      if (asking && from.child !== undefined)
        this.#tellSubagent(from.child, asking, [
          permissionDecisionEntry(request, from.child, this.#now(), decision, how),
        ]);
      // `answerFor` is the one place the decision becomes a protocol object. The gate needs the id
      // and not the object, so it is read back out of the `selected` outcome — and a
      // `cancelled` outcome has no id, which is the same fact as `null`.
      const outcome = answerFor(decision).outcome;
      return outcome.outcome === 'selected' ? outcome.optionId : null;
    };
    this.#reportHostTools();
    // **Both titles count for the host's rules**: the name in front is the model's to choose, so taking it
    // off must not hide a tool the host confirms itself.
    const sent = toolRefOf(asked);
    const ref = call
      ? relayToolRef(call)
      : { ...sent, names: [...new Set([...sent.names, ...toolRefOf(request).names])] };
    // The same projection the desk will make of the same request — one pure function of one
    // message, so there is no second opinion to drift, and `host-tools.ts` decides over exactly
    // the options a dialog could have shown.
    // Read from the line Lotsman wrote on the turn's prompt, like the transcript does.
    const answering = parseOrigin(this.#turnText)?.from.session;
    const about: Pick<
      PermissionView,
      'subagent' | 'childSession' | 'foreign' | 'changeNotShown' | 'answering' | 'hostTool'
    > = {
      ...(subagent !== undefined ? { subagent } : {}),
      ...(subagent !== undefined && from.child !== undefined ? { childSession: from.child } : {}),
      ...(from.foreign ? { foreign: true as const } : {}),
      ...(answering !== undefined ? { answering } : {}),
      ...(call ? { hostTool: { server: call.server, tool: call.tool, input: call.input } } : {}),
      // No tool line in this chat shows a subagent's call, so the card says when nothing shows the change.
      ...(elsewhere && lacksChange(request) ? { changeNotShown: true as const } : {}),
    };
    const view: PermissionView = { ...permissionView(request), ...about };
    const gate = toolGate({
      view,
      ref,
      sessionId: sessionId ?? undefined,
      policy: this.#policy(),
      // A grant is valid for the session that gave it and is never consulted for one from elsewhere.
      grants: elsewhere || supervised ? undefined : this.#grants,
    });
    const refused: PermissionDecision = { type: 'not-answered', reason: 'dismissed' };
    // The host owns this one. lotsman's dialog is not shown, `onPermission` is not called, and the
    // widest answer that can come back out is the agent's own `allow_once`.
    if (gate.type === 'host-confirm') {
      return answer(await this.#waitingForYou(() => this.#hostConfirm(view)));
    }
    // The host's own tool, and the host said it needs no question. Nobody decided, so nothing is recorded.
    if (call && this.#limits && runsUnasked(this.#limits, call))
      return (await this.#hostGate(view)) ? RELAY_ONCE : answer(refused);
    // An always-allow this session already carries. Recorded like any other decision, so the
    // transcript says what was approved and on whose earlier say-so.
    if (gate.type === 'granted') {
      return answer((await this.#hostGate(view)) ? { type: 'allowed', optionId: gate.optionId } : refused);
    }
    // **Auto answers only what `permission-mode.ts` lists, and only after the host's own rules above.**
    // Never an `*_always`, never a reject; the answer is a transcript line like any other decision.
    // A subagent's request is always put to the person: Auto was chosen for the chat's own turns,
    // and a background subagent asks while nobody watches it.
    if (this.#permissionMode === 'auto' && !elsewhere && !supervised) {
      const optionId = autoAllowOption({ ...view, options: [...gate.options] });
      if (optionId !== null)
        return (await this.#hostGate(view)) ? answer({ type: 'allowed', optionId }, 'auto') : answer(refused);
    }
    // No surface can ask: guardrail 2, unchanged. Recorded, because a refusal nobody can see is a
    // policy in the wrong place. `dismissed` rather than a reason of its own, because there was
    // never a dialog for anyone to dismiss — this is the same "nobody chose" as an Escape.
    if (!this.#events.onPermission) {
      this.#askedPermissions = true;
      return answer({ type: 'not-answered', reason: 'dismissed' });
    }
    const decision = await this.#ask(request, gate.options, about);
    if (decision.type !== 'allowed') return answer(decision);
    // **Under `'session'` scope an "always" leaves here as a "once".** `sessionAnswer` swaps the
    // id, lotsman remembers the always itself, and the agent is told about this call only — so the
    // promise ends with the session and with this process, because the memory does.
    const chosen = sessionAnswer(view, decision.optionId, this.#policy()?.alwaysAllow);
    // No turn session means no key to remember it under, which is the fail-closed reading: the
    // narrower id still goes out and the next call asks again. A request from elsewhere is keyed by
    // its own session's id, which no request of this chat's own sessions ever looks up.
    const grantKey = elsewhere ? (from.child ?? request.sessionId) : sessionId;
    if (chosen.remember && typeof grantKey === 'string') this.#grants.allow(grantKey, ref);
    return answer({ type: 'allowed', optionId: chosen.optionId });
  }

  /**
   * The host's unusable tool rules, said once.
   *
   * **At the first question rather than from the constructor**, because `onNotice` is the host's own
   * callback and a controller that called back into a half-built host would be the crash the
   * constructor's own comment records about `onSnapshot`. The first question is also the first moment
   * the report can matter: before one, no rule has failed to match anything.
   */
  #reportHostTools(): void {
    if (this.#hostToolsReported) return;
    this.#hostToolsReported = true;
    for (const problem of hostToolProblems(this.#hostTools)) this.#events.onNotice?.(problem);
  }

  /**
   * The host's gate, for an answer the person is not asked for: Auto, a grant, a tool that needs no question.
   * One that goes to the person passes it in the surface. No gate lets it through; a broken one does not.
   */
  async #hostGate(view: PermissionView): Promise<boolean> {
    const ask = this.#events.onHostGate;
    if (ask === undefined) return true;
    try {
      return (await ask({ id: `g${this.#hostConfirmId++}`, view })) === true;
    } catch {
      return false;
    }
  }

  /**
   * The host's own dialog, and what its answer means.
   *
   * **Every path that is not an explicit `true` is a decline**: no callback, a throw, a rejected
   * promise, anything that is not the boolean. A host that marked a tool as needing its own
   * confirmation and cannot confirm it has not confirmed it, and lotsman has no dialog to fall back on
   * for such a tool by construction.
   */
  async #hostConfirm(view: PermissionView): Promise<PermissionDecision> {
    this.#askedPermissions = true;
    const ask = this.#events.onHostConfirm;
    if (ask === undefined) return hostConfirmDecision(view, false);
    let confirmed = false;
    try {
      confirmed = (await ask({ id: `h${this.#hostConfirmId++}`, view })) === true;
    } catch {
      confirmed = false;
    }
    const decision = hostConfirmDecision(view, confirmed);
    // A yes that could only have been answered with a lasting approval is not answered at all. The
    // host is owed the reason, or it looks like its dialog was ignored.
    if (confirmed && decision.type !== 'allowed') this.#events.onNotice?.(HOST_CONFIRM_NO_ONCE_NOTE());
    return decision;
  }

  /**
   * One question, from the desk to the surface and back.
   *
   * **The state move happens once, not per queued question.** `permission-asked`/`permission-answered`
   * bracket the whole *ask*, which may cover three queued requests — the window is waiting for the
   * person either way, and going `thinking → waiting → thinking` between them would make the composer
   * flicker for no reason. It also means the bracketing cannot nest: a second request arriving while a
   * dialog is up finds `#ask` already running and only joins the queue.
   */
  async #ask(
    request: RequestPermissionRequest,
    narrowed?: readonly PermissionOption[],
    from?: Pick<
      PermissionView,
      'subagent' | 'childSession' | 'foreign' | 'changeNotShown' | 'answering' | 'hostTool'
    >,
  ): Promise<PermissionDecision> {
    this.#askedPermissions = true;
    return this.#waitingForYou(() => this.#desk.ask(request, narrowed, from));
  }

  /**
   * The bracket around a wait for a person — lotsman's dialog or the host's, because the window is
   * waiting either way.
   *
   * Factored out of `#ask` when the host's own confirmation arrived: a host dialog that left the turn
   * in `thinking` would be a modal with no Stop button next to it, and the depth counter is what keeps
   * the move from nesting across queued questions.
   */
  async #waitingForYou<T>(run: () => Promise<T>): Promise<T> {
    if (this.#askDepth === 0) this.#move({ kind: 'permission-asked' });
    this.#askDepth += 1;
    try {
      return await run();
    } finally {
      this.#askDepth -= 1;
      if (this.#askDepth === 0) this.#move({ kind: 'permission-answered' });
    }
  }

  /**
   * The desk's one seam, and the only place this controller talks to the surface about a question.
   *
   * **The surface is called when the question reaches the front, not when it arrived.** That is the
   * whole reason the desk exists: three requests arriving at once produce three `show` calls in
   * arrival order, one dialog, and no question shown before the one in front of it has been answered.
   *
   * **The id goes back through `answer(questionId, responseId)`, never straight into the wire.** The
   * surface resolves with whatever the dialog reported, and the desk decides what that means *and
   * which question the answer belongs to* — so a dismissal arriving as `"close"`, an id the agent
   * never sent, and an answer for a question that is no longer the open one all fail closed on their
   * way past here.
   */
  #present(question: PermissionQuestion): void {
    const ask = this.#events.onPermission;
    if (ask === undefined) {
      // No surface: answered here rather than left hanging. The gate already short-circuits this
      // case, so reaching it would be a bug in the wiring — failing closed is still the right answer.
      this.#desk.answer(question.id, null);
      return;
    }
    void (async () => {
      let responseId: string | null = null;
      try {
        responseId = (await ask(question)) ?? null;
      } catch {
        // A surface that throws has not answered. A null id is the dismissal reading, so the question
        // fails closed instead of taking the turn down with it.
        responseId = null;
      }
      this.#desk.answer(question.id, responseId);
    })();
  }

  /**
   * Nobody chose, for a reason only the caller knows, and the question is on screen.
   *
   * **This is how the window names its own ending.** `stop()` and `shutdown()` call the fail-closed
   * path themselves, but the *widget* is the window's, and the window is what knows whether the
   * person pressed Stop or closed the window — two answers that are both `cancelled` over the wire and
   * are not the same sentence in a transcript. Calling this before taking the dialog down is what
   * makes the reason `window-closed` rather than the vaguer `dismissed` the dialog's own close would
   * produce, and it makes that independent of which microtask runs first.
   *
   * A no-op when nothing is open, so a caller does not have to ask.
   */
  dismissPermission(reason: NotAnsweredReason): void {
    this.#failClosed(reason);
  }

  /**
   * Ask the gate a fixture question and answer it, for `LOTSMAN_APP_PERMISSION`.
   *
   * **It goes through `#ask` and `answerFor`, not around them** — same desk, same projection, same
   * decision logic — so a screenshot of the staged dialog is a screenshot of the gate's behaviour. It
   * deliberately does *not* go through `#gate`'s recording half: no transcript line is written for a
   * request no agent made, because the transcript is a record of what happened and this did not.
   *
   * **The option ids are the schema's own kinds with fixture ids**, because the *kinds* are what the
   * projection reads and a fixture with invented kinds would exercise nothing. All four kinds are on
   * the wire here, which is the point: a dialog photographed with only two buttons would not show that
   * lotsman relays the `*_always` kinds, nor the three things that makes them safe — that they are added
   * in `orderOptions`' order (`reject_once` first, so libadwaita's own focus fallback is a decline),
   * that only `allow_once` carries `SUGGESTED`, and that the labels are lotsman's four short sentences
   * with the agent's own wording demoted to one caption line in the body.
   *
   * Resolves with the answer that was reached, so a caller can log it; nothing in the window waits on
   * it, and no protocol object is sent anywhere — there is no agent on the wire for this one.
   */
  async stagePermissionRequest(): Promise<RequestPermissionResponse> {
    const request: RequestPermissionRequest = {
      sessionId: this.#turnSession ?? this.#session?.id ?? 'staged',
      toolCall: {
        toolCallId: 'staged-1',
        status: 'pending',
        title: 'Write src/hello.ts',
        kind: 'edit',
        locations: [{ path: 'src/hello.ts', line: 12 }],
        rawInput: {
          path: 'src/hello.ts',
          content: "export const hello = () => 'world';\n",
        },
      },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow-always', name: 'Always allow in this session', kind: 'allow_always' },
        { optionId: 'reject-once', name: 'Decline', kind: 'reject_once' },
        { optionId: 'reject-always', name: 'Always decline in this session', kind: 'reject_always' },
      ],
    };
    return answerFor(await this.#ask(request));
  }

  /** Whether a confirmation card can be shown: it is a transcript line, so it needs a filed session. */
  get confirmationReady(): boolean {
    return this.#persists && this.#session !== null;
  }

  /**
   * Put a fixture confirmation through the real `confirm`, for `LOTSMAN_APP_CONFIRM`.
   *
   * Same rule as `stagePermissionRequest`: the card, the book and the answer are the real ones, so a
   * screenshot shows the gate and not a picture of it. The caller passes the action, so its words come
   * from the same code the real `/run` uses. The staged run only reports that it ran; it
   * runs nothing else, and nothing runs without a yes.
   */
  stageConfirmation(action: ConfirmationAction): {
    readonly id: string;
    readonly done: Promise<ConfirmedRun<string>>;
  } {
    const done = this.confirm(action, () => 'ran');
    // `confirmThen` proposes synchronously, so the card is already in the book here.
    const pending = this.confirmations.pendingIn(WINDOW_SCOPE);
    return { id: pending?.id ?? '', done };
  }

  /**
   * Nobody chose, for a reason this controller knows. **Every fail-closed path is here**, so a new one
   * has nowhere else to go and cannot forget the answer.
   */
  #failClosed(reason: NotAnsweredReason): void {
    if (!this.#desk.busy) return;
    this.#desk.cancel(reason);
  }

  /**
   * Put the agent in front of the session the window is showing.
   *
   * **`session/load`, `session/resume`, or a refusal — never an assumption.** `AcpClient.reattach` asks
   * for `load` when the agent advertised it, falls back to `resume`, and rejects with
   * `UnsupportedCapabilityError` when the agent offers neither (trap 2). That refusal is a *sentence*
   * here, because the alternative — quietly prompting a session the agent has never heard of — ends the
   * turn with an error nobody can act on.
   *
   * **The history an agent replays on load is not recorded, and that is deliberate.** Replaying is what
   * `session/load` is for and it arrives as ordinary `session/update` notifications, but this runs
   * *before* `runTurn` subscribes — and a conversation lotsman already has on disk must not be written to
   * disk a second time. `tests/unit/core/agent-session.test.ts` pins that with the fixture agent,
   * which replays.
   *
   * The attached session is remembered rather than assumed, because one process holds several sessions
   * and a prompt may only go to one of them: a person who switches rows between two turns gets a second
   * `reattach`, not a prompt aimed at the wrong conversation.
   */
  async #bindAgent(handle: AgentClientHandle, session: BoundSession): Promise<void> {
    if (this.#agentSession === session.id) {
      // A pick still on its way goes out before the prompt. No tick when there is none.
      if (this.#isDue(session.id)) await this.#settle(session.id);
      return;
    }
    // Cleared *before* the request, not after: the agent is between sessions while the load is in
    // flight (that replay takes seconds on a cold agent), and the old row must not sit there through
    // it. Until the answer arrives the row is the waiting one (`#shownRow`), or none. The old session's list is not lost, though: `#configBySession` still has it.
    this.#clearConfigRow();
    this.#emitConfig();
    this.#forgetTasks(session.id);
    this.#sessionCwd.set(session.id, session.cwd);
    this.#agentOf.set(
      session.id,
      session.agent ?? {
        id: this.#command.id,
        source: this.#source,
        ...(this.#command.account === undefined ? {} : { account: this.#command.account }),
      },
    );
    let answer: Awaited<ReturnType<AgentClientHandle['client']['reattach']>>;
    this.#loading = session.id;
    try {
      answer = await withAuthHint('attaching to the session', () =>
        handle.client.reattach(session.id, {
          cwd: session.cwd,
          ...(this.#mcpServers || this.#isSupervised(session.id)
            ? { mcpServers: this.#wired(handle, this.#activeMcp(session.id)) }
            : {}),
          ...this.#sessionMeta(session.id, this.#agentIdOf(session)),
        }),
      );
    } finally {
      this.#loading = null;
    }
    this.#agentSession = session.id;
    // The process may have been started for another one: then the folder is both of theirs.
    handle.keepTmpFor?.(session.id);
    this.#opened.add(session.id);
    this.#mcpHeld.set(session.id, this.#mcpNames(session.id, session.agent?.id));
    this.#emitMcp();
    this.#dropOthers(session.id);
    // **Once per reattach, before the prompt.** Marked first, so the row never shows the agent's default
    // in between. Nothing else re-applies a wish: a model the agent moves to later stays for as long as this
    // process holds the session, or the two would take turns for ever (ADR 0049).
    const told = this.#beforeAnswer(session.id);
    const ranOn = this.#reported.get(session.id)?.model;
    this.#markWanted(session.id);
    this.#takeConfigOptions(answer.configOptions, session.id);
    if (this.#isDue(session.id)) await this.#settle(session.id);
    // What somebody picked for this chat is theirs: if it is denied now, the entry says so.
    const free = !session.agentChild && this.#wanted.get(session.id)?.model === undefined;
    if (free && this.#mustMove(session.id, ranOn)) await this.#moveToAllowed(session.id);
    told();
  }

  /**
   * Hold what a session last ran on and what is picked for it, before an agent that starts anew is heard;
   * call the answer once the picks were put to it. It says in the conversation when the session came back on
   * something else that nobody picked. **It only says so**: what a session ran on is no pick (ADR 0049).
   */
  #beforeAnswer(sessionId: SessionId): () => void {
    const last = this.#reported.get(sessionId) ?? {};
    // Read now: a pick of "default" is forgotten as soon as it was taken.
    const picked = this.#wanted.get(sessionId) ?? {};
    return () => {
      const options = this.#configBySession.get(sessionId) ?? null;
      const now = reportedIn(options);
      // The model first, and alone: its effort levels are its own.
      const field = WANTED_FIELDS.find(
        (each) => last[each] !== undefined && now[each] !== undefined && last[each] !== now[each],
      );
      if (field === undefined || picked[field] !== undefined || this.#rewinding) return;
      const control = controlFor(projectConfigOptions(options), field);
      if (!control) return;
      const [before, after] = [labelOf(control, last[field]!), currentLabel(control)];
      if (before !== after)
        this.#record(sessionId, [cameBackEntry(this.#now(), sessionId, field, before, after)]);
    };
  }

  /**
   * Take one `session/update` and apply it to the options, if it is one of the two that mean
   * something to the row. `applyConfigUpdate` returns `undefined` for every other update, which is
   * what makes this safe to call for each of them without filtering first.
   *
   * **It never touches what the person wants** (`#wanted`): this is the agent's own word, its fallback to
   * another model included (ADR 0043).
   *
   * **An update arriving while a set is in flight is held back, and the set's answer wins.** Both carry
   * the same thing — the agent's options — and the answer is the one the schema says is the state
   * *after* the change, so it is the later word on the wire about the value the person just picked.
   * Applying the update first would put the row on an intermediate state and then move it again a
   * moment later, which is a dropdown that changes under the pointer twice for one click.
   *
   * The cost, stated rather than hidden: an agent-side change to a *different* option that lands in
   * that window is not shown until the next answer or the next `session/load`. Correcting it would
   * need a merge between a notification and an answer about a list neither of them is authoritative
   * for, and the whole rule in this file is that the agent's full list is the truth — so the whole
   * list wins, and it is the later one. An answer without a list, or a refusal, says nothing about the
   * options; then the held update is the latest word and is taken.
   */
  #takeConfigUpdate(update: SessionUpdate): void {
    const next = applyConfigUpdate(this.#configOptions, update);
    if (next === undefined) return;
    if (this.#agentSession !== null && this.#settling.has(this.#agentSession)) {
      this.#heldOptions = next;
      return;
    }
    const before = this.#modelInUse()?.currentValue ?? null;
    this.#takeConfigOptions(next, this.#agentSession);
    this.#noteFallback(before);
  }

  /** The model control as the agent last reported it, or `undefined`. */
  #currentModel(): ConfigControl | undefined {
    return projectConfigOptions(this.#configOptions).find((control) => control.category === MODEL_CATEGORY);
  }

  #modelId(): string | null {
    const value = this.#currentModel()?.currentValue;
    return typeof value === 'string' ? value : null;
  }

  /**
   * Say in the conversation that the agent moved the session to another model during a turn (a safeguard
   * fallback, `/model`): the row above the composer changes silently. A person's own pick never lands here:
   * its set answers with the new list, so an update that follows it changes nothing.
   */
  #noteModelSwap(sessionId: SessionId, before: ConfigControl | undefined): void {
    const now = this.#currentModel();
    if (!before || !now || before.currentValue === now.currentValue) return;
    this.#record(sessionId, [modelSwapEntry(this.#now(), sessionId, currentLabel(now))]);
  }

  /**
   * Take an agent-reported option list as the new truth, cache it against the session it was about,
   * and redraw the row.
   *
   * **`sessionId` is the session the answer was *about*, not the one on screen.** They differ exactly
   * when a set or a load is answered for a session the person has since navigated away from, and the
   * cache is what makes coming back to that session show its real options instead of a blank row.
   * `null` there means "nobody can say", and then nothing is cached and nothing is drawn.
   *
   * `null` and `[]` are stored apart for the same reason as above: "the agent has not answered" and
   * "the agent has nothing to offer" are different reasons for an empty row, and only one of them is
   * fixed by the next turn.
   */
  #takeConfigOptions(
    options: SessionConfigOption[] | null | undefined,
    sessionId: SessionId | null,
    { cache = false }: { cache?: boolean } = {},
  ): void {
    const list = Array.isArray(options) ? options : null;
    // What a new chat shows next time, so only `session/new`'s answer: it carries the values a new
    // session STARTS with. A set or a load answers with the values one chat ended on, and a new chat
    // showed those (say Opus) and then started on the agent's default (Sonnet), because only a pick
    // is sent. Written for the command that gave it.
    if (cache && list !== null && this.#handleCommand && this.#configCache) {
      try {
        this.#configCache.write(this.#handleAgent(), list);
      } catch (error) {
        this.#events.onNotice?.(`the options cache could not be written: ${describe(error)}`);
      }
    }
    if (sessionId !== null && list !== null) {
      this.#configBySession.delete(sessionId);
      this.#configBySession.set(sessionId, list);
      // Drop the oldest, not an arbitrary one: `Map` keeps insertion order, and re-inserting moves a
      // session to the end, so this is insertion order == least recently answered.
      for (const oldest of this.#configBySession.keys()) {
        if (this.#configBySession.size <= CONFIG_MEMORY_LIMIT) break;
        if (oldest === sessionId) continue;
        this.#configBySession.delete(oldest);
      }
      // With wishes still to be put, these are the agent's own defaults: `#sendDue` notes what comes of them.
      if (!this.#isDue(sessionId)) this.#noteReported(sessionId);
    }
    // An answer about another session is cached and not drawn. See `#rowSession` for which session the
    // row is allowed to be about: it takes *both* the window's binding and the agent's, so an answer
    // that arrives after the person clicked away cannot repopulate the row they left.
    if (sessionId !== null && sessionId !== this.#rowSession()) return;
    // An answer that moved something clears the refusal: a sentence saying "that did not change" under a
    // dropdown showing the value it *did* change to is a contradiction on screen. One that repeats what
    // is there (Claude and opencode push the list again after a set) must not wipe a sentence nobody read.
    if (!sameValues(this.#configOptions, list)) this.#configError = null;
    this.#configOptions = list;
    this.#emitConfig();
  }

  /**
   * Set one option through `session/set_config_option`, and redraw from the answer.
   *
   * **The one door, not two.** The agent can be asked through `session/set_mode` as well, and opencode
   * keeps the two in step; lotsman uses only the option door, because the `mode` option is the one the
   * row draws and a second path is a second way for the row and the agent to disagree.
   *
   * **A pick is never dropped without a trace** (ADR 0049). It goes out now, or after the set that is in
   * the air, or with the next prompt when no agent holds the session yet; and one the agent does not offer
   * is said on the row. The model and the effort are also kept for this session (`#want`), including when
   * the value is the one already in use: the person chose it now, where before the agent had. Any other
   * option re-selected at its current value sends nothing.
   *
   * **A refusal is both shown and logged, and the two say different things.** The row gets a fixed
   * English sentence — "the agent did not change this, its previous value is still in use" — because
   * that is the part a person can act on, and `configAfterSet` is what decides it: the controls stay
   * exactly as the agent last answered them and nothing else moves. The agent's own message goes to the
   * notice channel, because it is written for whoever is debugging it (ids, error codes) and belongs in
   * the log rather than in a caption under a model dropdown.
   */
  async setConfigOption(controlId: string, value: string): Promise<void> {
    const { options } = this.#shownRow();
    const control = findControl(projectConfigOptions(options), controlId);
    if (!control) {
      this.#events.onNotice?.(`"${controlId}" was not set to "${value}": no such option is known here yet`);
      return;
    }
    if (control.category === AGENT_MODE_CATEGORY && this.#isSupervised(this.#session?.id ?? null)) {
      this.#configError = SUPERVISED_NOTE();
      this.#emitConfig();
      return;
    }
    if (configRequest(control, value) === null) {
      this.#configError = unofferedSentence([value]);
      this.#emitConfig();
      return;
    }
    if (this.#choosingBeforeStart()) {
      this.#pendingChoices.set(controlId, value);
      this.#configError = null;
      this.#emitConfig();
      return;
    }
    const session = this.#session;
    if (session === null) return;
    const field = wantedFieldOf(options, controlId);
    if (field !== null) this.#want(session.id, field, value);
    else if (!this.#pickOther(session.id, controlId, value, isConfigChange(this.configRow, controlId, value)))
      return;
    await this.#settleOrWait(session.id, field === 'model');
  }

  /** Flip a boolean option (a switch). Same single door as `setConfigOption`; never kept for the session. */
  async setConfigSwitch(controlId: string, on: boolean): Promise<void> {
    const changes = isSwitchChange(this.configRow, controlId, on);
    if (this.#choosingBeforeStart()) {
      if (!changes) return;
      this.#pendingChoices.set(controlId, on);
      this.#emitConfig();
      return;
    }
    const session = this.#session;
    if (session === null || !this.#pickOther(session.id, controlId, on, changes)) return;
    await this.#settleOrWait(session.id, false);
  }

  /** Queue a pick that is not kept. While a set is in the air "no change" is not known, so it is queued too. */
  #pickOther(sessionId: SessionId, controlId: string, value: string | boolean, changes: boolean): boolean {
    if (this.#agentSession !== sessionId || (!changes && !this.#settling.has(sessionId))) return false;
    this.#dueOf(sessionId).others.set(controlId, value);
    return true;
  }

  /** The person picked `value` for `field`: keep it for this session, and have it sent. */
  #want(sessionId: SessionId, field: WantedField, value: string): void {
    const wanted = this.#wanted.get(sessionId) ?? {};
    const { fields } = this.#dueOf(sessionId);
    const before = fields.get(field);
    fields.set(field, { undo: before ? before.undo : wanted[field] });
    this.#storeWanted(sessionId, { ...wanted, [field]: value });
  }

  #storeWanted(sessionId: SessionId, wanted: WantedOptions): void {
    const before = this.#wanted.get(sessionId) ?? {};
    this.#wanted.set(sessionId, wanted);
    if (WANTED_FIELDS.every((field) => before[field] === wanted[field])) return;
    try {
      this.#saveWanted(sessionId, wanted);
    } catch (error) {
      this.#events.onNotice?.(`the chosen model and effort could not be saved: ${describe(error)}`);
    }
  }

  /**
   * Note which model and effort the agent named for a session, when they are not the ones on its record. An
   * answer that names neither says nothing, so what is there stays.
   */
  #noteReported(sessionId: SessionId): void {
    const now = reportedIn(this.#configBySession.get(sessionId) ?? null);
    const before = this.#reported.get(sessionId) ?? {};
    if (now.model === undefined && now.effort === undefined) return;
    if (WANTED_FIELDS.every((field) => now[field] === before[field])) return;
    this.#reported.set(sessionId, now);
    try {
      this.#saveReported(sessionId, now);
    } catch (error) {
      this.#events.onNotice?.(`the model and effort in use could not be saved: ${describe(error)}`);
    }
  }

  /** `wanted` with `field` set, or without it for `undefined`. */
  #rewant(sessionId: SessionId, field: WantedField, value: string | undefined): void {
    const { [field]: _old, ...rest } = this.#wanted.get(sessionId) ?? {};
    this.#storeWanted(sessionId, value === undefined ? rest : { ...rest, [field]: value });
  }

  #dueOf(sessionId: SessionId): DueOptions {
    let due = this.#due.get(sessionId);
    if (!due) this.#due.set(sessionId, (due = { fields: new Map(), others: new Map() }));
    return due;
  }

  /**
   * Picks that are not kept end with the process, and with the load of the session, they were made for. A
   * `mode` still queued then would otherwise reach the next agent: a permission given to one process and
   * carried to another (ADR 0049, guardrail 1).
   */
  #dropOthers(sessionId: SessionId): void {
    const others = this.#due.get(sessionId)?.others;
    if (!others || others.size === 0) return;
    const names = [...others].map(([id, value]) => `${id}=${String(value)}`).join(', ');
    others.clear();
    this.#events.onNotice?.(`not sent, the agent they were picked for is gone: ${names}`);
  }

  /** What the person wants is due again: a process that just took the session over knows none of it. */
  #markWanted(sessionId: SessionId, which: readonly WantedField[] = WANTED_FIELDS): void {
    const wanted = this.#wanted.get(sessionId) ?? {};
    const { fields } = this.#dueOf(sessionId);
    for (const field of which) {
      if (wanted[field] !== undefined && !fields.has(field)) fields.set(field, null);
    }
  }

  #isDue(sessionId: SessionId): boolean {
    const due = this.#due.get(sessionId);
    return this.#settling.has(sessionId) || (due !== undefined && due.fields.size + due.others.size > 0);
  }

  /** Send a pick now when the agent holds the session; else show it waiting. Starts nothing. */
  async #settleOrWait(sessionId: SessionId, model: boolean): Promise<void> {
    if (this.#handle && this.#agentSession === sessionId) {
      await this.#settle(sessionId);
      return;
    }
    this.#configError = null;
    // The banner was about the model the person just left.
    if (model) this.#limitNotices.delete(sessionId);
    this.#emit();
    this.#emitConfig();
  }

  get permissionMode(): PermissionMode {
    return this.#permissionMode;
  }

  /**
   * Choose how this chat answers permission questions. Kept for this chat in memory, and as the default
   * the next new chat starts with — the host persists that default, never the session record.
   */
  setPermissionMode(mode: PermissionMode): void {
    if (this.#staysManual(mode)) return;
    if (mode === this.#permissionMode) return;
    this.#permissionMode = mode;
    this.#defaultPermissionMode = mode;
    if (this.#session) this.#modeBySession.set(this.#session.id, mode);
    this.#events.onPermissionMode?.(mode, true);
  }

  /**
   * The mode a waiting new chat starts in, for that chat only: unlike `setPermissionMode` it never
   * becomes the default the next new chat starts with, and the host is told it was not chosen, so it
   * persists nothing. A main session's proposed start sets it (ADR 0021); the person may still change
   * it on the card. Does nothing once the chat has a session.
   */
  chooseNewChatMode(mode: PermissionMode): void {
    if (this.#staysManual(mode)) return;
    if (!this.#pending || mode === this.#permissionMode) return;
    this.#permissionMode = mode;
    this.#events.onPermissionMode?.(mode, false);
  }

  /**
   * The mode of the open session only, set by the host: never the default of the next chat, and nothing is
   * persisted. A session Lotsman continues by itself starts in Manual this way, whatever the default is, and
   * goes to Auto only after the person said so (ADR 0045).
   */
  setSessionMode(mode: PermissionMode): void {
    if (!this.#session || this.#staysManual(mode)) return;
    this.#modeBySession.set(this.#session.id, mode);
    if (mode === this.#permissionMode) return;
    this.#permissionMode = mode;
    this.#events.onPermissionMode?.(mode, false);
  }

  /** The host's rules, plus lotsman remembering an "always" itself where the surface says "in this chat". */
  #policy(): HostToolPolicy | undefined {
    // Under limits the call is held here, so there is no agent that could remember an "always".
    if (this.#limits) return { ...this.#hostTools, alwaysAllow: 'session' };
    if (!this.#inlinePermissions || this.#hostTools?.alwaysAllow !== undefined) return this.#hostTools;
    return { ...this.#hostTools, alwaysAllow: 'session' };
  }

  /** True while the row on screen is a new chat's cached one: there is no agent to ask yet. */
  #choosingBeforeStart(): boolean {
    return this.#pending !== null && this.#configOptions === null && this.#cachedForNewChat() !== null;
  }

  /**
   * Send what is due for a session, one set at a time, until nothing is: **the model first**, because the
   * effort levels on offer depend on it, then the effort, then the rest. Joins the loop that already runs.
   * Resolves with the wishes the agent did not offer; they stay on record, since it may offer them again.
   */
  #settle(sessionId: SessionId): Promise<UnofferedWish[]> {
    const handle = this.#handle;
    if (!handle || this.#agentSession !== sessionId) return Promise.resolve([]);
    const running = this.#settling.get(sessionId);
    if (running) {
      this.#emitConfig();
      return running.done;
    }
    let finish!: (unoffered: UnofferedWish[]) => void;
    const done = new Promise<UnofferedWish[]>((resolve) => (finish = resolve));
    this.#settling.set(sessionId, { handle, done });
    void this.#sendDue(sessionId, handle)
      .catch((error: unknown) => {
        // Only a surface's callback can throw here. A prompt waits on this promise, so it must settle.
        this.#events.onNotice?.(`the chosen options were not all sent: ${describe(error)}`);
        if (this.#settling.get(sessionId)?.handle === handle) this.#settling.delete(sessionId);
        return [];
      })
      .then(finish);
    return done;
  }

  async #sendDue(sessionId: SessionId, handle: AgentClientHandle): Promise<UnofferedWish[]> {
    const mine = (): boolean => this.#handle === handle && this.#agentSession === sessionId;
    const shown = (): boolean => this.#rowSession() === sessionId;
    const due = this.#dueOf(sessionId);
    const unoffered: UnofferedWish[] = [];
    const missing: string[] = [];
    let refused = false;
    if (shown()) this.#configError = null;
    this.#emitConfig();
    while (mine()) {
      const controls = projectConfigOptions(this.#configBySession.get(sessionId));
      const field = WANTED_FIELDS.find((candidate) => due.fields.has(candidate));
      if (field === undefined) {
        const other = due.others.entries().next().value;
        if (other === undefined) break;
        const [id, value] = other;
        due.others.delete(id);
        const control = findControl(controls, id);
        const request =
          control === undefined
            ? null
            : typeof value === 'boolean'
              ? configSwitchRequest(control, value)
              : configRequest(control, value);
        if (!control || request === null) missing.push(String(value));
        else if (control.currentValue !== value) {
          if ((await this.#sendConfig(sessionId, handle, control, value, true)) !== 'set') refused = true;
        }
        continue;
      }
      const wish = this.#wanted.get(sessionId)?.[field];
      const pick = due.fields.get(field) ?? null;
      const control = controlFor(controls, field);
      const value = wish === undefined ? null : resolveOffered(control, wish);
      if (wish === undefined || !control || value === null) {
        due.fields.delete(field);
        // An agent without a "default" entry has nothing to hand back.
        if (wish !== undefined && isAgentDefault(wish)) this.#rewant(sessionId, field, undefined);
        else if (wish !== undefined) unoffered.push({ field, value: wish });
        continue;
      }
      const before = control.currentValue;
      let outcome: 'set' | 'refused' | 'lost' = 'set';
      if (before !== value) {
        outcome = await this.#sendConfig(sessionId, handle, control, value, pick !== null);
        // The process went away: the wish waits for the next one.
        if (outcome === 'lost') break;
        const now = controlFor(projectConfigOptions(this.#configBySession.get(sessionId)), field);
        // Answered without an error, and nothing moved: a refusal in other words.
        if (outcome === 'set' && now?.currentValue === before) outcome = 'refused';
        else if (outcome === 'set' && now && now.currentValue !== value) missing.push(wish);
        // The effort is the new model's now: its own default, unless the person wants another.
        if (outcome === 'set' && field === 'model' && this.#wanted.get(sessionId)?.effort !== undefined) {
          if (!due.fields.has('effort')) due.fields.set('effort', null);
        }
      }
      const kept = isAgentDefault(value) ? undefined : value;
      if (this.#wanted.get(sessionId)?.[field] !== wish) {
        // Picked again while this one was in the air: still due, and what was just set is what a refusal
        // of the new one goes back to.
        if (outcome === 'set') due.fields.set(field, { undo: kept });
        continue;
      }
      due.fields.delete(field);
      // On this model by the person's choice, so a rewind has no fallback to take back.
      if (outcome === 'set' && field === 'model') this.#fallbacks.delete(sessionId);
      if (outcome === 'set') this.#rewant(sessionId, field, kept);
      else {
        refused = true;
        if (pick !== null) {
          this.#rewant(sessionId, field, pick.undo);
          // A pick refused right after a reattach: the wish it replaced has not been put to this process.
          if (pick.undo !== undefined) due.fields.set(field, null);
        }
      }
    }
    if (this.#settling.get(sessionId)?.handle === handle) this.#settling.delete(sessionId);
    if (this.#handle === handle) this.#noteReported(sessionId);
    if (shown() && mine()) {
      const names = [...unoffered.map((wish) => wish.value), ...missing];
      if (refused) this.#configError = _(REFUSED);
      else if (names.length > 0) this.#configError = unofferedSentence(names);
    }
    this.#emitConfig();
    return unoffered;
  }

  /**
   * One `session/set_config_option`, and what its answer does. `'refused'` is the agent's own no, `'lost'`
   * a connection that ended first. The agent's words go to the log; the row gets a sentence (`REFUSED`).
   */
  async #sendConfig(
    sessionId: SessionId,
    handle: AgentClientHandle,
    control: ConfigControl,
    value: string | boolean,
    picked: boolean,
  ): Promise<'set' | 'refused' | 'lost'> {
    this.#heldOptions = null;
    try {
      const answer = await handle.client.setConfigOption({
        sessionId,
        configId: control.id,
        value: configValue(control, value),
      });
      if (this.#handle !== handle) return 'lost';
      const known = this.#configBySession.get(sessionId) ?? [];
      this.#takeConfigOptions(
        Array.isArray(answer.configOptions)
          ? answer.configOptions
          : (this.#heldOptions ?? withChoices(known, new Map([[control.id, value]]))),
        // Filed for the session it was about, and drawn only while that one is on screen.
        sessionId,
      );
      if (picked) {
        // The dialog's own remedy was taken: what it said was about the model the person just left.
        if (this.#rowSession() === sessionId) this.#forgetRefusal();
        // The banner was about the model just left; another option (a mode, an effort) keeps it.
        if (control.category === MODEL_CATEGORY) this.#limitNotices.delete(sessionId);
      }
      this.#emit();
      return 'set';
    } catch (error) {
      this.#events.onNotice?.(`session/set_config_option was refused: ${describe(error)}`);
      if (this.#handle !== handle || !(error instanceof RpcError)) return 'lost';
      if (this.#heldOptions !== null) this.#takeConfigOptions(this.#heldOptions, sessionId);
      return 'refused';
    }
  }

  /**
   * The session the config row is allowed to show, or `null` when it is allowed to show nothing.
   *
   * **Both bindings have to agree, and that is the whole of BLOCKER-1's fix.** The agent's answer is
   * about the session *the agent holds*; the row is drawn under the session *the window has open*. They
   * are the same session until a person clicks another row — selecting a session starts nothing (plan
   * §6), so the agent keeps holding the old one for as long as nobody prompts, and every answer that
   * lands in that gap is about a conversation that is no longer on screen.
   *
   * So the row is only ever about one session, and an answer that arrives late is *cached* against its
   * own session rather than dropped: it is still true, and `bind` puts it back when that session returns.
   */
  #rowSession(): SessionId | null {
    const shown = this.#session?.id ?? null;
    return shown !== null && shown === this.#agentSession ? shown : null;
  }

  /**
   * `LOTSMAN_APP_CONFIG`: set one option the way a person picking it would, once the agent is bound.
   *
   * **Through `setConfigOption`, not around it.** The hook exists because the devtools plane cannot
   * operate a dropdown (see `hooks.ts`), so the screenshot has to be of the real path or it proves
   * nothing — same argument as `stagePermissionRequest` and the same gate it goes through.
   *
   * **It sends the prompt first if no turn has run, because there is no agent before one.** The
   * process starts on the first prompt (plan §6), so `LOTSMAN_APP_CONFIG` alone would have no agent to ask.
   * `LOTSMAN_APP_PROMPT` supplies the prompt, so the hook adds no text of its own.
   */
  async stageConfigOption(controlId: string, value: string, prompt?: string): Promise<void> {
    if (this.#agentSession === null) {
      if (!this.#session && !this.#pending) {
        this.#events.onNotice?.('LOTSMAN_APP_CONFIG: no session is open, so there is no option to set');
        return;
      }
      await this.prompt(prompt ?? 'Answer with one short sentence.');
    }
    await this.setConfigOption(controlId, value);
  }

  /**
   * A turn that could not run.
   *
   * **Three endings, and the first two are decided by whether a prompt ever left.** One that went away
   * mid-turn has no answer and no future: the state is `gone` and the transcript gets the plan's line,
   * because inventing an `end_turn` for a dead agent is the fabrication §6 forbids. One that never got
   * going — a bad command, a handshake that timed out, `auth_required`, an agent that can neither load
   * nor resume (trap 2) — has no turn to report, so the state goes back to `idle` and the reason lives on
   * the attachment, where the composer shows it beside the button that will not work. The third is a
   * prompt that went out and came back refused — `#reportModelRefusal` below, and it is neither of the
   * two, because the agent is still there. Any other `RpcError` to a sent prompt is the fourth: the agent
   * answered with an error, so the turn ends with that answer on record and the process stays attached.
   *
   * An agent that died *during* the handshake counts as the second case, for the same reason: no prompt
   * was ever sent, so a transcript line claiming "the agent exited during this turn" would be about a
   * turn that did not run.
   *
   * **The kind is computed once, from the turn state, and used for both branches.** `#promptSent` is
   * read *before* anything can clear it, which is why the classification is hoisted: the whole of issue
   * #2 was a refusal that arrives as the same `-32000` as the login trap and can only be told apart by
   * whether a prompt had gone out. `prompt()` clears the flag after the turn settles, so a value read
   * anywhere later would be `false` and the login trap's advice would be back.
   */
  #reportFailure(error: unknown): void {
    if (this.#endedTurn) {
      // The person stopped it, and it ended with its process: no failure of the agent's to report.
      this.#move({ kind: 'turn-ended', stopReason: null, cancelledBy: this.#cancelKind() });
      return;
    }
    const message = describe(error);
    // Refused by lotsman before anything left: the agent is alive and attached, the turn is over, and
    // the transcript says why the message has no answer.
    if (error instanceof ImagesNotAcceptedError) {
      const sessionId = this.#turnSession;
      const line = { kind: 'system' as const, at: this.#now(), text: IMAGES_REFUSED_PREFIX };
      // No session yet (the first message of a chat): there is no record to write to, only a pane.
      if (sessionId) this.#record(sessionId, [{ ...line, sessionId }]);
      else this.#events.onEntries([line]);
      this.#returnPictured(sessionId);
      this.#move({ kind: 'turn-ended', stopReason: null, cancelledBy: 'none' });
      return;
    }
    // An agent that died mid-turn cannot answer a question it sent. Settle the desk before the state
    // moves, so no dialog outlives the window that shows it, and with `agent-gone` as the reason —
    // that is what actually happened, and it is the one reason a person cannot act on. A provider
    // refusal settles it for the same reason (the turn is over, so its question can never be answered);
    // on that path the desk is empty anyway, because the provider answers before it asks for anything.
    this.#failClosed('agent-gone');
    this.#turnFailed = this.#promptSent;
    const kind = failureKind(error, {
      promptSent: this.#promptSent,
      ...(this.#nodeMajor && needsNode(this.#limitAgent()) ? { nodeMajor: this.#nodeMajor() } : {}),
    });
    if (!this.#promptSent) this.#undelivered('missed', kind);
    // `'denied'` joins the two refusals rather than the `!#promptSent` branch below, and the reason is
    // what that branch does *not* do: it would leave the attachment `failed` with `attached: false`,
    // and this refusal is one the person fixes from the model dropdown — the row and its cache have to
    // survive it. The agent is alive and was never asked anything, which is as attached as it gets.
    const reason = agentReason(error);
    if (kind === 'rate-limit') {
      const limit = rateLimitOf(error);
      const retryAfter = limit?.retryAfterSeconds ?? null;
      const usage = limit?.usage === true;
      if (usage) this.#limitMemory.refused(this.#handleAgent(), this.#modelId(), retryAfter);
      const at = this.#now();
      const sentence = rateLimitSentence(retryAfter, Date.parse(at));
      const until = retryAfter === null ? null : new Date(Date.parse(at) + retryAfter * 1000).toISOString();
      const notice = limit?.free
        ? freeModelNotice(kind, at, until)
        : limitNotice(kind, sentence, at, retryAfter, usage);
      if (this.#turnSession) this.#limitNotices.set(this.#turnSession, notice);
      if (this.#promptSent) {
        // The banner's own time: a banner rebuilt from the record is then the same one (`noticeOnRecord`).
        const name = limit?.free ? 'free-limit' : usage ? 'usage-limit' : kind;
        const failure = { kind: name, ...(reason ? { reason } : {}) };
        this.#recordFailure({ ...failure, ...(notice.until ? { until: notice.until } : {}) }, at);
      }
      this.#reportModelRefusal(kind, sentence);
      return;
    }
    const at = this.#now();
    if (
      this.#promptSent &&
      (kind === 'model' || (kind === 'start' && isProviderError(error))) &&
      freeModelInUse(this.#configOptions) !== null
    ) {
      if (this.#turnSession) this.#limitNotices.set(this.#turnSession, freeModelNotice('model', at));
      this.#recordFailure({ kind: 'free-model', ...(reason ? { reason } : {}) }, at);
      this.#reportModelRefusal('model', message);
      return;
    }
    if (isLimitNoticeKind(kind) && this.#turnSession) {
      this.#limitNotices.set(this.#turnSession, limitNotice(kind, message, at, null));
    }
    if (kind === 'model' || kind === 'quota' || kind === 'denied' || kind === 'key') {
      if (this.#promptSent) this.#recordFailure({ kind, ...(reason ? { reason } : {}) }, at);
      this.#reportModelRefusal(kind, message);
      return;
    }
    if (this.#promptSent && error instanceof RpcError) {
      // **Answered, not gone.** A transport that ends rejects the pending prompt with a plain Error
      // ("did not finish", `AcpClient`); an `RpcError` is the agent's own reply, so the process is alive
      // and attached. Retiring it here left the window promising a restart (pi-acp's `/compact` on a
      // short session). The turn ends, the reply goes on record, and the next message uses this process.
      this.#recordFailure({ kind: 'error', ...(reason ? { reason } : {}) });
      this.#move({ kind: 'turn-ended', stopReason: null, cancelledBy: 'none' });
      return;
    }
    if (!this.#promptSent) {
      // Nothing ever left for the agent, so there is no turn to report as gone. `idle` rather than
      // `thinking`, because a turn that never started must not leave the window looking busy — and
      // `thinking` would show a Stop button with nothing to stop.
      this.#setAttachment({ status: 'failed', kind, message });
      this.#move({ kind: 'turn-ended', stopReason: null, cancelledBy: 'none' });
      return;
    }
    const sessionId = this.#turnSession;
    const ended = outOfMemoryOf(error);
    if (sessionId) {
      this.#record(sessionId, [
        ended ? this.#outOfMemoryEntry(ended, sessionId) : agentExitedEntry(sessionId, this.#now(), message),
      ]);
    }
    // **The config row goes with the agent.** Live dropdowns over a process that has exited are controls
    // pointing at nothing: a person would pick a model, the row would accept it, and the request would go
    // into a connection that is closed. The cache goes too, for the same reason — restoring a dead
    // agent's list on the next `bind` would put those controls back on screen with nothing behind them.
    this.#clearConfigRow();
    this.#configBySession.clear();
    this.#emitConfig();
    this.#setAttachment({ status: 'gone', reason: message, ...(ended ? { forMemory: true as const } : {}) });
    this.#move({ kind: 'agent-gone', reason: message });
    // The dead handle is useless and would be reused as if alive; the next prompt starts a fresh agent.
    void this.#retireAfterPrevious();
  }

  /**
   * The agent takes no pictures: the messages with some go back to the entry, and would only be refused
   * again. One without pictures in the same turn was not delivered for their sake, and goes with the next.
   */
  #returnPictured(sessionId: SessionId | null): void {
    const own = this.#turnImages.slice(this.#turnEarlierImages);
    const earlier = this.#turnEarlier.filter((one) => one.pictures > 0);
    const words = earlier.map((one) => one.text);
    if (own.length > 0) words.push(this.#turnText);
    this.#events.onImagesRefused?.(words.filter((part) => part !== '').join('\n\n'), this.#turnImages);
    if (sessionId === null) return;
    const back = this.#turnLines.filter(
      (at, index) =>
        earlier.some((one) => one.at === at) || (own.length > 0 && index >= this.#turnEarlier.length),
    );
    const rest = this.#turnLines.filter((at) => !back.includes(at));
    this.#record(sessionId, [
      deliveryEntry('returned', back, this.#now(), sessionId),
      ...(rest.length > 0 ? [deliveryEntry('missed', rest, this.#now(), sessionId)] : []),
    ]);
  }

  /**
   * A turn that was refused over the **model**, on an agent that is attached and healthy — by the
   * provider (`'model'`, `'quota'`) or, before anything left this process, by the embedding host's own
   * policy (`'denied'`, `#deliver`). All three share this path because they share the remedy: pick a
   * different model and send again.
   *
   * **Everything the `gone` path does is deliberately not done here**, and the list is the design:
   *
   * - **Not `gone`.** The agent handshook, loaded the session and answered; it is a *model* that will
   *   not answer — or, for `'denied'`, one lotsman would not ask. `agentStatus` reads all three kinds as
   *   still attached, which is what keeps Send working for the retry this dialog asks for.
   * - **The config row stays, and so does its per-session cache.** `gone` clears both, and rightly:
   *   live dropdowns over a dead process are controls pointing at nothing. Here the process is alive,
   *   and **the dialog's own button opens the model dropdown** — clearing the row would make the
   *   button open nothing, which is the exact defect the `gone` path exists to prevent turned inside out.
   * - **No `agentExitedEntry` line.** Its sentence is "the agent exited during this turn — the turn was
   *   never answered", and the agent did not exit: it answered. The caller records that answer
   *   (`#recordFailure`) when a prompt was sent; for `'denied'` none was, so nothing is written.
   *
   * `turn-ended` with `stopReason: null` rather than `agent-gone`: the turn *is* over, and the state
   * machine has no other event for a turn that failed without the transport ending. `stopped` is not
   * reachable because `cancelledBy` is `'none'` — nobody pressed Stop and the agent did not abandon
   * the turn; the provider refused it, and the window says so in words rather than in a state name.
   */
  #reportModelRefusal(kind: 'model' | 'quota' | 'rate-limit' | 'denied' | 'key', message: string): void {
    this.#setAttachment({ status: 'failed', kind, message });
    this.#move({ kind: 'turn-ended', stopReason: null, cancelledBy: 'none' });
  }

  /** Put a turn that brought no answer on record, or on the pane alone while the chat has no session yet. */
  #recordFailure(failure: TurnFailure, at = this.#now()): void {
    const sessionId = this.#turnSession;
    const line = turnFailureEntry(at, failure, sessionId ?? undefined);
    if (sessionId) this.#record(sessionId, [line]);
    else this.#events.onEntries([line]);
  }

  #takeCompaction(update: unknown): void {
    const next = foldCompaction(this.#compaction, update);
    if (next === this.#compaction) return;
    this.#turnSaid = true;
    this.#compaction = next;
    this.#emit();
  }

  /** Drop a provider's or the policy's refusal of the last turn; the agent behind it is still attached. */
  #forgetRefusal(): void {
    const failed = this.#attachment;
    if (failed.status !== 'failed' || !this.#handle) return;
    if (!['model', 'quota', 'rate-limit', 'denied', 'key'].includes(failed.kind)) return;
    this.#attachment = { status: 'attached', name: this.#agentName };
  }

  #setAttachment(attachment: AgentAttachment): void {
    this.#attachment = attachment;
    this.#emit();
  }

  #move(event: TurnEvent): void {
    this.#state = transition(this.#state, event);
    this.#emit();
  }

  #emit(): void {
    this.#events.onSnapshot(this.snapshot);
  }

  /** The config row changed. Its own callback, on its own clock — see `onConfig`. */
  #emitConfig(): void {
    this.#events.onConfig?.(this.configRow);
  }

  /**
   * An agent announced its commands for `sessionId`. Remembered for the agent too, under the command it
   * was started from, so the next opened conversation on it can offer them before it starts.
   */
  #takeCommands(sessionId: SessionId, raw: unknown): void {
    const commands = slashCommandsOf(raw);
    this.#commandsBySession.delete(sessionId);
    this.#commandsBySession.set(sessionId, commands);
    for (const oldest of this.#commandsBySession.keys()) {
      if (this.#commandsBySession.size <= CONFIG_MEMORY_LIMIT) break;
      if (oldest === sessionId) continue;
      this.#commandsBySession.delete(oldest);
    }
    this.#rememberCommands(sessionId);
    this.#emitCommands();
  }

  /**
   * File a session's list in the window's memory under its agent **and folder**: a list carries the
   * project's own skills, so another project's conversation must not be offered them. A session whose
   * folder is not known yet (a new one whose `session/new` answer is still being taken) is filed by
   * the caller that learns it.
   */
  #rememberCommands(sessionId: SessionId): void {
    const commands = this.#commandsBySession.get(sessionId);
    const cwd = this.#session?.id === sessionId ? this.#session.cwd : this.#sessionCwd.get(sessionId);
    if (commands === undefined || commands.length === 0 || cwd === undefined) return;
    this.#commandMemory.remember(this.#handleCommand?.id ?? this.#command.id, cwd, commands);
  }

  /** The commands for the chat on screen, when they differ from what the surface was last told. */
  #emitCommands(): void {
    const commands = this.commands;
    if (commands === this.#shownCommands) return;
    this.#shownCommands = commands;
    this.#events.onCommands?.(commands);
  }

  #after(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      // Unref'd so a pending grace timer can never be the reason a process refuses to exit — the same
      // reason `StdioChannel.terminate` unrefs its SIGKILL timer.
      (timer as { unref?: () => void }).unref?.();
    });
  }
}

/** Wishes by value id, then the row's picks by control id on top: what goes to the agent once it answers. */
function mergedChoices(
  options: readonly SessionConfigOption[] | null,
  wanted: WantedOptions,
  picks: ReadonlyMap<string, string | boolean>,
): Map<string, string | boolean> {
  const out = new Map<string, string | boolean>(specChoices(options, wanted));
  for (const [id, value] of picks) out.set(id, value);
  return out;
}

/** Whether two option lists have the same options at the same values. */
function sameValues(a: SessionConfigOption[] | null, b: SessionConfigOption[] | null): boolean {
  if (a === null || b === null || a.length !== b.length) return a === b;
  return a.every((option, index) => {
    const other = b[index];
    return other?.id === option.id && other.currentValue === option.currentValue;
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
