/**
 * The window's half of the session tools (ADR 0021 point 3, ADR 0023): who may reach which session,
 * when a start asks the person, the child and depth limits and the memory check, and the notices a
 * parent session gets.
 *
 * **Pure, and generic over the window.** The desk reads and drives sessions only through `SessionHost`,
 * which the window implements with its chat pool and a test implements with agent sessions on the
 * stand-in fixture. So the rules run under `@gjsify/unit` on Node and GJS without a widget, and the
 * cross-provider path (a main session on one launcher starting a child on another) is the same code in
 * both.
 *
 * **Every call is checked again (guardrail 1).** What the main session *holds* lives here, in memory, and
 * nowhere else: never in a record, never in a file, gone with the process. Holding a session is a scope:
 * it says which sessions `send` and `stop` may name, never what the session may do. A start by a session
 * that is itself a child is asked of the person unless every condition of point 4 holds; the main
 * session's starts run unasked unless `askBeforeStart` is on (the 2026-12-09 amendment of ADR 0021).
 * A child's own permission requests go to the person in its chat, never through here.
 *
 * **The tokens (ADR 0021 point 5, ADR 0023).** A request is served only when it carries the proof of a
 * token this desk knows (`proofOf` in `control-inbox.ts`); without one every session request is refused.
 * The main session's token is given to the desk; every other session's is minted by `issue` when its chat
 * is built, and the proof tells the desk *which* session asks. That session is the parent of what it
 * starts: it reaches its own subtree and nothing else. Only the main session reads the person's other
 * sessions and holds what the person hands over.
 *
 * **A tree with limits, not a ban on grandchildren (ADR 0023).** A session may start children while it is
 * less than `maxDepth` below a root, and at most `maxChildren` of its own run at once. A child inherits
 * nothing from its parent; below the main session a start asks the person by the same rule at every depth.
 *
 * The answers are for a model, in English and not translated, like the tool descriptions.
 */

import { AgentCallBook, DEFAULT_AGENT_CALLS, originLine, type AgentCallLimits } from './agent-calls.ts';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  memoryText,
  FIRST_ACCOUNT,
  agentKey,
  askResult,
  isFreeModel,
  markedAgent,
  namesFor,
  ownMcpMark,
  type McpOffer,
  quotaBlockFor,
  quotaBlocks,
  quotaBlockText,
  type QuotaProviderView,
  PARENT_ON_READER,
  parsePersonAsk,
  type PersonAskOutcome,
  type PersonAsk,
  offeredValues,
  projectConfigOptions,
  resolveOffered,
  ownFolderReach,
  validateNewSessionSpec,
  type FailureKind,
  type NewSessionSpec,
  type OfferedValue,
  type OwnFolderOffer,
  type OwnFolderProblem,
  type OwnFolderWish,
  type SpecContext,
  type DeviceTalk,
  type WireEntry,
  type WireSession,
} from '@lotsman/core';
import {
  archivedIds,
  byRecency,
  failureAtEnd,
  isAgentChild,
  isFavourite,
  labelOf,
  type ListedSession,
  type SessionHead,
  type SessionRecord,
  type TranscriptEntry,
} from '@lotsman/session';

import type { NotContinued } from './continue-sessions.ts';
import { ASK_WAIT_MS, proofMatches, type ControlRequest, type ControlResponse } from './control-inbox.ts';
import { folderAsk, folderDecision, folderProposal, type FolderOutcome } from './folder-proposal.ts';
import type { DeskState } from './interrupted.ts';
import {
  MAX_SERVER_REASON,
  offerLines,
  saidYes,
  serverAsk,
  serverDecision,
  startServers,
  type SwitchedOn,
} from './mcp-reach.ts';
import type { TokenScope } from './main-session.ts';
import type { SessionRoom } from './memory-watch.ts';
import { olderSubagents } from './session-groups.ts';
import {
  chooseSessions,
  isSearch,
  LIST_KEYS,
  listedTitle,
  listWish,
  MODELS_LISTED,
  modelsInUse,
  modelsWith,
  moreData,
  moreLines,
  nearModels,
  wordsOf,
} from './session-list.ts';
import {
  failureKindNamed,
  FOLDER_WAY_ON,
  lostAt,
  lostAtEnd,
  lostReason,
  placeMessages,
  SentMessages,
  type Lost,
  type Placeable,
} from './sent-messages.ts';
import type { MainSessionSettings } from './settings.ts';
import type { HeldStart, WaitingStart } from './waiting-starts.ts';

/** What `lotsman_session_read` and `lotsman_sessions_list` say a session is doing. */
type SessionStatus = 'idle' | 'running' | 'waiting' | 'failed' | 'ended';

/** What the window knows of a live session: one with a chat (and so maybe an agent process) right now. */
export interface LiveSession {
  readonly status: Exclude<SessionStatus, 'ended'>;
  /** Why it failed, for the notice; only with `status: 'failed'`. */
  readonly failure?: FailureKind;
}

/** How a start ended, as the window reports it. `null`: nothing started (declined, abandoned, failed). */
type StartOutcome = string | null;

/** A paired device as `lotsman_sessions_list` names it: what the person sees in the Device row. */
export interface DeskDevice {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  /** From the device's host `info`; absent until it answered. */
  readonly os?: string;
  readonly arch?: string;
  readonly agents?: readonly { readonly id: string; readonly label: string }[];
}

/** What the desk asks of the window. Everything a session tool does goes through one of these. */
export interface SessionHost {
  /**
   * The sessions the window lists, as they are now: the person's own and the main session's children. Without
   * their transcripts: an agent calls a tool every few seconds, in the process that draws the window.
   */
  heads(): readonly ListedSession[];
  /** One of them. */
  head(id: string): ListedSession | undefined;
  /** One session with its transcript, read whole: only for what a line of it answers. */
  record(id: string): SessionRecord | undefined;
  /** The last lines of one session's transcript, without reading the ones before: how its last turn ended. */
  ending(id: string): readonly TranscriptEntry[];
  /** The live state of a session, or `null` when no chat holds it (never opened, or retired). */
  live(id: string): LiveSession | null;
  /** What a start's settings are checked against: the launchers here and the defaults. */
  specContext(): SpecContext;
  /**
   * Open a new chat with `spec` on its settings card and `prompt` as its first message. With `ask`, the
   * card waits for the person, who may change any row before starting; without, the window starts it.
   * `parent` is the session that asked (absent or `null`: the main session, which the window maps to
   * its pin), for the record's display-only `parent` field. `root`: a top-level session the agent chose
   * on purpose; the window then writes no parent at all.
   * `asksFor`: the servers in `spec.mcp` the asking session does not have; the card names them.
   * Resolves with the new session's id once it has one, or `null` when nothing started.
   */
  start(
    spec: NewSessionSpec,
    prompt: string,
    ask: boolean,
    parent?: string | null,
    root?: boolean,
    asksFor?: readonly string[],
  ): Promise<StartOutcome>;
  /**
   * Send to a session: queued behind a running turn, reopened with `session/load` when retired. With
   * `interrupt` a running turn is cancelled for it, as "Send now" does for the person (ADR 0010, point
   * 12): `'interrupting'` then, and the message follows what was queued before it. An agent that takes a
   * message into its running turn is given it instead (ADR 0037): `'steering'`.
   */
  send(id: string, text: string, interrupt?: boolean): 'sent' | 'queued' | 'steering' | 'interrupting';
  /**
   * The folder of `id` when it is not there and its agent would have to be started in it. Absent, or `null`: a
   * message can go out.
   */
  missingFolder?(id: string): string | null;
  /** Cancel the running turn; `false` when none ran. */
  cancel(id: string): boolean;
  /** End the session: cancel what runs and shut its agent down. Its record stays. */
  end(id: string): Promise<void>;
  /**
   * Which live session on the session host filed `request`, by its proof (#353): its agent outlived an
   * earlier window and proves a token this desk never minted. `id` is that session's id now (`null`
   * before its first message). Absent, or `null`: no session there proves it.
   */
  vouch?(request: ControlRequest): Promise<{
    readonly id: string | null;
    readonly scope: TokenScope;
    readonly model?: string | null;
  } | null>;
  /** The paired devices this window lists, for `lotsman_sessions_list`. Absent: no device node. */
  devices?(): readonly DeskDevice[];
  /** Ask this online device for its agents now, for a start before its host answered (#580). */
  agentsOn?(device: string): Promise<NonNullable<DeskDevice['agents']>>;
  /**
   * Start a session on paired device `device` (#317) with an agent key its host offered and a folder
   * there, send `prompt`, and resolve with the new session's id, or `null` when nothing started. The
   * device's host checks `start` or asks its person (plan 4.7), as for the person's own start.
   * `parent` is the asking session, shown under it across devices. Absent: no device node.
   */
  startOn?(
    device: string,
    start: { readonly agent: string; readonly cwd: string },
    prompt: string,
    parent: string | null,
  ): Promise<string | null>;
  /**
   * An agent's message to session `id` on paired device `device` (ADR 0035 §3): that device's host
   * checks the rights it gave this device and its own reach rule, and writes the sender line. `waitMs`
   * `null` sends; a number waits for the reply of that turn. Throws what the device refused.
   */
  talkOn?(
    device: string,
    id: string,
    text: string,
    from: { readonly session: string; readonly label: string },
    waitMs: number | null,
  ): Promise<DeviceTalk>;
  /** The sessions on paired device `device` (`s.list`, its `view` right). */
  listOn?(device: string): Promise<readonly WireSession[]>;
  /** The latest window of a session on paired device `device` (`s.read`). */
  readOn?(device: string, id: string): Promise<readonly WireEntry[]>;
  /** Worktrees Lotsman makes for sessions (ADR 0060). Absent: a start that wants one is refused. */
  readonly ownFolder?: {
    /** What a start in `cwd` could get, or why it gets none. Nothing is made. */
    check(cwd: string, wish: OwnFolderWish): Promise<OwnFolderOffer | OwnFolderProblem>;
    /** The one each session has. */
    bySession(): ReadonlyMap<string, { readonly path: string; readonly branch: string }>;
    /** Whether the worktree of `session` was saved and removed, and a message would bring it back. */
    isAway?(session: string): boolean;
  };
  /** Whether the device has the memory for one more session (ADR 0050). */
  room(): SessionRoom;
  /**
   * A place in the line for a start that asks nobody, while the processor is overloaded (ADR 0063); `null` when it
   * may start at once. Absent: nothing waits.
   */
  holdStart?(about: Omit<WaitingStart, 'id' | 'since'>): HeldStart | null;
  /** Take such a start back. */
  dropStart?(id: string): void;
  /**
   * The mode the agent's own mode option would start a child in (its cached current value), or `null`
   * when the window cannot tell. Only read to decide whether a start asks.
   */
  agentMode(spec: NewSessionSpec): string | null;
  /** The model the main session runs on, or `null` when unknown. For the data tier of `read`. */
  mainModel(): string | null;
  /** The model a live session runs on, or `null` when unknown. Absent: unknown for every session. */
  modelOf?(id: string): string | null;
  /** The data tier of a session's profile, or `null` when it has none the window knows. */
  dataTier(id: string): 'private' | 'public' | null;
  /** The last `last` lines of a session's ACP trace, or `null` when none is kept (LOTSMAN_ACP_TRACE off). */
  trace?(id: string, last: number, filter?: { method?: string; since?: string }): string[] | null;
  /**
   * What an agent last offered (its cached configuration answer: models, efforts, its own modes), or
   * `null` when it has never answered here. A start's model and effort are matched against it.
   */
  offered(agentId: string, account?: string): readonly SessionConfigOption[] | null;
  /** What is remembered of the providers' allowances (ADR 0046). Absent: no hint is given. */
  quota?(): readonly QuotaProviderView[];
  /** Store a session's title, as the person's own rename does. Used for a start's `title`. */
  rename(id: string, title: string): void;
  /**
   * Start session `id` over (ADR 0029) once its running turn has ended: a fresh session takes its place
   * and `note`, when given, is context for the fresh session's first turn. Only files the wish; the host
   * tells the desk the new id with `moved` when the fresh session has one.
   */
  reset(id: string, note: string | null): void;
  /**
   * Ask the person `ask` in session `id`'s chat (ADR 0032) and resolve with what they answered, or a
   * "not answered" when nobody did. Absent: the question is refused.
   */
  ask?(id: string, ask: PersonAsk): Promise<PersonAskOutcome>;
  /**
   * The MCP servers a session has on, by name (ADR 0052); `id` `null` is the main session before it has an
   * id. `null`, or absent: not known, and then it is taken to have the ones on by default.
   */
  mcpOf?(id: string | null): readonly string[] | null;
  /** The servers `agentId`'s own files name for a session in `cwd` (ADR 0052 point 8). Absent: not known. */
  ownMcp?(
    agentId: string,
    cwd: string,
    account?: string,
  ): readonly { readonly name: string; readonly source: string }[];
  /** False when `agentId` starts those whatever Lotsman says. Absent: it keeps to the switch. */
  canHoldOwnMcp?(agentId: string): boolean;
  /**
   * Switch a server on for session `id`, from its next message. Only ever called after the person's yes.
   */
  switchOn?(id: string, server: string): SwitchedOn;
  /**
   * Move session `id` to another account of its agent (ADR 0056), `null` for the agent's own login. Throws why
   * it stayed where it was. Absent: refused.
   */
  changeAccount?(id: string, account: string | null): Promise<void>;
  /**
   * Go on with session `id` in `folder` (ADR 0068); its running turn ends for it. Only ever called after the
   * person's yes. Throws why it stayed. Absent: refused.
   */
  changeFolder?(id: string, folder: string): Promise<void>;
  /** Whether a chat here can show session `id` a question. Absent: `ask` finds out. */
  shows?(id: string): boolean;
}

/** `settings.json` `mainSession.<profile id>`, as far as stage 2 reads it. */
export interface MainSessionLimits {
  /** Folders a start may use without asking. Never inferred: only what is written in the list. */
  readonly roots: readonly string[];
  /** At most this many children of one session run at once. */
  readonly maxChildren: number;
  /** How many levels below a root session a child may be. Absent: `DEFAULT_MAX_DEPTH`. */
  readonly maxDepth?: number;
  /**
   * Whether a session's start asks the person first, for every session (ADR 0023, 2026-12-13
   * amendment). Off: starts run at once; on: the point-4 rule (`startAsksPerson`) decides.
   */
  readonly askBeforeStart: boolean;
  /** Agents talking to agents (ADR 0035): reach and the loop limits. Absent: `DEFAULT_AGENT_CALLS`. */
  readonly agentCalls?: AgentCallLimits;
}

export const DEFAULT_MAX_CHILDREN = 2;
export const DEFAULT_MAX_DEPTH = 2;

/** The limits from a `mainSession` entry; absent: no roots, `DEFAULT_MAX_CHILDREN`, `DEFAULT_MAX_DEPTH`, no question. */
export function mainSessionLimits(
  entry: MainSessionSettings | undefined,
  agentCalls?: Partial<AgentCallLimits>,
): MainSessionLimits {
  return {
    agentCalls: { ...DEFAULT_AGENT_CALLS, ...agentCalls },
    roots: entry?.roots ?? [],
    maxChildren: entry?.maxChildren ?? DEFAULT_MAX_CHILDREN,
    maxDepth: entry?.maxDepth ?? DEFAULT_MAX_DEPTH,
    askBeforeStart: entry?.askBeforeStart ?? false,
  };
}

/** The holder key of the main session: it may ask before it has an id, and its id may change with a new pin. */
const MAIN = '\0main';

/** Who filed a request: the main session, or another session by its id. */
interface Caller {
  readonly main: boolean;
  /** The holder key: `MAIN`, or the session id. */
  readonly key: string;
  /** The session id, when known. */
  readonly id: string | null;
  /** A token that carries `lotsman_ask_person` only (ADR 0032): every session request is refused. */
  readonly askOnly?: boolean;
  /** The model its host reported when it vouched; read when no chat of this window holds the session. */
  readonly model?: string | null;
}

/** A start on its way. `key` and `parent` follow the asking session when that is started over. */
interface StartUnderWay {
  key: string;
  parent: string | null;
  readonly spec: NewSessionSpec;
  /** Its place in the line, while it waits for the processor (ADR 0063). */
  waits: string | null;
}

/** Longer parent chains than this are a bug, not a tree; the walk stops rather than loop. */
const MAX_WALK = 64;
/** `lotsman_session_read` with `trace`: at most this many lines, and this many bytes of them. */
export const TRACE_MAX_LINES = 500;
const TRACE_CAP_BYTES = 64 * 1024;

/** `lotsman_session_read` returns at most this many bytes of the latest answer. */
const READ_CAP_BYTES = 4096;
/** The longest message `send` and `start` take, in characters. */
const MAX_MESSAGE_LENGTH = 64 * 1024;
/** The longest carry-over note a reset takes (ADR 0029): a few sentences, not a transcript. */
export const MAX_RESET_NOTE_LENGTH = 2000;
/** How long a start that asks nobody waits for the new session's id before it answers "pending". */
const START_ANSWER_MS = 20_000;

/**
 * One `ask` waiting on its target. **It waits for the turn that carries its own message**, found by
 * that message's text in the record, not by a count of turns: a session that reopens replays its
 * history into the record, and a message queued behind a running turn goes out only after the
 * target was idle for a moment. Either looked like "a new turn came and went" to a count.
 */
interface TurnWait extends Placeable {
  /** The turn was seen running with the message recorded. */
  started: boolean;
  readonly done: (status: SessionStatus) => void;
}

/**
 * How often a running target's record is read for a wait whose turn has not been seen: a window
 * reads the whole store for it, and a running chat reports a move on every streamed chunk.
 */
const START_CHECK_MS = 1000;

/**
 * Agent mode values that switch the agent's own permission questions off. A rule, not a list of
 * agents: anything that reads as a bypass is one, so a launcher's new spelling of "yolo" still asks.
 */
const BYPASS_MODE = /bypass|yolo|danger|skip.?perm|full.?access|no.?confirm|accept.?all|unsafe/i;

export function isBypassMode(mode: string): boolean {
  return BYPASS_MODE.test(mode);
}

/** The canonical path, or the plain resolved one when it does not exist. */
function canonical(path: string, realpath: (path: string) => string): string {
  try {
    return realpath(path);
  } catch {
    return resolve(path);
  }
}

/** Whether `cwd` is one of `roots` or inside one. Symlinks are followed on both sides. */
export function insideRoots(
  cwd: string,
  roots: readonly string[],
  realpath: (path: string) => string = realpathSync,
): boolean {
  const target = canonical(cwd, realpath);
  return roots.some((root) => {
    const base = canonical(root, realpath).replace(/\/+$/, '') || '/';
    return target === base || target.startsWith(base === '/' ? '/' : `${base}/`);
  });
}

/**
 * Whether starting a child asks the person (ADR 0021 point 4). It does not only when **all** hold: the
 * folder is inside a root, the permission mode is Manual, and the agent's own mode is known and not a
 * bypass mode. A mode the window cannot read asks, because "unknown" is not "safe". The fourth condition
 * of point 4, rights, does not arise in stage 2: a spec carries no profile, so a child has none.
 *
 * `reach`: what a start with a worktree reaches beside its folder (`ownFolderReach`). A folder inside a root can
 * belong to a repository outside of it, and the worktree would bring all of that one along.
 */
export function startAsksPerson(
  spec: NewSessionSpec,
  facts: {
    readonly roots: readonly string[];
    readonly agentMode: string | null;
    readonly realpath?: (path: string) => string;
    readonly reach?: readonly string[];
  },
): boolean {
  if (spec.mode !== 'manual') return true;
  if (facts.agentMode === null || isBypassMode(facts.agentMode)) return true;
  return [spec.cwd, ...(facts.reach ?? [])].some((path) => !insideRoots(path, facts.roots, facts.realpath));
}

/** The text of the latest answer: the agent lines after the last prompt, chunks joined, runs apart. */
export function latestAnswer(record: Pick<SessionRecord, 'turns'>): string {
  return latestAnswerOf(record.turns);
}

/** `latestAnswer` of any line list, another device's transcript window too. */
function latestAnswerOf(turns: readonly { readonly kind: string; readonly text: string }[]): string {
  let start = 0;
  turns.forEach((turn, index) => {
    if (turn.kind === 'user') start = index + 1;
  });
  const runs: string[] = [];
  let run: string[] = [];
  for (const turn of turns.slice(start)) {
    if (turn.kind === 'agent') run.push(turn.text);
    else if (run.length > 0) {
      runs.push(run.join(''));
      run = [];
    }
  }
  if (run.length > 0) runs.push(run.join(''));
  return runs
    .map((text) => text.trim())
    .filter((text) => text !== '')
    .join('\n\n');
}

/**
 * `text` cut to its last `maxBytes` bytes of UTF-8, at a character boundary, with a leading "…" when
 * cut. The end is kept: a child's answer ends with its result.
 */
export function capTail(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return { text, truncated: false };
  const chars = Array.from(text);
  let bytes = encoder.encode('…').length;
  let from = chars.length;
  while (from > 0) {
    const size = encoder.encode(chars[from - 1] ?? '').length;
    if (bytes + size > maxBytes) break;
    bytes += size;
    from--;
  }
  return { text: `…${chars.slice(from).join('')}`, truncated: true };
}

/** The one line a notice says about a session. Templates: no child text ever goes in. */
export function noticeLine(title: string, event: NoticeEvent): string {
  switch (event.type) {
    case 'finished':
      return `Session ${title}: finished.`;
    case 'waiting':
      return `Session ${title}: waiting for the person.`;
    case 'failed':
      return event.kind === 'folder'
        ? `Session ${title}: failed: its folder is no longer there, so its agent was not started. ${FOLDER_WAY_ON}`
        : `Session ${title}: failed: ${event.kind}.`;
  }
}

/**
 * Whether a message was written by Lotsman and not by the person: the lines above and below, and the `[Lotsman]` ones of
 * `mcp-reach.ts`. Only for what is shown as the person's words; nothing is decided by it.
 */
export function isDeskNotice(text: string): boolean {
  return text
    .split('\n')
    .every((line) => /^(\[Lotsman\] |Sub-session "|Proposed session .*: |Session .*: )/.test(line));
}

/** The notice key of a moved line: a session id has no space in it, so it meets none. */
const movedKey = (id: string): string => `moved ${id}`;

/** The notice a holder gets when a session it holds was started over (ADR 0029): the id it knew is past. */
export function movedLine(title: string, from: string, to: string): string {
  return `Session ${title}: started over; ${from} is now ${to}.`;
}

/**
 * The notice for a sub-session a restart cut off and nothing continues (ADR 0045), with what its holder can
 * do about it. That it had asked the person something is said; what it asked stays in its own chat.
 */
export function notContinuedLine(title: string, id: string, facts: NotContinued = {}): string {
  return [
    `Sub-session "${title}" (${id}) was cut off when Lotsman ended and is not being continued.`,
    ...(facts.folder === undefined
      ? []
      : [
          `Its folder ${facts.folder} is no longer there, so its agent cannot be started. ${FOLDER_WAY_ON} Or read the session to see how far it got, then start a new session in a folder that exists.`,
        ]),
    ...(facts.asked
      ? ['It was waiting for the person, and its question was not answered: do not take that for a yes.']
      : []),
  ].join(' ');
}

/** The notice for an asked start the person set aside: nothing ran, and the card is gone. */
export function declinedLine(spec: NewSessionSpec): string {
  const what = spec.title ?? `on ${spec.agent.id}`;
  return `Proposed session ${what}: not started; the person set it aside.`;
}

/** The notice for a start that waited for the processor (ADR 0063): only now is there an id. */
export function startedLateLine(spec: NewSessionSpec, id: string, root: boolean): string {
  const what = spec.title ?? `on ${spec.agent.id}`;
  return (
    `Session ${what}: started now, as ${id}.` +
    (root ? '' : ' It is held by you, and you get a notice when its first turn ends.')
  );
}

/** The notice key of a lost message: what `id` does next must not replace it. */
const lostKey = (id: string): string => `undelivered ${id}`;

/** The notice for a message that was "sent" and never arrived. */
export function undeliveredLine(title: string, lost: Lost): string {
  return `Session ${title}: your message was not delivered: ${lostReason(lost)}`;
}

/** What is left of a start that still waited when Lotsman ended. Nothing starts it later. */
export function lostStartLine(spec: NewSessionSpec): string {
  const what = spec.title ?? `on ${spec.agent.id}`;
  return `Proposed session ${what}: not started; it waited for the processor when Lotsman ended. Start it again if you still need it.`;
}

/** The notice for an unasked start that failed after its caller was told it was starting. */
export function failedLine(spec: NewSessionSpec, kind: FailureKind | null = null): string {
  const what = spec.title ?? `on ${spec.agent.id}`;
  return `Proposed session ${what}: not started; the start failed${kind === null ? '.' : `: ${kind}.`}`;
}

/**
 * The kind a failed start was rejected with (the window rejects with the kind as the message), or
 * `null`. Anything else, such as an agent's own words, is dropped rather than passed to another agent.
 */
export function startFailureKind(error: unknown): FailureKind | null {
  return failureKindNamed(error instanceof Error ? error.message : null);
}

/** What one agent offers a start, as `lotsman_sessions_list` tells the main session. */
export interface AgentOffer {
  readonly id: string;
  /** One of the agent's further accounts (ADR 0056), as a start names it. Absent: the agent's own login. */
  readonly account?: string;
  readonly label: string;
  /** `null`: the agent has not answered here yet, or has no such choice. */
  readonly models: readonly OfferedValue[] | null;
  /** How many models `models` leaves out: an agent with many shows its default and those in use (#550). */
  readonly moreModels?: number;
  readonly efforts: readonly OfferedValue[] | null;
  /** The model it starts on when none is named, when known. */
  readonly defaultModel: string | null;
  /** Lotsman's permission modes, the same for every agent. */
  readonly modes: readonly string[];
  /** The providers whose allowance is used up, each in a sentence; absent: none known (ADR 0046). */
  readonly usedUp?: readonly string[];
}

/** The model an agent starts on when none is named, from its cached answer. */
function defaultModelOf(options: readonly SessionConfigOption[] | null): string | null {
  const model = projectConfigOptions(options ? [...options] : null).find(
    (control) => control.kind === 'select' && control.category === 'model',
  );
  return model?.kind === 'select' ? model.currentValue : null;
}

/** What an agent offers, from its cached answer. */
export function agentOffer(
  agent: { readonly id: string; readonly label: string; readonly account?: string },
  options: readonly SessionConfigOption[] | null,
): AgentOffer {
  return {
    id: agent.id,
    ...(agent.account === undefined ? {} : { account: agent.account }),
    label: agent.label,
    models: offeredValues(options, 'model'),
    efforts: offeredValues(options, 'effort'),
    defaultModel: defaultModelOf(options),
    modes: ['manual', 'auto'],
  };
}

const valueList = (values: readonly OfferedValue[]): string =>
  values
    .map((value) => (value.name && value.name !== value.id ? `${value.id} (${value.name})` : value.id))
    .join(', ');

/** One agent's lines in the list's text. */
function offerText(offer: AgentOffer): string {
  const account = offer.account === undefined ? '' : `, account "${offer.account}"`;
  const head = `${offer.id}${account} (${offer.label})`;
  const usedUp = (offer.usedUp ?? []).map((line) => `  LIMIT: ${line}`);
  if (offer.models === null && offer.efforts === null)
    return [
      `${head}: models and efforts not known yet (it has not answered here); modes: manual, auto`,
      ...usedUp,
    ].join('\n');
  const parts = [`${head}:`];
  if (offer.models) {
    const more = offer.moreModels
      ? `${offer.models.length > 0 ? '; ' : ''}${offer.moreModels} more, agent="${offer.id}" lists them`
      : '';
    parts.push(
      `  models: ${valueList(offer.models)}${more}${offer.defaultModel ? `; default: ${offer.defaultModel}` : ''}`,
    );
  }
  if (offer.efforts) parts.push(`  efforts: ${valueList(offer.efforts)}`);
  parts.push('  modes: manual, auto', ...usedUp);
  return parts.join('\n');
}

/**
 * Why a turn brought no answer, as a caller may hear it: a closed set, so that nothing out of a record can
 * put words into another agent's notice.
 */
const TURN_FAILURE_KINDS = [
  'usage-limit',
  'free-limit',
  'free-model',
  'rate-limit',
  'model',
  'quota',
  'key',
  'memory',
  'refusal',
  'empty',
  'error',
] as const;
type TurnFailureKind = (typeof TURN_FAILURE_KINDS)[number];

/**
 * The failed turn a session ended in, or `null`. The agent stays attached, so only the record says so; and one
 * that never came up is gone with its chat.
 */
function turnFailureOf(turns: readonly TranscriptEntry[]): {
  readonly kind: FailureKind | TurnFailureKind | 'unknown';
  readonly until: string | null;
  /** The agent's own sentence. The session's text: for `lotsman_session_read` alone, never for a notice. */
  readonly reason: string | null;
} | null {
  const failure = failureAtEnd(turns);
  if (failure === null) {
    const lost = lostAtEnd(turns);
    return lost?.state === 'missed' ? { kind: lost.why ?? 'unknown', until: null, reason: null } : null;
  }
  return {
    kind: TURN_FAILURE_KINDS.find((kind) => kind === failure.kind) ?? 'unknown',
    until: failure.until ?? null,
    reason: failure.reason ?? null,
  };
}

export type NoticeEvent =
  | { readonly type: 'finished' }
  | { readonly type: 'waiting' }
  | { readonly type: 'failed'; readonly kind: FailureKind | TurnFailureKind | 'unknown' };

/** What a status change means for a notice; `null` when it means nothing. */
export function noticeFor(before: SessionStatus | undefined, after: LiveSession | null): NoticeEvent | null {
  const now = after?.status ?? 'idle';
  if (now === before) return null;
  if (now === 'waiting') return { type: 'waiting' };
  if (now === 'failed') return { type: 'failed', kind: after?.failure ?? 'unknown' };
  if (now === 'idle' && (before === 'running' || before === 'waiting')) return { type: 'finished' };
  return null;
}

const refused = (text: string): ControlResponse => ({ ok: false, text });

function deviceText(device: DeskDevice): string {
  const what = device.os ? `${device.os} ${device.arch ?? ''}`.trim() : 'not asked yet';
  const agents =
    device.agents && device.agents.length > 0
      ? `, agents: ${device.agents.map((agent) => agent.label).join(', ')}`
      : '';
  return `${device.name}  ${device.online ? 'online' : 'offline'}  ${what}${agents}`;
}

/** Why a start gets no worktree, in English: its reader is a model. */
function noWorktree(problem: OwnFolderProblem, cwd: string): string {
  switch (problem.why) {
    case 'taken':
      return `there already is a branch "${problem.branch}", or one that stands in its way; take another name or leave it out`;
    case 'name':
      return `git does not take "${problem.branch}" as the name of a branch`;
    case 'from':
      return `there is no branch, tag or commit "${problem.from}" in the repository of ${cwd}`;
    case 'no-repository':
      return `git finds no repository with a commit at ${cwd}, or that folder is not in what the worktree would start from`;
    case 'space':
      return 'this device is nearly out of disk space, so no worktree is made for an agent. Tell the person';
    case 'unable':
    case 'git':
    case 'other':
      return 'this Lotsman makes no worktrees for sessions here';
  }
}

function worktreeText({ branch, from }: OwnFolderWish): string {
  return (
    `a git worktree of its own on ${branch === null ? 'a new branch' : `the new branch ${branch}`}` +
    `${from === undefined ? '' : ` from ${from}`}, made from `
  );
}

/** "claude, model fable, effort high, auto, in /path", for the start's answer. */
function describeSpec(spec: NewSessionSpec): string {
  return [
    spec.agent.id,
    ...(spec.agent.account === undefined ? [] : [`account ${spec.agent.account}`]),
    spec.model ? `model ${spec.model}` : 'its default model',
    ...(spec.effort ? [`effort ${spec.effort}`] : []),
    `${spec.mode} mode`,
    `in ${spec.worktree ? worktreeText(spec.worktree) : ''}${spec.cwd}`,
    ...(spec.title ? [`titled "${spec.title}"`] : []),
    ...(spec.mcp ? [`MCP servers: ${spec.mcp.join(' ') || 'none'}`] : []),
  ].join(', ');
}

function specData(spec: NewSessionSpec): Record<string, unknown> {
  return {
    agent: spec.agent.id,
    ...(spec.agent.account === undefined ? {} : { account: spec.agent.account }),
    ...(spec.model ? { model: spec.model } : {}),
    ...(spec.effort ? { effort: spec.effort } : {}),
    mode: spec.mode,
    cwd: spec.cwd,
    ...(spec.title ? { title: spec.title } : {}),
    ...(spec.mcp ? { mcp: spec.mcp } : {}),
    ...(spec.worktree
      ? {
          worktree: {
            branch: spec.worktree.branch,
            ...(spec.worktree.from ? { from: spec.worktree.from } : {}),
          },
        }
      : {}),
  };
}

function onlyKeys(args: Record<string, unknown>, keys: readonly string[]): string | null {
  const unknown = Object.keys(args).find((key) => !keys.includes(key));
  return unknown === undefined ? null : `unknown argument "${unknown}"`;
}

function messageOf(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`"${name}" must be non-empty text`);
  if (value.length > MAX_MESSAGE_LENGTH)
    throw new Error(`"${name}" is longer than ${MAX_MESSAGE_LENGTH} characters`);
  return value;
}

export interface SessionDeskOptions {
  readonly host: SessionHost;
  /** The records at startup, when the caller has just read them. Absent: read through `host`. */
  readonly startRecords?: readonly SessionHead[];
  /** The token of the main session's `lotsman mcp`; `null`: no main session. Others come from `issue`. */
  readonly token: string | null;
  /** Mints a token for `issue`. Absent: `issue` is not available. */
  readonly mint?: () => string;
  /** The limits, or how to read them: a function is read on every call, so a Preferences change applies at once. */
  readonly limits: MainSessionLimits | (() => MainSessionLimits);
  /** The main session's own id, or `null` before it has one. It is never handed over or subscribed to itself. */
  readonly mainId?: () => string | null;
  /** Waits `ms`; a test makes it instant or never. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** The clock (ms since the epoch); a test sets it. */
  readonly now?: () => number;
  readonly realpath?: (path: string) => string;
  /** Called when a notice is ready to be taken (`takeNotices`), so the window can deliver it on idle. */
  readonly onNotice?: () => void;
  /** The same moment as a fact, for the voice (`voice-notices.ts`). `holder`: `null` is a main session without an id. */
  readonly onEvent?: (holder: string | null, id: string, title: string, event: NoticeEvent) => void;
}

/** Says that archived sessions were left out of a list, and how to get them. */
const archivedLeft = (count: number): string[] =>
  count > 0 ? [`(${count} archived, left out; archived=true lists them)`] : [];

/**
 * The session tools, served. One per window; the state it keeps (held, subscribed, ended, the notices
 * not yet delivered) is in memory only.
 */
export class SessionDesk {
  readonly #host: SessionHost;
  readonly #token: string | null;
  readonly #limitsOf: () => MainSessionLimits;
  readonly #mainId: () => string | null;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;
  readonly #realpath: ((path: string) => string) | undefined;
  readonly #onNotice: (() => void) | undefined;
  readonly #onEvent: SessionDeskOptions['onEvent'];
  readonly #mint: (() => string) | undefined;
  /** Held session → the holder key of the session that holds it (`MAIN` or a session id). */
  readonly #held = new Map<string, string>();
  /**
   * Top-level session started on purpose (`root: true`) → its starter's key and its depth in the
   * starter's line. Never held; counted against the starter while it runs, and its depth is kept, so
   * roots cannot chain without end. Memory only: after a restart a root is the person's, depth 0.
   */
  readonly #roots = new Map<string, { readonly starter: string; readonly depth: number }>();
  readonly #subscribed = new Set<string>();
  readonly #ended = new Set<string>();
  /** Every token but the main one, and how to learn which session its chat holds now. */
  readonly #issued = new Map<string, () => string | null>();
  /** Tokens of `#issued` that carry `lotsman_ask_person` only (ADR 0032). */
  readonly #askOnly = new Set<string>();
  /** The server each session is asking the person for right now, and those they said no to (ADR 0052). */
  readonly #mcpAsks = new Map<string, string>();
  readonly #mcpDeclined = new Map<string, ReadonlySet<string>>();
  /** The folder each session was in when it proposed another: it may again once somebody changed that (ADR 0068). */
  readonly #folderAsks = new Map<string, string>();
  /** Parked tokens and the session each one stands for; `moved` keeps it current across a start over. */
  readonly #parked = new Map<string, string>();
  /** The last status each interested session was seen in, for the transitions a notice reports. */
  readonly #seen = new Map<string, SessionStatus>();
  /** Notices per holder key, waiting for its next idle moment: one line per session, the latest wins. */
  readonly #notices = new Map<string, Map<string, string>>();
  /**
   * Starts per holder key that run without a question and have no id yet: an agent is coming up, so
   * they count against its child limit. A start waiting on the person's card does not: nothing runs
   * until they send.
   */
  readonly #pendingStarts = new Map<string, number>();
  /** Starts without an id yet, with who asked: that one may be started over meanwhile and get another id. */
  readonly #starting = new Set<StartUnderWay>();
  /** Keys held messages apart; never shown. */
  #heldMessages = 0;
  /** Keys asked starts' "set aside" notices apart; never shown. */
  #declined = 0;
  /** Hops, cycles, rate and queue of agent messages (ADR 0035 §5). */
  readonly #calls = new AgentCallBook(() => this.#limits.agentCalls ?? DEFAULT_AGENT_CALLS);
  /** Turns an `ask` waits for, by target id: done once the turn that carried its own message has ended. */
  readonly #turnWaits = new Map<string, TurnWait[]>();
  /** What was sent and has not been seen to arrive: its sender is told when it did not. */
  readonly #sent = new SentMessages();
  /** When a running target's record was last read for its waits, by target id (`START_CHECK_MS`). */
  readonly #startChecks = new Map<string, number>();
  /** Targets seen running at their last `observe`: a turn's start is read at once, unthrottled. */
  readonly #seenRunning = new Set<string>();
  /** Asks still open after one call's wait, by the id handed back; resumed with `ask`. */
  readonly #openAsks = new Map<string, { key: string; target: string; until: Promise<SessionStatus> }>();
  #asked = 0;

  constructor(options: SessionDeskOptions) {
    this.#host = options.host;
    this.#token = options.token;
    const limits = options.limits;
    this.#limitsOf = typeof limits === 'function' ? limits : () => limits;
    this.#mainId = options.mainId ?? (() => null);
    this.#sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
    this.#now = options.now ?? Date.now;
    this.#realpath = options.realpath;
    this.#onNotice = options.onNotice;
    this.#onEvent = options.onEvent;
    this.#mint = options.mint;
    this.#restoreTree(options.startRecords ?? this.#host.heads());
  }

  /**
   * Who started whom survives a restart (#349): the records' `parent` puts each child back under the
   * session that started it, so that session still reaches its subtree. Only reach comes back; a
   * token never does, and every call is checked again (guardrail 1). A parent on another device is
   * that device's to hold.
   */
  #restoreTree(records: readonly SessionHead[]): void {
    for (const record of records) {
      if (record.parent === undefined || record.parentDevice !== undefined) continue;
      // The agent runs it, no session started it (ADR 0051): it counts against no limit and owes no notice.
      if (isAgentChild(record)) continue;
      if (record.parent === record.id || this.#held.has(record.id)) continue;
      this.#held.set(record.id, this.#keyOf(record.parent));
    }
  }

  /**
   * A token for one more session's `lotsman mcp` (ADR 0023). `sessionOf` names the session its chat
   * holds at the moment a request comes in, `null` before it has one. Kept in memory only.
   */
  issue(sessionOf: () => string | null, askOnly = false): string {
    if (!this.#mint) throw new Error('this desk mints no tokens');
    const token = this.#mint();
    this.#issued.set(token, sessionOf);
    if (askOnly) this.#askOnly.add(token);
    return token;
  }

  /**
   * Keep a token for the session its chat held, after the chat is gone (retired on idle). Its agent
   * can outlive the chat, hosted elsewhere or reattached, and still proves this token; revoking it
   * cut that session off from its tools. A chat that held no session yet has nothing to keep it for.
   */
  park(token: string): void {
    const sessionOf = this.#issued.get(token);
    const id = sessionOf?.() ?? null;
    if (id === null) {
      this.revoke(token);
      return;
    }
    this.#parked.set(token, id);
    this.#issued.set(token, () => {
      const now = this.#parked.get(token);
      return now === undefined || this.#ended.has(now) ? null : now;
    });
  }

  /** Forget a token: its chat is gone, so a request proving it is refused. */
  revoke(token: string): void {
    this.#issued.delete(token);
    this.#askOnly.delete(token);
    this.#parked.delete(token);
  }

  /** These sessions were deleted (ADR 0055): nobody holds them, waits for them or is told of them any more. */
  forget(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.#calls.idle(id);
      this.#settleWaits(id, 'idle');
      this.#roots.delete(id);
      this.#subscribed.delete(id);
      this.#seen.delete(id);
      this.#seenRunning.delete(id);
      this.#startChecks.delete(id);
      this.#notices.delete(id);
      this.#sent.forget(id);
      this.#dropStartsOf(id);
    }
    for (const [child, holder] of this.#held) if (ids.has(child) || ids.has(holder)) this.#held.delete(child);
    for (const [key, lines] of this.#notices) {
      for (const id of ids) {
        lines.delete(id);
        lines.delete(movedKey(id));
        lines.delete(lostKey(id));
      }
      if (lines.size === 0) this.#notices.delete(key);
    }
  }

  /** The session that asked is gone: nobody waits for what it wanted to start (ADR 0063). */
  #dropStartsOf(key: string): void {
    for (const start of this.#starting)
      if (start.key === key && start.waits !== null) this.#host.dropStart?.(start.waits);
  }

  /** The holder key of a session id: the main session's id is `MAIN`. */
  #keyOf(id: string): string {
    return id === this.#mainId() ? MAIN : id;
  }

  /** Whether the main session holds `id`; with `holder`, whether that session does. */
  holds(id: string, holder?: string): boolean {
    const key = this.#held.get(id);
    return key !== undefined && key === (holder === undefined ? MAIN : this.#keyOf(holder));
  }

  /** The session that holds `id`, as an id; `null` when none does or it is the main session without an id. */
  holderOf(id: string): string | null {
    const key = this.#held.get(id);
    if (key === undefined) return null;
    return key === MAIN ? this.#mainId() : key;
  }

  /** How many levels below a root `key` is: the main session and the person's sessions are roots. */
  #depth(key: string): number {
    let depth = 0;
    let at = key;
    for (let step = 0; step < MAX_WALK && at !== MAIN; step++) {
      // A top-level session on purpose carries its starter's line: no new budget of depth.
      const root = this.#roots.get(at);
      if (root) return depth + root.depth;
      const up = this.#held.get(at);
      if (up === undefined) return depth;
      depth++;
      at = up;
    }
    return depth;
  }

  /** Whether `id` is below `key` in the tree (a child, grandchild, …), never `key` itself. */
  #below(id: string, key: string): boolean {
    let at = id;
    for (let step = 0; step < MAX_WALK; step++) {
      const up = this.#held.get(at);
      if (up === undefined) return false;
      if (up === key) return true;
      if (up === MAIN) return false;
      at = up;
    }
    return false;
  }

  get #limits(): MainSessionLimits {
    return this.#limitsOf();
  }

  /** What the main session has of `id`: it holds it, is told about it, or neither. */
  interest(id: string): 'held' | 'subscribed' | null {
    if (this.#held.get(id) === MAIN) return 'held';
    return this.#subscribed.has(id) ? 'subscribed' : null;
  }

  /** The person hands a session to the main session ("give this one to the computer"). */
  handOver(id: string): void {
    if (id === this.#mainId()) return;
    this.#subscribed.delete(id);
    this.#held.set(id, MAIN);
    this.#seen.set(id, this.#host.live(id)?.status ?? 'idle');
  }

  /** The person asks to be told when a session is done, without handing it over. */
  subscribe(id: string): void {
    if (id === this.#mainId() || this.#held.get(id) === MAIN) return;
    this.#subscribed.add(id);
    this.#seen.set(id, this.#host.live(id)?.status ?? 'idle');
  }

  /** Take back that `id` waits for the person, if nobody took the notice yet. */
  #unsay(id: string): void {
    const holder = this.#held.get(id) ?? MAIN;
    const lines = this.#notices.get(holder);
    if (lines?.get(id) !== noticeLine(this.#host.head(id)?.label ?? id, { type: 'waiting' })) return;
    lines.delete(id);
    if (lines.size === 0) this.#notices.delete(holder);
  }

  /** The sessions that work for `holder` now, or wait: held or watched by it, and not at rest since. */
  workingFor(holder: string): string[] {
    const key = this.#keyOf(holder);
    return [...this.#seen]
      .filter(
        ([id, status]) =>
          (status === 'running' || status === 'waiting') && (this.#held.get(id) ?? MAIN) === key,
      )
      .map(([id]) => id);
  }

  /** Whether `id` was started by `holder`, or by a session below it. */
  isBelow(id: string, holder: string): boolean {
    return this.#below(id, this.#keyOf(holder));
  }

  #interested(id: string): boolean {
    return this.#held.has(id) || this.#subscribed.has(id);
  }

  /**
   * Whether the desk keeps anything under `id`: a session holds it or is told of it, or it holds
   * sessions itself. A session started over keeps its place only while this is true or it is shown.
   */
  tied(id: string): boolean {
    if (this.#interested(id) || this.#notices.has(id) || this.#pendingStarts.has(id)) return true;
    for (const holder of this.#held.values()) if (holder === id) return true;
    return false;
  }

  /**
   * A session's state may have moved. Only a held or subscribed session can raise a notice, and it goes
   * to its holder; the person's other sessions never do, even when the main session has read them.
   */
  observe(id: string): void {
    this.#look(id);
    this.#tellLost(id);
  }

  /**
   * Look at the messages nobody has seen arrive, whatever their target does. A window sees nothing of a session that
   * runs elsewhere and fails at once, and the record may be written a moment after the state has moved.
   */
  lookAtSent(): void {
    for (const id of this.#sent.targets) this.#tellLost(id);
    for (const id of this.#turnWaits.keys()) {
      const status = this.#host.live(id)?.status ?? 'idle';
      if (status !== 'running') this.#settleWaits(id, status);
    }
  }

  /** Tell the senders of messages to `id` that did not arrive. Not while it works: nothing is decided yet. */
  #tellLost(id: string): void {
    // Whoever ended it knows what it did not get to.
    if (this.#ended.has(id)) return this.#sent.forget(id);
    const status = this.#host.live(id)?.status ?? 'idle';
    if (status === 'running' || status === 'waiting') return;
    const lost = this.#sent.settle(
      id,
      this.#now(),
      () => this.#host.ending(id),
      () => this.#host.record(id)?.turns ?? [],
    );
    if (lost.length === 0) return;
    const label = this.#host.head(id)?.label ?? id;
    for (const { key, lost: one } of lost) {
      const lines = this.#notices.get(key) ?? new Map<string, string>();
      // One word about it is enough, and this one says more.
      if (lines.get(id)?.startsWith(`Session ${label}: failed: `)) lines.delete(id);
      lines.set(lostKey(id), undeliveredLine(label, one));
      this.#notices.set(key, lines);
    }
    this.#onNotice?.();
  }

  #look(id: string): void {
    const now = this.#host.live(id);
    if (now?.status !== 'running') {
      this.#calls.idle(this.#keyOf(id));
      this.#settleWaits(id, now?.status ?? 'idle');
      this.#seenRunning.delete(id);
    } else {
      this.#markStarted(id, !this.#seenRunning.has(id));
      this.#seenRunning.add(id);
    }
    if (!this.#interested(id) || this.#ended.has(id)) return;
    const live = now;
    const before = this.#seen.get(id);
    let event = noticeFor(before, live);
    this.#seen.set(id, live?.status ?? 'idle');
    // Answered before its holder was told: what it would read is no longer true.
    if (before === 'waiting' && live?.status === 'running') this.#unsay(id);
    if (event === null) return;
    const record = this.#host.head(id);
    // Over is not answered: a limit, a refusal or an empty turn leaves the agent idle. The record also tells
    // a used-up allowance from a short limit.
    const failure = event.type === 'waiting' ? null : this.#failureOf(record);
    if (failure !== null && (failure.kind !== 'unknown' || event.type !== 'failed'))
      event = { type: 'failed', kind: failure.kind };
    const holder = this.#held.get(id) ?? MAIN;
    const lines = this.#notices.get(holder) ?? new Map<string, string>();
    // Told already that its message did not arrive, and why.
    if (event.type !== 'failed' || !lines.has(lostKey(id))) {
      lines.set(id, noticeLine(record ? record.label : id, event));
      this.#notices.set(holder, lines);
    }
    this.#onEvent?.(holder === MAIN ? this.#mainId() : holder, id, record?.label ?? '', event);
    this.#onNotice?.();
  }

  /**
   * What a restart must not lose (ADR 0045): the held sessions seen working, whose holder is owed a notice,
   * and the notices nobody took yet, by holder id (`''`: the main session). Scope, not reach: it says who
   * is told, never what anyone may do.
   */
  get state(): DeskState {
    return {
      awaited: [...this.#seen]
        .filter(([id, status]) => this.#held.has(id) && (status === 'running' || status === 'waiting'))
        .map(([id]) => id),
      notices: this.#noticesToKeep(),
    };
  }

  /** The notices nobody took, and one for each start that still waits: that is in memory only (ADR 0063). */
  #noticesToKeep(): DeskState['notices'] {
    const kept = new Map([...this.#notices].map(([key, lines]) => [key, [...lines.values()]]));
    for (const { key, spec, waits } of this.#starting)
      if (waits !== null) kept.set(key, [...(kept.get(key) ?? []), lostStartLine(spec)]);
    return Object.fromEntries([...kept].map(([key, lines]) => [key === MAIN ? '' : key, lines]));
  }

  /** Put back the notices an earlier window did not deliver. */
  restoreNotices(notices: DeskState['notices']): void {
    for (const [holder, lines] of Object.entries(notices)) {
      const key = holder === '' ? MAIN : this.#keyOf(holder);
      const kept = this.#notices.get(key) ?? new Map<string, string>();
      // Under a key no session id has, so a newer line about the same session does not replace it.
      lines.forEach((line, index) => kept.set(` restored ${index}`, line));
      if (kept.size > 0) this.#notices.set(key, kept);
    }
    if (this.#notices.size > 0) this.#onNotice?.();
  }

  /**
   * Keep an agent's message for `id` with its notices: `id` waits to be continued (ADR 0045), and the message
   * must not start it before its turn, nor in another mode.
   */
  holdMessage(id: string, text: string): void {
    const key = this.#keyOf(id);
    const lines = this.#notices.get(key) ?? new Map<string, string>();
    lines.set(` message ${++this.#heldMessages}`, text);
    this.#notices.set(key, lines);
    this.#onNotice?.();
  }

  /**
   * `id` worked when an earlier window ended: its holder is owed a notice once it is seen at rest. For a
   * session that runs on in `listen`, or ended there while no window was up.
   */
  awaitEnd(id: string): void {
    if (this.#interested(id) && !this.#seen.has(id)) this.#seen.set(id, 'running');
  }

  /**
   * What ran `ids` ended while they worked. They are at rest now without having finished, so their holders must
   * not be told that they did; the next time they work and stop counts again.
   */
  cutOff(ids: readonly string[]): void {
    for (const id of ids) this.#seen.delete(id);
  }

  /** `id` worked when an earlier window ended and does not go on: whoever holds it is told. */
  notContinued(id: string, facts: NotContinued = {}): void {
    const holder = this.#held.get(id);
    if (holder === undefined) return;
    const record = this.#host.head(id);
    const lines = this.#notices.get(holder) ?? new Map<string, string>();
    lines.set(id, notContinuedLine(record ? record.label : id, id, facts));
    this.#notices.set(holder, lines);
    this.#onNotice?.();
  }

  /** Whether notices wait to be taken, by any holder. */
  get noticesPending(): boolean {
    return this.#notices.size > 0;
  }

  /**
   * The sessions notices wait for, as ids; `null` stands for the main session before it has one. The
   * window delivers to each when it is idle.
   */
  noticeHolders(): (string | null)[] {
    return [...this.#notices.keys()].map((key) => (key === MAIN ? this.#mainId() : key));
  }

  /**
   * The notices for `holder` since the last take, as one message, or `null`. Absent `holder`: the main
   * session's. The window sends it when that session is idle.
   */
  takeNotices(holder?: string | null): string | null {
    const key = holder === undefined || holder === null ? MAIN : this.#keyOf(holder);
    const lines = this.#notices.get(key);
    if (!lines || lines.size === 0) return null;
    this.#notices.delete(key);
    return [...lines.values()].join('\n');
  }

  /**
   * A session was started over (ADR 0029): `from` is past and `to` took its place. Everything the desk
   * keeps under the old id moves to the new one, so the fresh session still holds its children and gets
   * their notices, and whoever holds it keeps holding it and is told the new id. The main session needs
   * none of this for itself: its key never was its id.
   */
  moved(from: string, to: string): void {
    if (from === to) return;
    this.#calls.moved(from, to);
    this.#sent.moved(from, to);
    // A parked token's agent is the one that started over: it proves the same token for the new id.
    for (const [token, id] of this.#parked) if (id === from) this.#parked.set(token, to);
    for (const [child, holder] of this.#held) if (holder === from) this.#held.set(child, to);
    for (const [id, root] of this.#roots)
      if (root.starter === from) this.#roots.set(id, { ...root, starter: to });
    const asRoot = this.#roots.get(from);
    if (asRoot) {
      this.#roots.delete(from);
      this.#roots.set(to, asRoot);
    }
    const holder = this.#held.get(from);
    if (holder !== undefined) {
      this.#held.delete(from);
      this.#held.set(to, holder);
    }
    if (this.#subscribed.delete(from)) this.#subscribed.add(to);
    const seen = this.#seen.get(from);
    this.#seen.delete(from);
    if (seen !== undefined && this.#interested(to)) this.#seen.set(to, this.#host.live(to)?.status ?? 'idle');
    const waiting = this.#notices.get(from);
    if (waiting) {
      this.#notices.delete(from);
      this.#notices.set(to, new Map([...(this.#notices.get(to) ?? []), ...waiting]));
    }
    for (const start of this.#starting) {
      if (start.key === from) start.key = to;
      if (start.parent === from) start.parent = to;
    }
    const starts = this.#pendingStarts.get(from);
    if (starts !== undefined) {
      this.#pendingStarts.delete(from);
      this.#pendingStarts.set(to, starts);
    }
    // What was said about the old conversation is past; the holder learns the id it can reach now.
    for (const lines of this.#notices.values()) {
      lines.delete(from);
      lines.delete(movedKey(from));
    }
    for (const [key, lines] of this.#notices) if (lines.size === 0) this.#notices.delete(key);
    if (holder === undefined && !this.#subscribed.has(to)) return;
    const record = this.#host.head(to);
    const key = holder ?? MAIN;
    const lines = this.#notices.get(key) ?? new Map<string, string>();
    // Under a key of its own: the fresh session's next notice (it finished) must not replace the line
    // that says which id to use, or the holder keeps asking for the old one.
    lines.set(movedKey(to), movedLine(record ? record.label : to, from, to));
    this.#notices.set(key, lines);
    this.#onNotice?.();
  }

  /**
   * Who proves which token, or a refusal. A token this desk does not know may still be one an earlier
   * window minted for an agent the session host kept running: the host vouches for it by the proof.
   */
  async #callerOf(request: ControlRequest): Promise<Caller | string> {
    const local = this.#localCallerOf(request);
    if (typeof local !== 'string' || !this.#host.vouch) return local;
    let vouched: Awaited<ReturnType<NonNullable<SessionHost['vouch']>>> = null;
    try {
      vouched = await this.#host.vouch(request);
    } catch {
      return local;
    }
    if (vouched === null) return local;
    const { id, scope } = vouched;
    const model = vouched.model ?? null;
    if (scope === 'main' || (id !== null && id === this.#mainId()))
      return { main: true, key: MAIN, id: this.#mainId(), ...(scope === 'ask' ? { askOnly: true } : {}) };
    if (id === null) return 'Refused: this session has no id yet; send its first message first.';
    if (this.#ended.has(id)) return local;
    return { main: false, key: id, id, askOnly: scope === 'ask', model };
  }

  #localCallerOf(request: ControlRequest): Caller | string {
    if (this.#token !== null && proofMatches(this.#token, request)) {
      const id = this.#mainId();
      return { main: true, key: MAIN, id };
    }
    for (const [token, sessionOf] of this.#issued) {
      if (!proofMatches(token, request)) continue;
      const id = sessionOf();
      if (id === null) return 'Refused: this session has no id yet; send its first message first.';
      const askOnly = this.#askOnly.has(token);
      if (id === this.#mainId()) return { main: true, key: MAIN, id, askOnly };
      return { main: false, key: id, id, askOnly };
    }
    if (this.#token === null && this.#issued.size === 0)
      return 'Refused: no session holds the session tools in this Lotsman.';
    return 'Refused: this session does not hold the session tools.';
  }

  /** Serve one request from the control inbox. Never throws: every problem is an answer. */
  async handle(request: ControlRequest): Promise<ControlResponse> {
    const caller = await this.#callerOf(request);
    if (typeof caller === 'string') return refused(caller);
    const args = request.args ?? {};
    if (caller.askOnly === true && request.kind !== 'person_ask' && request.kind !== 'mcp_request')
      return refused('Refused: this session does not hold the session tools.');
    try {
      const kind = request.kind;
      if (
        args['device'] !== undefined &&
        (kind === 'session_send' ||
          kind === 'session_ask' ||
          kind === 'session_read' ||
          kind === 'sessions_list')
      )
        return await this.#onDevice(caller, kind, args);
      switch (request.kind) {
        case 'person_ask':
          return await this.#ask(caller, args);
        case 'mcp_request':
          return this.#askForServer(caller, args);
        case 'session_start':
          return await this.#start(caller, args);
        case 'session_send':
          return this.#send(caller, args);
        case 'session_ask':
          return await this.#askSession(caller, args);
        case 'session_read':
          return this.#read(caller, args);
        case 'sessions_list':
          return this.#list(caller, args);
        case 'session_stop':
          return await this.#stop(caller, args);
        case 'session_reset':
          return this.#reset(caller, args);
        case 'session_account':
          return await this.#changeAccount(caller, args);
        default:
          return refused(`Refused: "${request.kind}" is not a session request.`);
      }
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * `lotsman_ask_person` (ADR 0032): the question goes to the person in the asking session's own chat
   * and on their devices. The desk only finds the chat; it never answers, and nothing here has a default.
   */
  async #ask(caller: Caller, args: Record<string, unknown>): Promise<ControlResponse> {
    if (args['folder'] !== undefined) return this.#askForFolder(caller, args);
    const ask = parsePersonAsk(args);
    if (caller.id === null)
      return refused('Refused: this session has no id yet; send its first message first.');
    if (!this.#host.ask) return refused('Refused: this Lotsman cannot ask the person from a chat.');
    const outcome = await this.#host.ask(caller.id, ask);
    const { text, data } = askResult(outcome);
    return { ok: true, text, data };
  }

  /**
   * `lotsman_ask_person` with a `folder` (ADR 0068): the person is asked whether this chat goes on there. Answered
   * at once, because a yes ends the agent that asked; the decision comes as a message, and the task goes on with
   * it. **Only the choice itself moves the chat**, in Auto too: no mode and no stored grant answers a card.
   */
  #askForFolder(caller: Caller, args: Record<string, unknown>): ControlResponse {
    const { id } = caller;
    if (id === null) return refused('Refused: this session has no id yet; send its first message first.');
    const record = this.#host.head(id);
    if (!record) return refused(`Refused: no session ${id}.`);
    if (!this.#host.ask || !this.#host.changeFolder)
      return refused('Refused: this Lotsman cannot change the folder of a chat.');
    const look = () =>
      folderProposal(id, args, {
        now: record.cwd,
        agent: record.agent,
        isMain: id === this.#mainId(),
        worktrees: this.#host.ownFolder?.bySession() ?? new Map(),
        exists: this.#host.specContext().exists,
        realpath: (path) => canonical(path, this.#realpath ?? realpathSync),
      });
    const proposal = look();
    if ('refused' in proposal) return refused(proposal.refused);
    if ('now' in proposal)
      return { ok: true, text: `You already work in ${proposal.now}.`, data: { status: 'here' } };
    if (this.#host.shows?.(id) === false)
      return refused('Refused: no window shows this session now, so nobody would see the question.');
    if (this.#folderAsks.get(id) === record.cwd)
      return refused(
        'Refused: the person was already asked about the folder of this chat. Do not ask again; go on here.',
      );
    this.#folderAsks.set(id, record.cwd);
    const { folder, why } = proposal;
    const servers = this.#serversIn(caller, record, folder);
    const ask = folderAsk(folder, why, servers);
    // An answer may take hours, and the agent can write files meanwhile: what the person agreed to must still be so.
    const isAsShown = (): boolean => {
      const now = look();
      return (
        'folder' in now &&
        now.folder === folder &&
        this.#serversIn(caller, record, folder).join('\n') === servers.join('\n')
      );
    };
    const isGone = (): boolean => this.#ended.has(id) || this.#host.live(id) === null;
    void this.#host
      .ask(id, ask)
      .then(async (outcome) => {
        if (outcome.kind !== 'answered' || isGone()) return;
        let became: FolderOutcome = 'no';
        if (saidYes(ask, outcome.answer) && !isAsShown())
          became = {
            failed: 'the folder, or the MCP servers its files start, changed after the person was asked.',
          };
        else if (saidYes(ask, outcome.answer))
          became = await this.#host.changeFolder!(id, folder).then(
            () => 'moved' as const,
            (error: unknown) => ({ failed: error instanceof Error ? error.message : String(error) }),
          );
        // It was no answer of theirs that kept the chat here, so it may be asked once more.
        if (typeof became === 'object') this.#folderAsks.delete(id);
        if (!isGone()) this.#host.send(id, folderDecision(folder, became, outcome.answer));
      })
      .catch(() => undefined);
    return {
      ok: true,
      text:
        `Asked: the person sees in this chat that you want to go on in ${folder}. End your turn now. You get a ` +
        'message once they decide, and go on with the task then.',
      data: { status: 'asked', folder },
    };
  }

  /** The MCP servers that files in `folder` would start for the session of `caller`, and which it does not have now. */
  #serversIn(caller: Caller, record: ListedSession, folder: string): readonly string[] {
    const { agent: id, agentAccount: account } = record;
    const agent = { id, title: id, ...(account === undefined ? {} : { account }) };
    const own = this.#ownServers(caller, { agent, cwd: folder }, this.#host.specContext().mcpServers ?? []);
    const starts = !own.held || this.#mcpOf(caller).includes(ownMcpMark(id));
    return starts ? [...own.missing].sort() : [];
  }

  /** The servers the asking session has on; one nobody can tell counts as having the defaults. */
  #mcpOf(caller: Caller): readonly string[] {
    const known = this.#host.mcpOf?.(caller.id) ?? null;
    if (known !== null) return known;
    const offers = this.#host.specContext().mcpServers ?? [];
    return offers.filter((offer) => offer.on).map((offer) => offer.name);
  }

  /**
   * The servers a start would get from its agent's own files and its starter does not have, by name. `had`:
   * the starter's own servers start too, on the same agent, and name every one of them; only then may the
   * child have them without a question. A name Lotsman has a server for is not listed: its switch decides.
   */
  #ownServers(
    caller: Caller,
    spec: Pick<NewSessionSpec, 'agent' | 'cwd'>,
    offers: readonly McpOffer[],
  ): { readonly had: boolean; readonly missing: readonly string[]; readonly held: boolean } {
    const agentId = spec.agent.id;
    const from = this.#headOf(caller);
    const same = this.#mcpOf(caller).includes(ownMcpMark(agentId)) && (!from || from.agent === agentId);
    const held = this.#host.canHoldOwnMcp?.(agentId) ?? true;
    const named = (cwd: string, account: string | undefined) =>
      this.#host.ownMcp?.(agentId, cwd, account) ?? [];
    const has = same && from ? named(from.cwd, from.agentAccount) : [];
    // The same name in another file may be another program, and an agent can write a file. A name Lotsman
    // decides about is no reason, unless the agent does not keep to that.
    const missing = named(spec.cwd, spec.agent.account)
      .filter(({ name, source }) => !has.some((entry) => entry.name === name && entry.source === source))
      .filter(({ name }) => !held || !offers.some((offer) => offer.name === name))
      .map(({ name }) => name);
    return { had: same && missing.length === 0, missing, held };
  }

  /**
   * `lotsman_mcp_request` (ADR 0052): the person is asked, on the card of ADR 0032, whether this session may
   * have one of their servers. Answered at once, because an answer may take hours; the decision comes as a
   * message, and with a yes the server is there from that message on. One question at a time per session, and
   * a no is not asked again.
   */
  #askForServer(caller: Caller, args: Record<string, unknown>): ControlResponse {
    const extra = onlyKeys(args, ['server', 'why']);
    if (extra) return refused(extra);
    const { server, why } = args;
    if (typeof server !== 'string' || server === '') return refused('"server" must be the name of a server');
    if (typeof why !== 'string' || why.trim() === '')
      return refused('"why" must say in a sentence what you need it for; the person reads it');
    if (why.length > MAX_SERVER_REASON)
      return refused(`"why" is longer than ${MAX_SERVER_REASON} characters`);
    const id = caller.id;
    if (id === null) return refused('Refused: this session has no id yet; send its first message first.');
    // Its own agent's mark only: another agent's servers are nothing it could have.
    const agentId = this.#host.head(id)?.agent;
    const offers = (this.#host.specContext().mcpServers ?? []).filter(
      ({ name }) => agentId === undefined || namesFor(agentId, [name]).length > 0,
    );
    if (!offers.some((offer) => offer.name === server))
      return refused(
        `Refused: the person has no MCP server "${server}" (there are: ${offers.map((o) => o.name).join(', ') || 'none'}). ` +
          'lotsman_mcp_add proposes a new one.',
      );
    if (this.#mcpOf(caller).includes(server))
      return { ok: true, text: `You already have "${server}".`, data: { status: 'on', server } };
    if (!this.#host.ask || !this.#host.switchOn)
      return refused('Refused: this Lotsman cannot ask the person from a chat.');
    if (this.#host.shows?.(id) === false)
      return refused('Refused: no window shows this session now, so nobody would see the question.');
    if (this.#mcpAsks.get(id) === server || this.#mcpDeclined.get(id)?.has(server))
      return refused(
        this.#mcpAsks.get(id) === server
          ? `The person was already asked for "${server}" and has not answered yet. You get a message when they do.`
          : `Refused: the person already said no to "${server}" in this session. Go on without it.`,
      );
    if (this.#mcpAsks.has(id))
      return refused('Refused: another server is being asked for. Wait for that answer.');
    this.#mcpAsks.set(id, server);
    const ask = serverAsk(server, why.trim());
    void this.#host
      .ask(id, ask)
      .then((outcome) => {
        // Stopped, or the chat went: nobody decided. A message now would start a turn nobody wants.
        if (outcome.kind !== 'answered') return;
        const yes = saidYes(ask, outcome.answer);
        if (!yes) this.#mcpDeclined.set(id, new Set([...(this.#mcpDeclined.get(id) ?? []), server]));
        // The chat closed or its session ended meanwhile: nothing to switch, and nobody to tell.
        if (this.#ended.has(id) || this.#host.live(id) === null) return;
        const switched = yes ? this.#host.switchOn!(id, server) : null;
        this.#host.send(id, serverDecision(server, switched, outcome.answer));
      })
      .catch(() => undefined)
      .finally(() => this.#mcpAsks.delete(id));
    return {
      ok: true,
      text:
        `Asked: the person sees in this chat that you want "${server}". Nothing is switched on yet. You get a ` +
        'message once they decide. Go on with what does not need it, or end your turn; do not call this again.',
      data: { status: 'asked', server },
    };
  }

  /**
   * How many children of `key` run now: the sessions it holds whose turn runs or waits for the person,
   * and its starts on their way up. Not the person's own sessions, not a card waiting for the person,
   * and not an idle child: its agent may hold memory until it is retired, which the memory floor
   * covers, but it does no work.
   */
  #running(key: string): number {
    let count = this.#pendingStarts.get(key) ?? 0;
    const counted = [...this.#held, ...[...this.#roots].map(([id, root]) => [id, root.starter] as const)];
    for (const [id, holder] of counted) {
      if (holder !== key || this.#ended.has(id)) continue;
      const status = this.#host.live(id)?.status;
      if (status === 'running' || status === 'waiting') count++;
    }
    return count;
  }

  #countStart(key: string, by: 1 | -1): void {
    const next = (this.#pendingStarts.get(key) ?? 0) + by;
    if (next <= 0) this.#pendingStarts.delete(key);
    else this.#pendingStarts.set(key, next);
  }

  /** Why one more child of `key` may not run now, or `null`. Said so a main session can say it aloud. */
  #roomFor(key: string): string | null {
    if (this.#running(key) >= this.#limits.maxChildren)
      return `Refused: the limit of ${this.#limits.maxChildren} running sessions is reached. Wait until one is done, or stop one.`;
    const { enough, available } = this.#host.room();
    if (enough) return null;
    if (available === null) return 'Refused: the free memory cannot be read, so no session is started.';
    return (
      `Refused: this device is short of memory (${memoryText(available)} available), so no session starts ` +
      'by itself. Try again when others are done, or do the work in this session.'
    );
  }

  /** A hint, never a refusal: the figures may be old, and a provider may let a turn through anyway. */
  #usedUpHint(
    { agent }: Pick<NewSessionSpec, 'agent'>,
    wanted: string | null | undefined,
  ): { readonly hint: string; readonly data: { readonly quota?: string } } {
    const model = wanted ?? defaultModelOf(this.#host.offered(agent.id, agent.account));
    const login = agentKey(agent.id, agent.account);
    const block = this.#quotaHint(() => quotaBlockFor(this.#quotaViews(), login, model), null);
    if (!block) return { hint: '', data: {} };
    const usedUp = quotaBlockText(block);
    const turns = block.onlyIf === undefined ? 'Its' : 'If so, its';
    return {
      hint: ` Warning: ${usedUp}. ${turns} turns will likely fail until then; lotsman_quota shows the rest.`,
      data: { quota: usedUp },
    };
  }

  async #start(caller: Caller, args: Record<string, unknown>): Promise<ControlResponse> {
    const extra = onlyKeys(args, ['settings', 'prompt', 'device', 'root']);
    if (extra) return refused(extra);
    if (args['root'] !== undefined && typeof args['root'] !== 'boolean')
      return refused('Refused: "root" must be true or false.');
    // A top-level session only on purpose (the person, 2026-12-19): not a child, not held.
    const root = args['root'] === true;
    const prompt = messageOf(args['prompt'], 'prompt');
    if (args['device'] !== undefined) {
      if (root)
        return refused(
          'Refused: "root" is for this device only; on another device the session is your child.',
        );
      return this.#startOn(caller, args['device'], args['settings'], prompt);
    }
    const context = this.#host.specContext();
    const checked = validateNewSessionSpec(this.#onStartersAccount(caller, args['settings'] ?? {}), context);
    if (!checked.ok) return refused(`Refused: ${checked.problems.join('; ')}.`);
    const maxDepth = this.#limits.maxDepth ?? DEFAULT_MAX_DEPTH;
    if (this.#depth(caller.key) + 1 > maxDepth)
      return refused(
        `Refused: this session is ${this.#depth(caller.key)} level(s) below a root, and sessions may only ` +
          `go ${maxDepth} deep. Do the work yourself, or ask your parent session to start it.`,
      );
    const matched = this.#matchOffered(checked.spec);
    if (typeof matched === 'string') return refused(matched);
    // Never more than the asking session has, unless the person says yes on the card (ADR 0052).
    const wanted = (args['settings'] as { mcp?: Record<string, unknown> } | undefined)?.mcp ?? {};
    const foreign = Object.keys(wanted).find(
      (name) => wanted[name] === true && namesFor(checked.spec.agent.id, [name]).length === 0,
    );
    if (foreign !== undefined)
      return refused(`Refused: "${foreign}" is only for a session on ${markedAgent(foreign)}.`);
    const offers = context.mcpServers ?? [];
    const own = this.#ownServers(caller, checked.spec, offers);
    const has = this.#mcpOf(caller).filter((name) => own.had || markedAgent(name) === null);
    // They would start whatever is said here, so the person is asked as if they had been named.
    const mark = ownMcpMark(checked.spec.agent.id);
    const unheld = !own.held && own.missing.length > 0;
    if (unheld && wanted[mark] === false)
      return refused(
        `Refused: ${checked.spec.agent.id} would start the servers of its own files all the same ` +
          `(${own.missing.join(', ')}), because Lotsman's extension for it is not installed. Leave "${mark}" out and ` +
          'the person is asked, or take another agent.',
      );
    const servers = startServers(
      offers.filter(({ name }) => namesFor(checked.spec.agent.id, [name]).length > 0),
      unheld ? { ...wanted, [mark]: true } : wanted,
      has,
    );
    let spec = context.mcpServers ? { ...matched, mcp: servers.names } : matched;
    let reach: readonly string[] = [];
    if (spec.worktree) {
      const { worktree } = spec;
      const offer = (await this.#host.ownFolder?.check(spec.cwd, worktree)) ?? { why: 'unable' as const };
      if ('why' in offer) return refused(`Refused: ${noWorktree(offer, spec.cwd)}.`);
      reach = ownFolderReach(offer);
      // What is judged here is what it is made from, whatever is at the folder by then.
      spec = { ...spec, worktree: { ...worktree, common: offer.common } };
    }
    const room = this.#roomFor(caller.key);
    if (room) return refused(room);
    const limits = this.#limits;
    // The person's setting decides for every session (ADR 0023, 2026-12-13 amendment): off, an agent
    // works on its own; a child still inherits nothing and its permission requests reach the person.
    const ask =
      servers.asksFor.length > 0 ||
      (limits.askBeforeStart &&
        startAsksPerson(spec, {
          roots: limits.roots,
          agentMode: this.#host.agentMode(spec),
          reach,
          ...(this.#realpath ? { realpath: this.#realpath } : {}),
        }));
    const { hint, data: quotaData } = this.#usedUpHint(spec, spec.model);
    if (!ask) this.#countStart(caller.key, 1);
    // Only a start nobody pressed a button for waits; a card waits for the person anyway.
    const held = ask
      ? null
      : (this.#host.holdStart?.({ title: spec.title ?? null, agent: spec.agent.id, parent: caller.id }) ??
        null);
    const from: StartUnderWay = { key: caller.key, parent: caller.id, spec, waits: held?.id ?? null };
    this.#starting.add(from);
    let settled = false;
    // Whether the caller already has "Pending … you get a notice" as its answer: from then on, a
    // start that comes to nothing has to be said in a notice, or the caller waits for ever.
    let promised = ask || held !== null;
    // Taken back while it waited, by the one that asked or because that one is gone: nobody to tell.
    let dropped = false;
    // Why a start failed, when the window said: a failure kind only, never the agent's own words,
    // which are another session's text and reach a caller only through session_read's rules.
    let failure: FailureKind | null = null;
    const done = () => {
      settled = true;
      this.#starting.delete(from);
      if (!ask) this.#countStart(from.key, -1);
    };
    const start = (): Promise<StartOutcome> =>
      this.#host.start(spec, prompt, ask, from.parent, root, servers.asksFor);
    const begun =
      held === null
        ? start()
        : held.go.then((go) => {
            from.waits = null;
            dropped = !go;
            return go ? start() : null;
          });
    const started = begun.then(
      (id) => {
        done();
        // A card set aside (dismissed, replaced, retired, the window closed) is said, never silent;
        // so is an unasked start that failed after its "pending" answer went out.
        if (id === null && promised && !dropped)
          this.#tell(from.key, ask ? declinedLine(spec) : failedLine(spec));
        if (id !== null && held !== null) this.#tell(from.key, startedLateLine(spec, id, root));
        if (id !== null && spec.title !== undefined) {
          try {
            this.#host.rename(id, spec.title);
          } catch {
            // The session runs under the name its first message gave it; a title is not worth a failure.
          }
        }
        if (id !== null && root) {
          // Not held: its starter talks to it like any session and cannot end it. It still counts
          // against the starter's running sessions, so roots cannot be started without end.
          this.#roots.set(id, { starter: from.key, depth: this.#depth(from.key) + 1 });
        } else if (id !== null) {
          // A started child's first turn runs from the moment it has an id. Seen as running, then
          // observed: a turn that already ended before the id came back still raises "finished".
          this.#held.set(id, from.key);
          this.#seen.set(id, 'running');
          this.observe(id);
        }
        return id;
      },
      (error: unknown) => {
        done();
        failure = startFailureKind(error);
        if (promised) this.#tell(from.key, failedLine(spec, failure));
        return null;
      },
    );
    const beyond =
      servers.asksFor.length > 0
        ? ` The person is asked because you do not have ${servers.asksFor.join(', ')} yourself.`
        : own.missing.length > 0 && !servers.names.includes(ownMcpMark(spec.agent.id))
          ? ` It has no servers from its agent's own files (${own.missing.join(', ')}), because you do not have them.`
          : '';
    const pending: ControlResponse = {
      ok: true,
      text:
        (ask
          ? 'Pending: the person was shown the settings and the first message, and the session starts only ' +
            'when they start it. Nothing has run yet. Once started, it is listed as held by you, and you ' +
            'get a notice when its first turn ends; if they set it aside, you get a notice saying so. ' +
            `Do not call this again.${beyond}`
          : root
            ? 'Pending: the top-level session is starting. It is not your child: it is not held by you ' +
              'and sends you no notice; find it with lotsman_sessions_list. Do not call this again.'
            : 'Pending: the session is starting. It is listed as held by you once it has an id, and you ' +
              'get a notice when its first turn ends. Do not call this again.') +
        ` Settings: ${describeSpec(spec)}.` +
        (spec.worktree
          ? ' Lotsman makes the worktree with the first message; lotsman_sessions_list then names its path and branch.'
          : '') +
        `${ask ? '' : beyond}${hint}`,
      data: {
        status: 'pending',
        asked: ask,
        ...(servers.asksFor.length > 0 ? { asksFor: servers.asksFor } : {}),
        ...specData(spec),
        ...(root ? { root: true } : {}),
        ...quotaData,
      },
    };
    if (ask) return pending;
    if (held !== null)
      return {
        ok: true,
        text:
          'Waiting: the processor of this device has been overloaded for minutes, so the session has not started ' +
          'yet. It starts by itself when that is over, one session after the other; after 30 minutes one starts ' +
          'all the same, and the person can start it at any time. You get a notice with its id when it has ' +
          'started. Do not call this again for it. Until then start no large build or test run yourself. ' +
          `lotsman_session_stop with the id "${held.id}" takes it back. Settings: ${describeSpec(spec)}.${beyond}${hint}`,
        data: {
          status: 'waiting',
          reason: 'processor',
          id: held.id,
          ...specData(spec),
          ...(root ? { root: true } : {}),
          ...quotaData,
        },
      };
    const id = await Promise.race([started, this.#sleep(START_ANSWER_MS).then(() => undefined)]);
    if (id === undefined && !settled) {
      promised = true;
      return pending;
    }
    if (id === null || id === undefined)
      return refused(
        failure === null
          ? 'The session did not start.'
          : failure === 'folder' && spec.worktree
            ? 'The session did not start: its worktree could not be made.'
            : `The session did not start: ${failure}.`,
      );
    const made = spec.worktree && this.#host.ownFolder?.bySession().get(id);
    const where = made
      ? ` Its worktree is ${made.path}, on branch ${made.branch}. Lotsman made it; do not remove it yourself.`
      : '';
    return {
      ok: true,
      text:
        (root
          ? `Started top-level session ${id} on ${describeSpec(spec)}. It is not your child: you can ` +
            'send to it and read it, not stop or start it over.'
          : `Started session ${id} on ${describeSpec(spec)}.`) +
        where +
        beyond +
        hint,
      data: {
        status: 'started',
        id,
        ...specData(spec),
        ...(made ? { worktree: { path: made.path, branch: made.branch } } : {}),
        ...(root ? { root: true } : {}),
        ...quotaData,
      },
    };
  }

  /**
   * A start that names no account gets its starter's, on the same agent (ADR 0056): work a session hands on
   * stays with the subscription it was given to.
   */
  #onStartersAccount(caller: Caller, settings: unknown): unknown {
    if (typeof settings !== 'object' || settings === null || 'account' in settings) return settings;
    const from = this.#headOf(caller);
    if (from?.agentAccount === undefined || (settings as { agent?: unknown }).agent !== from.agent)
      return settings;
    return { ...settings, account: from.agentAccount };
  }

  /**
   * `lotsman_session_start` with `device` (#317, plan 4.6): the same start a person makes from the
   * Device row, so the device's host checks it. Only agent, folder and title cross for now: model,
   * effort, mode and MCP narrowing are the device's own settings and cannot be checked from here.
   */
  async #startOn(
    caller: Caller,
    wanted: unknown,
    settings: unknown,
    prompt: string,
  ): Promise<ControlResponse> {
    if (!this.#host.startOn) return refused('Refused: no paired device can be reached from this Lotsman.');
    const device = this.#deviceOf(wanted);
    if ('ok' in device) return device;
    const s = typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>) : {};
    const extra = onlyKeys(s, ['agent', 'cwd']);
    if (extra)
      return refused(
        `Refused: ${extra}; a start on another device takes only agent and cwd (the model is ` +
          `that device's own).`,
      );
    const agentWish = typeof s['agent'] === 'string' ? s['agent'].toLowerCase() : '';
    const offered = device.agents ?? (await this.#host.agentsOn?.(device.id)) ?? [];
    const agent = offered.find(
      (a) =>
        a.id.toLowerCase() === agentWish ||
        a.id.split(':')[0] === agentWish ||
        a.label.toLowerCase() === agentWish,
    );
    if (!agent)
      return refused(
        offered.length === 0
          ? `Refused: ${device.name} has not said yet which agents it offers; try again shortly.`
          : `Refused: ${device.name} offers no agent "${String(s['agent'])}". Offered: ${offered.map((a) => a.label).join(', ')}.`,
      );
    const cwd = s['cwd'];
    if (typeof cwd !== 'string' || !cwd.startsWith('/'))
      return refused(`Refused: "cwd" must be an absolute path on ${device.name}.`);
    const maxDepth = this.#limits.maxDepth ?? DEFAULT_MAX_DEPTH;
    if (this.#depth(caller.key) + 1 > maxDepth)
      return refused(`Refused: sessions may only go ${maxDepth} deep.`);
    const id = await this.#host.startOn(device.id, { agent: agent.id, cwd }, prompt, caller.id);
    if (id === null) return refused(`The session did not start on ${device.name}.`);
    return {
      ok: true,
      text: `Started session ${id} on ${device.name} (${agent.label}, ${cwd}). It runs there; read it with lotsman_sessions_list.`,
      data: { status: 'started', id, device: device.id, agent: agent.id, cwd },
    };
  }

  /** A paired, online device by id or name (any case), or why not. */
  #deviceOf(wanted: unknown): DeskDevice | ControlResponse {
    const devices = this.#host.devices?.() ?? [];
    if (devices.length === 0) return refused('Refused: no paired device can be reached from this Lotsman.');
    if (typeof wanted !== 'string' || wanted.trim() === '') return refused('Refused: "device" must be text.');
    const key = wanted.trim().toLowerCase();
    const device = devices.find((d) => d.id === wanted || d.name.toLowerCase() === key);
    if (!device)
      return refused(
        `Refused: no paired device "${wanted}". Paired: ${devices.map((d) => d.name).join(', ')}.`,
      );
    if (!device.online) return refused(`Refused: ${device.name} is offline.`);
    return device;
  }

  /**
   * `send`, `ask`, `read` and `list` with `device` (ADR 0035 §3). The device decides reach and rights;
   * here the caller's own limits apply first, and an interrupt never crosses. Its text counts as private:
   * this side cannot know that device's data tier.
   */
  async #onDevice(
    caller: Caller,
    kind: 'session_send' | 'session_ask' | 'session_read' | 'sessions_list',
    args: Record<string, unknown>,
  ): Promise<ControlResponse> {
    const device = this.#deviceOf(args['device']);
    if ('ok' in device) return device;
    const { device: _device, ...rest } = args;
    if (kind === 'sessions_list') {
      if (rest['agent'] !== undefined)
        return refused('Refused: the models of an agent on another device are not known here.');
      const extra = onlyKeys(rest, ['archived', ...LIST_KEYS]);
      if (extra) return refused(extra);
      const wish = listWish(rest);
      if (wish.status === 'failed' || wish.status === 'ended')
        return refused(`Refused: another device tells only which sessions are running, waiting or idle.`);
      if (!this.#host.listOn) return refused(`Refused: ${device.name} cannot be listed from here.`);
      const all = await this.#host.listOn(device.id);
      const reached = caller.main || this.#open ? all : startedFrom(caller.id, all);
      const wanted = rest['archived'] === true;
      const visible = reached.filter((row) => (row.archived === true) === wanted);
      const left = wanted ? 0 : reached.length - visible.length;
      const own = new Set(startedFrom(caller.id, all));
      const listed = chooseSessions(
        visible.map((row) => ({
          row,
          title: row.label,
          updatedAt: row.updatedAt,
          status: row.activity ?? ('idle' as const),
          favourite: row.favourite === true,
          own: own.has(row),
          subagent: row.agentChild === true,
        })),
        wish,
      );
      const sessions = listed.rows.map(({ row }) => ({ ...row, label: listedTitle(row.label) }));
      const rows = sessions.map(
        (row) =>
          `${row.id}  ${row.activity ?? 'idle'}  ${row.agent}${row.favourite ? '  favourite' : ''}  ${row.label}`,
      );
      const what = wanted ? 'archived sessions' : 'sessions';
      const none =
        visible.length === 0 ? `No ${what} on ${device.name}.` : `No such ${what} on ${device.name}.`;
      return {
        ok: true,
        text: [
          rows.length === 0 ? none : `${wanted ? 'Archived sessions' : 'Sessions'} on ${device.name}:`,
          ...rows,
          ...moreLines(listed, wish),
          ...archivedLeft(left),
        ].join('\n'),
        data: {
          device: device.id,
          sessions,
          ...moreData(listed),
          ...(left > 0 ? { moreArchived: left } : {}),
        },
      };
    }
    if (kind === 'session_read') {
      const id = this.#idOf(rest, ['id']);
      if (!this.#host.readOn) return refused(`Refused: ${device.name} cannot be read from here.`);
      const barred = caller.main ? null : await this.#remoteRefusal(caller, device, id);
      if (barred) return barred;
      const entries = await this.#host.readOn(device.id, id);
      const model = caller.main
        ? this.#host.mainModel()
        : caller.id === null
          ? null
          : (this.#host.modelOf?.(caller.id) ?? caller.model ?? null);
      const head = `Session ${id} on ${device.name}.`;
      if (model === null || isFreeModel(model))
        return {
          ok: true,
          text: `${head} Its text is withheld: another device's session may hold private data and you run on a free or unknown model.`,
          data: { id, device: device.id, withheld: true },
        };
      const answer = capTail(latestAnswerOf(entries), READ_CAP_BYTES);
      return {
        ok: true,
        text: answer.text === '' ? `${head} No answer yet.` : `${head} Latest answer:\n${answer.text}`,
        data: { id, device: device.id, answer: answer.text, truncated: answer.truncated },
      };
    }
    const ask = kind === 'session_ask';
    const id = this.#idOf(rest, ask ? ['id', 'question'] : ['id', 'message', 'interrupt']);
    if (rest['interrupt'] === true) return refused('Refused: an interrupt does not cross devices.');
    const message = messageOf(rest[ask ? 'question' : 'message'], ask ? 'question' : 'message');
    if (caller.id === null)
      return refused('Refused: this session has no id yet; send its first message first.');
    if (!this.#host.talkOn) return refused(`Refused: ${device.name} cannot be reached from here.`);
    const barred = await this.#remoteRefusal(caller, device, id);
    if (barred) return barred;
    const to = `${device.id}/${id}`;
    const limit = this.#calls.check(caller.key, to);
    if (limit) return refused(limit);
    const record = this.#headOf(caller);
    const label = caller.main ? 'main session' : record ? record.label : caller.id;
    const talk = await this.#host.talkOn(
      device.id,
      id,
      message,
      { session: caller.id, label },
      ask ? ASK_WAIT_MS : null,
    );
    this.#calls.sent(caller.key, to, 'sent');
    if (talk.status === 'sent')
      return {
        ok: true,
        text: `Sent to session ${id} on ${device.name}.`,
        data: { status: 'sent', id, device: device.id },
      };
    if (talk.status === 'open')
      return {
        ok: true,
        text: `Still open: session ${id} on ${device.name} has not finished that turn. Read it later with session_read and device.`,
        data: { status: 'open', id, device: device.id },
      };
    const answer = capTail(talk.answer, READ_CAP_BYTES);
    return {
      ok: true,
      text:
        answer.text === ''
          ? `Session ${id} on ${device.name} answered nothing.`
          : `Session ${id} on ${device.name}:\n${answer.text}`,
      data: { status: 'answered', id, device: device.id, answer: answer.text, truncated: answer.truncated },
    };
  }

  /**
   * Why `caller` does not reach `id` on `device`, or `null`. With agent calls off a session reaches only what
   * it started, on another device as here: the device answers for its own rights, not for this switch.
   */
  async #remoteRefusal(caller: Caller, device: DeskDevice, id: string): Promise<ControlResponse | null> {
    if (this.#open) return null;
    const listed = (await this.#host.listOn?.(device.id)) ?? [];
    if (startedFrom(caller.id, listed).some((session) => session.id === id)) return null;
    return refused(
      `Refused: session ${id} on ${device.name} is not one you or your children started. You reach only your own subtree.`,
    );
  }

  /** A notice that is about no turn: a start that came to nothing, the end of a slow move. */
  #tell(key: string, line: string): void {
    const lines = this.#notices.get(key) ?? new Map<string, string>();
    lines.set(`declined:${++this.#declined}`, line);
    this.#notices.set(key, lines);
    this.#onNotice?.();
  }

  /**
   * The spec with its model and effort as the agent's own value ids (`resolveOffered`: "Fable 5.2" or
   * "claude-fable-5-2" is `fable`), or why not. A value the agent's known answer does not offer is
   * refused with the valid ids, never dropped. An agent that has not answered here yet cannot be
   * checked; its wish goes through and is matched the same way once it answers (`resolveWanted`).
   */
  #matchOffered(spec: NewSessionSpec): NewSessionSpec | string {
    const options = this.#host.offered(spec.agent.id, spec.agent.account);
    if (options === null) return spec;
    const controls = projectConfigOptions([...options]);
    const out: { -readonly [K in keyof NewSessionSpec]: NewSessionSpec[K] } = { ...spec };
    const problems: string[] = [];
    for (const field of ['model', 'effort'] as const) {
      const wish = spec[field];
      if (wish === undefined) continue;
      const category = field === 'model' ? 'model' : 'thought_level';
      const resolved = resolveOffered(
        controls.find((control) => control.category === category) ?? null,
        wish,
      );
      if (resolved !== null) {
        out[field] = resolved;
        continue;
      }
      const valid = offeredValues(options, field);
      problems.push(
        valid === null
          ? `agent "${spec.agent.id}" has no ${field} choice, so "${wish}" cannot be applied; leave "${field}" out`
          : `agent "${spec.agent.id}" offers no ${field} "${wish}"; ${
              field === 'model' && valid.length > MODELS_LISTED
                ? this.#modelHelp(spec.agent, valid, wish)
                : `valid ${field} ids: ${valueList(valid)}`
            }`,
      );
    }
    return problems.length > 0 ? `Refused: ${problems.join('; ')}.` : out;
  }

  /** What helps after a wish that none of an agent's many models matched: the near ones, and where the rest is. */
  #modelHelp(agent: NewSessionSpec['agent'], models: readonly OfferedValue[], wish: string): string {
    const near = nearModels(models, wish);
    const some = near.length > 0 ? near : this.#modelsUsed(agent, models);
    return (
      `it offers ${models.length} models` +
      (some.length > 0 ? `; ${near.length > 0 ? 'near ids' : 'ids in use'}: ${valueList(some)}` : '') +
      `; lotsman_sessions_list with agent="${agent.id}" lists all, and with a word in their name only those`
    );
  }

  /** The models `agent` is used with, by any session here: its default first, then the last used. */
  #modelsUsed(
    agent: { readonly id: string; readonly account?: string },
    models: readonly OfferedValue[],
  ): OfferedValue[] {
    const used = this.#host
      .heads()
      .filter((head) => head.agent === agent.id && head.agentAccount === agent.account)
      .sort(byRecency)
      .flatMap((head) => this.#host.modelOf?.(head.id) ?? head.reported?.model ?? head.wanted?.model ?? []);
    return modelsInUse(models, used, defaultModelOf(this.#host.offered(agent.id, agent.account)));
  }

  /**
   * Every agent as a start may name it. One with many models shows the default and those in use, unless `agent`
   * asks for its models: then all of them, or those with every one of `words`.
   */
  #offers(asked: { readonly agent: string; readonly words: readonly string[] } | null): AgentOffer[] {
    const views = this.#quotaHint(() => this.#quotaViews(), []);
    return this.#host
      .specContext()
      .agents.filter((agent) => asked === null || agent.id === asked.agent)
      .map((agent) => {
        const offer = agentOffer(agent, this.#host.offered(agent.id, agent.account));
        const all = offer.models;
        const ids = all?.map((model) => model.id);
        const usedUp = quotaBlocks(views, agentKey(agent.id, agent.account), ids).map(quotaBlockText);
        const models =
          all === null
            ? null
            : asked !== null
              ? modelsWith(all, asked.words)
              : all.length > MODELS_LISTED
                ? this.#modelsUsed(agent, all)
                : all;
        const more = asked === null && all && models ? all.length - models.length : 0;
        return {
          ...offer,
          models,
          ...(more > 0 ? { moreModels: more } : {}),
          ...(usedUp.length > 0 ? { usedUp } : {}),
        };
      });
  }

  /** `sessions_list` for one agent: what it offers, with every model, and no sessions. */
  #offerOf(args: Record<string, unknown>): ControlResponse {
    const extra = onlyKeys(args, ['agent', 'word']);
    if (extra) return refused(`${extra} beside "agent", which lists the models of one agent and no sessions`);
    const words = wordsOf(args['word']);
    const agent = args['agent'];
    const agents = typeof agent === 'string' ? this.#offers({ agent, words }) : [];
    if (agents.length === 0) {
      const ids = new Set(this.#host.specContext().agents.map(({ id }) => id));
      return refused(`Refused: "agent" must be one of: ${[...ids].join(', ')}.`);
    }
    const none = words.length > 0 && agents.every(({ models }) => !models || models.length === 0);
    return {
      ok: true,
      text: [
        ...(none ? [`No model of ${agents[0]!.id} has "${words.join(' ')}" in its id or name.`] : []),
        ...agents.map(offerText),
      ].join('\n'),
      data: { agents },
    };
  }

  #idOf(args: Record<string, unknown>, keys: readonly string[]): string {
    const extra = onlyKeys(args, keys);
    if (extra) throw new Error(extra);
    const id = args['id'];
    if (typeof id !== 'string' || id === '') throw new Error('"id" must be a session id');
    return id;
  }

  /**
   * The reach rule for `send` and `stop`: only a session in the caller's subtree (its children and
   * theirs), and not one it ended. `reach` widens it: `open` is a plain send while agent calls are
   * open (ADR 0035 decision 1), `caused` a cancel of the turn the caller's own message started
   * (decision 5). Ending, and cancelling anything else, stays the subtree's.
   */
  #holdOrRefuse(caller: Caller, id: string, reach: 'own' | 'open' | 'caused' = 'own'): void {
    if (reach === 'open' && this.#open && id !== caller.id) return;
    if (reach === 'caused' && this.#calls.caused(caller.key, this.#keyOf(id))) return;
    if (!this.#below(id, caller.key))
      throw new Error(
        caller.main
          ? `Refused: session ${id} is not held by you. You may read the person's sessions, never send to or stop them.`
          : `Refused: session ${id} is not one you or your children started. You reach only your own subtree.`,
      );
  }

  /** Agent calls reach beyond the caller's subtree (ADR 0035 §3, one switch for all sessions). */
  get #open(): boolean {
    return (this.#limits.agentCalls ?? DEFAULT_AGENT_CALLS).open;
  }

  /** What the main session or a session is called in the line in front of its message. */
  #originOf(caller: Caller): string {
    if (caller.main) return originLine(null);
    const record = this.#headOf(caller);
    return originLine(record ? record.label : (caller.id ?? 'unknown'));
  }

  /**
   * Deliver an agent's message to `id`: reach, the loop limits, and the sender line in front.
   * A refusal is an answer, never a throw past `handle`.
   */
  #deliver(
    caller: Caller,
    id: string,
    message: string,
    interrupt: boolean,
  ): ControlResponse | 'sent' | 'queued' | 'steering' | 'interrupting' {
    const subagent = this.#subagentRefusal(id);
    if (subagent) return subagent;
    // An interrupt is a cancel: outside the subtree only of a turn this caller caused.
    if (
      interrupt &&
      this.#open &&
      !this.#below(id, caller.key) &&
      !this.#calls.caused(caller.key, this.#keyOf(id))
    )
      return refused(
        `Refused: session ${id} is not one you or your children started, so you cannot interrupt it. ` +
          'Send the message without "interrupt": it follows the turn that runs there.',
      );
    this.#holdOrRefuse(caller, id, interrupt ? 'caused' : 'open');
    if (this.#ended.has(id)) return refused(`Refused: session ${id} was ended.`);
    // A session another device took over is a read-only copy here (ADR 0040): sending would start its
    // agent again on this device, beside the one that carries on there.
    const moved = this.#host.head(id)?.movedTo;
    if (moved) return refused(`Refused: session ${id} continues on ${moved.name}. Send it there.`);
    if (!this.#below(id, caller.key) && this.#host.ownFolder?.isAway?.(id))
      return refused(
        `Refused: session ${id} was put away with its working folder, and only its person or whoever started it brings that back.`,
      );
    // Said now and not after "sent": the agent would not be started there. A worktree that was put away is no such
    // case, for the message brings it back.
    const folder = this.#host.ownFolder?.isAway?.(id) ? null : (this.#host.missingFolder?.(id) ?? null);
    if (folder !== null)
      return {
        ok: false,
        text: `Not sent: the folder of session ${id} (${folder}) is no longer there, so its agent cannot be started. ${FOLDER_WAY_ON}`,
        data: { status: 'not-sent', failure: 'folder', id },
      };
    const limit = this.#calls.check(caller.key, this.#keyOf(id));
    if (limit) return refused(limit);
    // A retired child is reopened, which starts its agent again: the same limit and check as a start.
    if (this.#host.live(id) === null) {
      const room = this.#roomFor(this.#held.get(id) ?? caller.key);
      if (room) return refused(room);
    }
    const how = this.#host.send(id, this.#sentText(caller, message), interrupt);
    this.#calls.sent(caller.key, this.#keyOf(id), how);
    return how;
  }

  /** What an agent's message to another session says there: the sender line in front. */
  #sentText(caller: Caller, message: string): string {
    return `${this.#originOf(caller)}\n${message}`;
  }

  #send(caller: Caller, args: Record<string, unknown>): ControlResponse {
    const id = this.#idOf(args, ['id', 'message', 'interrupt']);
    const message = messageOf(args['message'], 'message');
    const interrupt = args['interrupt'];
    if (interrupt !== undefined && typeof interrupt !== 'boolean')
      return refused('"interrupt" must be true or false');
    const sentAt = this.#now();
    const how = this.#deliver(caller, id, message, interrupt === true);
    if (typeof how !== 'string') return how;
    // One that joined a running turn is in the hands of its agent.
    if (how !== 'steering')
      this.#sent.add(id, {
        key: caller.key,
        text: this.#sentText(caller, message).trim(),
        sentAt,
        queued: how !== 'sent',
      });
    this.observe(id);
    const text =
      how === 'interrupting'
        ? `Interrupting: the running turn of session ${id} is being cancelled; the message follows once it has stopped, after what was queued before it.`
        : how === 'steering'
          ? `Added to the running turn of session ${id}: the agent reads it at its next step, so after a tool that is running now.`
          : how === 'queued'
            ? `Queued: session ${id} is busy; the message follows its turn.`
            : `Sent to session ${id}.`;
    return { ok: true, text, data: { status: how, id } };
  }

  /**
   * `lotsman_session_ask` (ADR 0035 §1): `send` plus a wait on the turn it caused, answered with that
   * turn's reply as `read` gives it. After `ASK_WAIT_MS` the call answers "still open" with an id; a
   * call with `ask` waits again. Never a card's content: a target waiting on its person says so.
   */
  async #askSession(caller: Caller, args: Record<string, unknown>): Promise<ControlResponse> {
    const extra = onlyKeys(args, ['id', 'question', 'ask']);
    if (extra) return refused(extra);
    let open: { key: string; target: string; until: Promise<SessionStatus> };
    let askId: string;
    if (args['ask'] !== undefined) {
      askId = String(args['ask']);
      const found = this.#openAsks.get(askId);
      if (!found || found.key !== caller.key) return refused(`No open ask ${askId}.`);
      open = found;
    } else {
      const id = this.#idOf(args, ['id', 'question']);
      const question = messageOf(args['question'], 'question');
      // Counted before the message goes out: a send that starts the turn at once records it.
      const from = this.#host.record(id)?.turns.length ?? 0;
      const how = this.#deliver(caller, id, question, false);
      if (typeof how !== 'string') return how;
      // Looked at no sooner than the next `observe`, so the wait is in place before any turn can end.
      const until = new Promise<SessionStatus>((done) => {
        const waits = this.#turnWaits.get(id) ?? [];
        const text = this.#sentText(caller, question).trim();
        waits.push({ text, from, sentAt: this.#now(), started: false, done });
        this.#turnWaits.set(id, waits);
      });
      askId = `ask_${++this.#asked}`;
      open = { key: caller.key, target: id, until };
      this.#openAsks.set(askId, open);
    }
    const status = await Promise.race([open.until, this.#sleep(ASK_WAIT_MS).then(() => null)]);
    if (status === null)
      return {
        ok: true,
        text: `Still open: session ${open.target} has not finished that turn. Ask again with ask="${askId}".`,
        data: { status: 'open', ask: askId, id: open.target },
      };
    this.#openAsks.delete(askId);
    if (status === 'waiting')
      return {
        ok: true,
        text: `Session ${open.target} is waiting for its person; their answer is theirs to give.`,
        data: { status: 'waiting', id: open.target },
      };
    if (status === 'ended')
      return {
        ok: true,
        text: `Session ${open.target} was ended before it answered.`,
        data: { status: 'ended', id: open.target },
      };
    const read = this.#read(caller, { id: open.target });
    // `failed` stays: the turn is over and there is no answer to it. So does a question that never arrived.
    if (read.data?.['status'] === 'failed' || read.data?.['undelivered'] !== undefined) return read;
    return { ...read, data: { ...read.data, status: 'answered' } };
  }

  /** `id`'s turns, with every wait on it placed; one read of the record. */
  #placed(id: string, waits: readonly TurnWait[]): readonly SessionRecord['turns'][number][] {
    const turns = this.#host.record(id)?.turns ?? [];
    placeMessages(waits, turns);
    return turns;
  }

  /**
   * `id` was seen running: an ask whose message is in the record now watches that turn. Read at once
   * when the target has just started running, at most once per `START_CHECK_MS` while it runs on.
   */
  #markStarted(id: string, justStarted: boolean): void {
    const waits = this.#turnWaits.get(id);
    if (!waits?.some((wait) => !wait.started)) return;
    const now = this.#now();
    if (!justStarted && now - (this.#startChecks.get(id) ?? -Infinity) < START_CHECK_MS) return;
    this.#startChecks.set(id, now);
    this.#placed(id, waits);
    for (const wait of waits) if (wait.index !== undefined) wait.started = true;
  }

  /**
   * `id` was seen not running: every ask whose own turn has ended is answered — seen running, or
   * followed by anything, or failed. A session that waits on its person or was ended answers every
   * ask at once, as before: what it waits for is not the agent's to give. A failed one whose turn never
   * went out does not: the message may be what starts it again.
   */
  #settleWaits(id: string, status: SessionStatus): void {
    const waits = this.#turnWaits.get(id);
    if (!waits) return;
    const turns = this.#placed(id, waits);
    const left = waits.filter((wait) => {
      const placed = wait.index !== undefined;
      const answered = placed && (wait.index ?? 0) < turns.length - 1;
      const over =
        status === 'waiting' ||
        status === 'ended' ||
        (placed && (status === 'failed' || lostAt(turns, wait.index!) !== null));
      if (!over && !wait.started && !answered) return true;
      wait.done(status);
      return false;
    });
    if (left.length > 0) this.#turnWaits.set(id, left);
    else {
      this.#turnWaits.delete(id);
      this.#startChecks.delete(id);
    }
  }

  /** What `id` is doing; an idle session whose last turn brought no answer has failed. */
  #status(id: string, failure: () => unknown): SessionStatus {
    if (this.#ended.has(id)) return 'ended';
    const status = this.#host.live(id)?.status ?? 'idle';
    return status === 'idle' && failure() !== null ? 'failed' : status;
  }

  /** The failed turn of a session as its head has it: the mark says whether, only a line says why. */
  #failureOf(head: SessionHead | undefined): ReturnType<typeof turnFailureOf> {
    return head?.lastTurnFailed === true ? turnFailureOf(this.#host.ending(head.id)) : null;
  }

  /** The record of the session that calls, `undefined` before it has an id. */
  #headOf(caller: Caller): ListedSession | undefined {
    return caller.id === null ? undefined : this.#host.head(caller.id);
  }

  /**
   * What `caller` may read and list: the main session everything, any other session its own subtree. A
   * subagent (ADR 0051) is read by whoever runs it or may read the session that does.
   */
  #visible(caller: Caller, id: string, records: readonly SessionHead[]): boolean {
    if (caller.main || this.#open) return true;
    let at = id;
    for (let step = 0; step < MAX_WALK; step++) {
      const record = records.find((candidate) => candidate.id === at);
      if (!record || !isAgentChild(record)) break;
      at = record.parent!;
      if (at === caller.id) return true;
    }
    return this.#below(at, caller.key);
  }

  /** Why nothing is sent to `id` or stopped in it, when it is a subagent (ADR 0051); else `null`. */
  #subagentRefusal(id: string): ControlResponse | null {
    const record = this.#host.head(id);
    if (!record || !isAgentChild(record)) return null;
    return refused(
      `Refused: ${id} is a subagent that the agent of session ${record.parent} runs by itself. You can read it; ` +
        `send to or stop ${record.parent} instead.`,
    );
  }

  /**
   * Status, title and the latest answer. The answer is withheld when the session's data tier is not
   * known to be public and the caller's model is free or unknown (point 3, the data tier).
   */
  #read(caller: Caller, args: Record<string, unknown>): ControlResponse {
    const id = this.#idOf(args, ['id', 'trace', 'traceMethod', 'traceSince']);
    const traceCount = args['trace'];
    if (
      traceCount !== undefined &&
      (typeof traceCount !== 'number' ||
        !Number.isInteger(traceCount) ||
        traceCount < 1 ||
        traceCount > TRACE_MAX_LINES)
    )
      return refused(`Refused: "trace" is a line count from 1 to ${TRACE_MAX_LINES}.`);
    const traceMethod = args['traceMethod'];
    const traceSince = args['traceSince'];
    if (traceMethod !== undefined && (typeof traceMethod !== 'string' || traceMethod === ''))
      return refused('Refused: "traceMethod" is an ACP method name, e.g. session/prompt.');
    if (traceSince !== undefined && (typeof traceSince !== 'string' || Number.isNaN(Date.parse(traceSince))))
      return refused('Refused: "traceSince" is an ISO time.');
    const filter = {
      ...(typeof traceMethod === 'string' ? { method: traceMethod } : {}),
      ...(typeof traceSince === 'string' ? { since: traceSince } : {}),
    };
    const record = this.#visible(caller, id, this.#host.heads()) ? this.#host.record(id) : undefined;
    if (!record) return refused(`No session ${id} in your reach.`);
    const failed = turnFailureOf(record.turns);
    const status = this.#status(id, () => failed);
    const failure = status === 'failed' ? failed : null;
    // The kind and the end of a limit. The provider's words are the session's text: `reason`, further down.
    const why = failure
      ? { failure: failure.kind, ...(failure.until !== null ? { until: failure.until } : {}) }
      : {};
    const title = labelOf(record);
    const model = caller.main
      ? this.#host.mainModel()
      : caller.id === null
        ? null
        : (this.#host.modelOf?.(caller.id) ?? caller.model ?? null);
    const withheld = this.#host.dataTier(id) !== 'public' && (model === null || isFreeModel(model));
    const kind = failure
      ? ` (${failure.kind}${failure.until !== null ? ` until ${failure.until}` : ''})`
      : '';
    // Whoever sent it. Then nothing came after it, so there is no answer either.
    const lost = lostAtEnd(record.turns);
    const undelivered = lost === null ? {} : { undelivered: lost.why ?? lost.state };
    const head =
      `Session ${title} (${id}): ${status}${kind}.` +
      (lost === null ? '' : ` The last message to it was not delivered: ${lostReason(lost)}`);
    if (withheld)
      return {
        ok: true,
        text: `${head} Its text is withheld: the session may hold private data and you run on a free or unknown model.`,
        data: {
          id,
          title,
          status,
          ...why,
          ...undelivered,
          held: this.#held.get(id) === caller.key,
          withheld: true,
        },
      };
    if (typeof traceCount === 'number') {
      const lines = this.#host.trace?.(id, traceCount, filter) ?? null;
      if (lines === null)
        return {
          ok: true,
          text: `${head} No ACP trace: the process that runs it does not keep one (LOTSMAN_ACP_TRACE is off).`,
          data: { id, title, status, trace: null },
        };
      // Newest last; a cap cuts the oldest, so the end of a turn is what survives.
      const kept = capTail(lines.join('\n'), TRACE_CAP_BYTES);
      return {
        ok: true,
        text: `${head} ACP trace, ${lines.length} line(s), oldest first:\n${kept.text}`,
        data: {
          id,
          title,
          status,
          trace: kept.text === '' ? [] : kept.text.split('\n'),
          truncated: kept.truncated,
        },
      };
    }
    const answer = capTail(latestAnswer(record), READ_CAP_BYTES);
    const reason = failure?.reason ?? null;
    const said = reason === null ? head : `${head} The agent's reason: "${reason}"`;
    return {
      ok: true,
      text:
        lost !== null
          ? said
          : answer.text === ''
            ? `${said} No answer yet.`
            : `${said} Latest answer:\n${answer.text}`,
      data: {
        id,
        title,
        status,
        ...why,
        ...(reason === null ? {} : { reason }),
        ...undelivered,
        held: this.#held.get(id) === caller.key,
        answer: answer.text,
        truncated: answer.truncated,
      },
    };
  }

  /** Allowances are a hint: whatever goes wrong reading them must not stop a listing or a start. */
  #quotaHint<T>(read: () => T, none: T): T {
    try {
      return read();
    } catch {
      return none;
    }
  }

  #quotaViews(): readonly QuotaProviderView[] {
    return this.#host.quota?.() ?? [];
  }

  #list(caller: Caller, args: Record<string, unknown>): ControlResponse {
    if (args['agent'] !== undefined) return this.#offerOf(args);
    const extra = onlyKeys(args, ['archived', ...LIST_KEYS]);
    if (extra) return refused(extra);
    const wish = listWish(args);
    const wanted = args['archived'] === true;
    const records = this.#host.heads();
    const away = archivedIds(records);
    // The ended subagents of a day would bury the sessions: a few per parent, and how many more there are.
    const older = olderSubagents(records, (id) => this.#host.live(id) !== null);
    const reached = records.filter(
      (record) => record.id !== caller.id && this.#visible(caller, record.id, records),
    );
    // Put away by the person: out of the way for an agent too, unless it asks (ADR 0055).
    const visible = reached.filter((record) => away.has(record.id) === wanted);
    const archived = wanted
      ? 0
      : reached.filter((record) => away.has(record.id) && !isAgentChild(record)).length;
    // Here too: a start that took long has answered before its worktree was there.
    const worktrees = this.#host.ownFolder?.bySession();
    // A search looks at those too: it names what it wants.
    const shown = isSearch(wish)
      ? visible
      : visible.filter(
          (record) => !isAgentChild(record) || older.get(record.parent!)?.has(record.id) !== true,
        );
    const listed = chooseSessions(
      shown.map((record) => ({
        record,
        title: record.label,
        updatedAt: record.updatedAt,
        status: this.#status(record.id, () => this.#failureOf(record)),
        favourite: isFavourite(record),
        own: this.#below(record.id, caller.key),
        subagent: isAgentChild(record),
      })),
      wish,
    );
    const sessions = listed.rows.map(({ record, status }) => {
      const subagent = isAgentChild(record);
      const holder = subagent ? record.parent! : this.holderOf(record.id);
      const worktree = worktrees?.get(record.id);
      return {
        id: record.id,
        title: listedTitle(record.label),
        agent: record.agent,
        ...(record.agentAccount === undefined ? {} : { account: record.agentAccount }),
        status,
        held: this.#held.get(record.id) === caller.key,
        ...(isFavourite(record) ? { favourite: true as const } : {}),
        ...(holder !== null ? { parent: holder } : {}),
        ...(subagent ? { subagent } : {}),
        ...(worktree ? { worktree } : {}),
      };
    });
    const left = visible.length - shown.length;
    const agents = this.#offers(null);
    const own = this.#mcpOf(caller);
    const offers = this.#host.specContext().mcpServers ?? [];
    const mcpServers = offers.map((offer) => ({
      name: offer.name,
      defaultOn: offer.on,
      yours: own.includes(offer.name),
    }));
    const devices = this.#host.devices?.() ?? [];
    const limits = this.#limits;
    const running = this.#running(caller.key);
    const asks = limits.askBeforeStart;
    const maxDepth = limits.maxDepth ?? DEFAULT_MAX_DEPTH;
    const canStart = this.#depth(caller.key) + 1 <= maxDepth;
    const rows =
      sessions.length === 0
        ? [
            visible.length > 0
              ? `No such ${wanted ? 'archived ' : ''}sessions in your reach.`
              : wanted
                ? 'No archived sessions in your reach.'
                : caller.main
                  ? 'No sessions.'
                  : 'No sessions in your reach: you have started none.',
            ...archivedLeft(archived),
          ].join('\n')
        : sessions
            .map(
              (row) =>
                `${row.id}  ${row.status}  ${row.agent}${row.held ? '  held' : ''}` +
                `${'favourite' in row ? '  favourite' : ''}` +
                `${'subagent' in row ? `  subagent of ${row.parent}` : 'parent' in row && !row.held ? `  under ${row.parent}` : ''}` +
                `  ${row.title}${row.worktree ? `  in ${row.worktree.path} on ${row.worktree.branch}` : ''}`,
            )
            .concat(
              moreLines(listed, wish),
              left > 0 ? [`(${left} more ended subagents)`] : [],
              archivedLeft(archived),
            )
            .join('\n');
    const waits = [...this.#starting].filter(({ key, waits }) => key === caller.key && waits !== null);
    const text = [
      rows,
      ...waits.map(({ waits: id, spec }) =>
        `${id}  not started yet, waits for the processor  ${spec.agent.id}  ${spec.title ?? ''}`.trimEnd(),
      ),
      '',
      ...(canStart
        ? [
            `Agents a session can start on (yours running now: ${running} of ${limits.maxChildren}; ` +
              `${asks ? 'a start may ask the person first' : 'a start runs at once'}):`,
            ...agents.map(offerText),
            ...(mcpServers.length > 0
              ? ['', 'MCP servers for a start (settings.mcp):', ...offerLines(offers, own)]
              : []),
          ]
        : [`You cannot start sessions: sessions may only go ${maxDepth} deep.`]),
      ...(devices.length > 0 ? ['', 'Paired devices (read-only here):', ...devices.map(deviceText)] : []),
    ].join('\n');
    return {
      ok: true,
      text,
      data: {
        sessions,
        ...(waits.length > 0
          ? {
              waiting: waits.map(({ waits: id, spec }) => ({
                id,
                agent: spec.agent.id,
                ...(spec.title === undefined ? {} : { title: spec.title }),
              })),
            }
          : {}),
        ...moreData(listed),
        ...(left > 0 ? { moreSubagents: left } : {}),
        ...(archived > 0 ? { moreArchived: archived } : {}),
        agents,
        mcpServers,
        devices,
        running,
        maxChildren: limits.maxChildren,
        askBeforeStart: asks,
        canStart,
      },
    };
  }

  /**
   * `session_reset` (ADR 0029): the caller starts **itself** over, and only itself. A fresh child is a
   * `stop` and a `start`, which keep the start rules a reset would skip. Answered at once; the host does
   * it when the caller's turn has ended, because the turn that asks is the one that would be cut off.
   */
  #reset(caller: Caller, args: Record<string, unknown>): ControlResponse {
    const extra = onlyKeys(args, ['note']);
    if (extra) return refused(extra);
    const raw = args['note'];
    if (raw !== undefined && typeof raw !== 'string') return refused('"note" must be text');
    const note = raw === undefined || raw.trim() === '' ? null : raw.trim();
    if (note !== null && note.length > MAX_RESET_NOTE_LENGTH)
      return refused(`"note" is longer than ${MAX_RESET_NOTE_LENGTH} characters: say it in a few sentences`);
    if (caller.id === null)
      return refused('Refused: this session has no id yet; there is nothing to start over.');
    this.#host.reset(caller.id, note);
    return {
      ok: true,
      text:
        'Requested: this conversation starts over when this turn ends. The fresh one has the same ' +
        'settings and still holds your sessions' +
        (note === null ? '.' : ', and it is given your note before its first message.') +
        ' End your turn now with one short sentence; do not call this again.',
      data: { status: 'requested', id: caller.id, note: note !== null },
    };
  }

  /**
   * `lotsman_session_account` (ADR 0056): a session below the caller goes on with another account of its agent,
   * its conversation with it. Checked as a start on that account in the same folder. Where a start would ask the
   * person first, this refuses and leaves it to them. Sends nothing, and never interrupts a turn.
   */
  async #changeAccount(caller: Caller, args: Record<string, unknown>): Promise<ControlResponse> {
    const id = this.#idOf(args, ['id', 'account']);
    const name = args['account'];
    if (typeof name !== 'string' || name === '')
      return refused(`"account" must be an account as lotsman_sessions_list names it, or "${FIRST_ACCOUNT}"`);
    const subagent = this.#subagentRefusal(id);
    if (subagent) return subagent;
    this.#holdOrRefuse(caller, id);
    const record = this.#host.head(id);
    if (!record || this.#ended.has(id)) return refused(`Refused: session ${id} has ended.`);
    if (!this.#host.changeAccount)
      return refused('Refused: this Lotsman cannot change the account of a session.');
    const context = this.#host.specContext();
    const checked = validateNewSessionSpec({ agent: record.agent, account: name, cwd: record.cwd }, context);
    if (!checked.ok) return refused(`Refused: ${checked.problems.join('; ')}.`);
    const { spec } = checked;
    const account = spec.agent.account ?? null;
    if ((record.agentAccount ?? null) === account)
      return { ok: true, text: `Session ${id} is on that account already.`, data: { id, account: name } };
    const status = this.#host.live(id)?.status;
    if (status === 'running' || status === 'waiting')
      return refused(`Refused: session ${id} is ${status}. Wait until its turn has ended, or stop it.`);
    if (!this.#host.room().enough)
      return refused('Refused: this device is short of memory. Try again later.');
    const own = this.#ownServers(caller, spec, context.mcpServers ?? []);
    const has = this.#host.mcpOf?.(id) ?? record.mcp ?? null;
    const starts = !own.held || has === null || has.includes(ownMcpMark(spec.agent.id));
    const asks =
      (starts && own.missing.length > 0) ||
      (this.#limits.askBeforeStart &&
        startAsksPerson(spec, {
          roots: this.#limits.roots,
          agentMode: this.#host.agentMode(spec),
          ...(this.#realpath ? { realpath: this.#realpath } : {}),
        }));
    if (asks)
      return refused(
        'Refused: a start on that account would ask the person first, so only they can move it, in the chat of ' +
          `session ${id} under the chat options, Account.`,
      );
    let answered = false;
    const moved = this.#host.changeAccount(id, account).then(
      () => null,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    void moved.then((why) => {
      if (!answered) return;
      const how = why === null ? `is on account "${name}" now` : `stayed on its account: ${why}`;
      this.#tell(caller.key, `Session ${id} ${how}.`);
    });
    // A long conversation takes its agent longer to load than a tool call may last.
    const why = await Promise.race([moved, this.#sleep(START_ANSWER_MS).then(() => undefined)]);
    if (why === undefined) {
      answered = true;
      return {
        ok: true,
        text: `Pending: session ${id} is still being loaded on account "${name}". You get a notice when it is there, or why not.`,
        data: { id, account: name, status: 'pending' },
      };
    }
    if (why !== null) return refused(why);
    const { hint, data } = this.#usedUpHint(spec, this.#host.modelOf?.(id));
    return {
      ok: true,
      text: `Session ${id} is on account "${name}" now, with its conversation. Nothing was sent to it; lotsman_session_send goes on.${hint}`,
      data: { id, account: name, ...data },
    };
  }

  async #stop(caller: Caller, args: Record<string, unknown>): Promise<ControlResponse> {
    const id = this.#idOf(args, ['id', 'end']);
    const end = args['end'];
    if (end !== undefined && typeof end !== 'boolean') return refused('"end" must be true or false');
    const waiting = [...this.#starting].find((start) => start.waits === id && start.key === caller.key);
    if (waiting) {
      this.#host.dropStart?.(id);
      return { ok: true, text: `Taken back: ${id} will not start.`, data: { id, status: 'taken-back' } };
    }
    const subagent = this.#subagentRefusal(id);
    if (subagent) return subagent;
    this.#holdOrRefuse(caller, id, end === true ? 'own' : 'caused');
    if (this.#ended.has(id))
      return { ok: true, text: `Session ${id} was already ended.`, data: { id, status: 'ended' } };
    if (end === true) {
      // Marked first, so the end's own state moves raise no notice.
      this.#ended.add(id);
      for (const [key, lines] of this.#notices) {
        lines.delete(id);
        lines.delete(movedKey(id));
        if (lines.size === 0) this.#notices.delete(key);
      }
      try {
        await this.#host.end(id);
        this.#dropStartsOf(id);
      } catch (error) {
        // It still runs, so it must stay possible to end it.
        this.#ended.delete(id);
        throw error;
      }
      // An ended session runs no turn: an ask on it is answered now, not left to time out each call.
      this.#settleWaits(id, 'ended');
      return { ok: true, text: `Ended session ${id}.`, data: { id, status: 'ended' } };
    }
    const cancelled = this.#host.cancel(id);
    return {
      ok: true,
      text: cancelled ? `Cancelled the running turn of session ${id}.` : `Session ${id} ran no turn.`,
      data: { id, status: cancelled ? 'cancelled' : 'idle' },
    };
  }
}

/** The sessions of another device that the session `caller` started there, with everything beneath them. */
function startedFrom(caller: string | null, sessions: readonly WireSession[]): WireSession[] {
  if (caller === null) return [];
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return sessions.filter((session) => {
    let at: WireSession | undefined = session;
    for (let step = 0; at !== undefined && step < MAX_WALK; step++) {
      if (at.parentDevice !== undefined) return at.parentDevice === PARENT_ON_READER && at.parent === caller;
      at = at.parent === undefined ? undefined : byId.get(at.parent);
    }
    return false;
  });
}
