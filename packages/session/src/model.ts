/**
 * The session record — what a lotsman session *is*.
 *
 * The design rule that shaped this file, taken from beifahrer's ADR 0006 ("recipes are data and
 * hold no gate") and restated for sessions: **a session is a scope, not a permission.** The record
 * below says what is *reachable* — which agent, which directory, which conversation it belongs to.
 * It cannot say what is *allowed*, because there is no field for it. There is no allow-list to
 * store, therefore none to hand on, therefore a session passed around in a group chat is a
 * corridor and not a key.
 *
 * `assertScopeIsNotAuthority` in `@lotsman/acp` is the runtime canary over the same idea, because a
 * TypeScript type cannot stop a later `{ ...session, grants: [...] }`. The canary is what makes
 * this type more than a comment.
 *
 * `boundTo` is optional **on purpose**: lotsman has to run standalone, with no curlew anywhere
 * near it. A messenger integration binds a session to a conversation later; a person at a terminal
 * does not. Nothing else changes.
 */

import { assertScopeIsNotAuthority } from '@lotsman/acp/gate';
import type { SessionId } from '@lotsman/acp/types';

/** Who is in the session. `'local'` is the only value Scheibe 1 can produce. */
export type Principal = string;

/** The stand-in principal for a person at a terminal. A real name arrives with a real surface. */
export const LOCAL_PRINCIPAL: Principal = 'local';

/**
 * Who wrote a line. `host` is the embedding application, never the agent: a line an app built on
 * lotsman put into its own conversation (an order placed, a draft saved), recorded next to the agent's
 * so a resumed session shows both in the order they happened.
 */
export type EntryKind = 'user' | 'agent' | 'thought' | 'tool' | 'system' | 'host';

/**
 * How large a recorded tool input may be, as `JSON.stringify` counts it.
 *
 * The record keeps a tool call's input so a host can recognise *its own* MCP call in a transcript —
 * a `create_order` with the arguments it was given. It does not keep a file an agent wrote or a
 * page it fetched: the session file is read in full on every write, and one pasted dump would make
 * each later line pay for it. Over the cap the input is dropped and `rawInputOmitted` says so.
 */
export const TOOL_INPUT_MAX = 8 * 1024;

/**
 * One MCP tool the call reached.
 *
 * `reported` is the agent's own account (opencode's `rawOutput.metadata.toolCalls`), with the input
 * and status it saw. `code` is read off the source of a code-mode call (`tools.<server>.<tool>(`)
 * and is a claim about what the code *names*, not what ran — so it carries no input and no status.
 */
export interface McpCall {
  server: string;
  tool: string;
  input?: unknown;
  status?: string;
  source: 'reported' | 'code';
}

/**
 * What one `tool_call`/`tool_call_update` line said about the call, beyond its text.
 *
 * Only the fields the line itself carried are set: an update is a delta, and filling in an absent
 * field here would be lotsman inventing a state the agent never sent. Folding the deltas into one
 * view is the projection's job (`toTranscriptItems`), where it can be undone. `rawOutput` and
 * `content` are never stored — they are the tool's result, which is the agent's to keep.
 */
export interface ToolCallRecord {
  kind?: string;
  title?: string;
  status?: string;
  rawInput?: unknown;
  /** Set when the line carried a `rawInput` larger than `TOOL_INPUT_MAX`, which was dropped. */
  rawInputOmitted?: true;
  mcp?: readonly McpCall[];
}

/** A line the embedding application recorded. `type` and `data` are the host's own; lotsman reads neither. */
export interface HostRecord {
  type: string;
  data?: unknown;
  /**
   * A themed icon name drawn in front of the text. Stored rather than passed at draw time, so a
   * resumed session shows the line the way it looked when the host wrote it.
   */
  icon?: string;
}

/**
 * One line of the transcript.
 *
 * The transcript is a *record of what happened*, not a re-derivation of it: an agent's own
 * `session/load` is the authority on history, and lotsman's copy exists so `lotsman sessions` and
 * `lotsman resume` can show something without spawning a process. A transcript that claimed more
 * than that would be a second source of truth about someone else's conversation.
 *
 * `text` is always the line a human reads, for every kind. The structured fields sit beside it and
 * a reader that knows none of them — `lotsman sessions`, an older lotsman — still has the whole story.
 */
export interface TranscriptEntry {
  kind: EntryKind;
  text: string;
  /** ISO 8601. Supplied by the caller, so the model stays pure and a test can pin the clock. */
  at: string;
  /** The agent's `sessionId`, when the entry came from a session that has one. */
  sessionId?: SessionId;
  /** A tool call's `toolCallId`, for `kind: 'tool'`. */
  toolCallId?: string;
  /** What the protocol line said about the call, for `kind: 'tool'`. Absent on lines older lotsman wrote. */
  tool?: ToolCallRecord;
  /** The host's own payload, for `kind: 'host'`. */
  host?: HostRecord;
  /**
   * The title a `session_info_update` carried, beside its `title: …` line. `appendTurns` folds it
   * into `SessionRecord.agentTitle`, so the record learns the agent's name for the session through
   * the same write that records the line — no second store call to forget.
   */
  agentTitle?: string;
  /**
   * `true` on the `user` line of a prompt lotsman sent, which is one whole message: it always starts a
   * bubble of its own, where streamed `user_message_chunk` fragments join the one before them.
   */
  prompt?: true;
  /**
   * `true` on a `prompt` line that was added to the running turn instead of starting one (ADR 0037), so
   * the record says the turn was not restarted.
   */
  steered?: true;
  /** What a `system` line about background work says, so a surface can word it in its own language. */
  task?: TaskNote;
  /**
   * Small previews of the images a prompt carried, for `kind: 'user'`. The bytes that were sent are
   * not stored: a preview is a few kilobytes, the original megabytes.
   */
  images?: EntryImage[];
  /**
   * About the person's message above this line, on the first line of its turn: the transcript is only
   * appended to, and the agent announces a message's cursor after the message was written (ADR 0044).
   */
  promptRef?: PromptRef;
  /** Set on the `system` line of a turn that failed. */
  failure?: TurnFailure;
  /** How many pictures the message had that did not come along (a paired device's lines carry none). */
  picturesLeft?: number;
  /** Something the agent said beside its answer, or a model change it made; on a `system` line. */
  notice?: EntryNotice;
  /** What became of earlier messages of the person; on a `system` line. The transcript is only appended to. */
  delivery?: Delivery;
  /**
   * What the agent showed, for a surface that can draw it (ADR 0065); on an `agent` line whose `text` says all
   * of it as Markdown. With a `toolCallId`, the line stands for that call and takes its row.
   */
  fragment?: EntryFragment;
  /**
   * On an `agent` line, what the agent wrote where that is more than `text`: with the expression tags a voice acts on
   * (ADR 0069, point 11). Only a voice reads it.
   */
  spoken?: string;
  /** On the `user` line of a message that answers a fragment (ADR 0065). `text` says all of it to the agent. */
  answers?: FragmentAnswer;
}

/** `data` is `@lotsman/core`'s to read (`readFragment`), which checks it each time: here it is only kept. */
export interface EntryFragment {
  /** The same for the same call, so one that is told twice is on record once. */
  readonly id: string;
  readonly data: unknown;
  /** The page that belongs to it (ADR 0066), by the name `SessionStore.keepPage` was given. Not in `data`. */
  readonly page?: string;
}

/** What a kept page is called: the start of its SHA-256, so the same page is one file, and a name reaches no other. */
export const isPageName = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

export interface FragmentAnswer {
  /** The `EntryFragment.id`. */
  readonly fragment: string;
  /** What the person chose, in the words they saw. */
  readonly values: readonly string[];
}

/** Whether messages reached the agent, on a line after them. The newest line about a message counts. */
export interface Delivery {
  /** The messages, by the `at` of their own lines. */
  of: string[];
  /**
   * - `missed`: no prompt was sent, for a reason that is not the person's.
   * - `stopped`: the person stopped the turn before the prompt was sent.
   * - `returned`: refused before it was sent, and the words went back to the entry.
   * - `unanswered`: nothing came after it, and nobody knows whether the agent had it.
   * - `sent`: they went out with a later turn.
   *
   * A reader leaves an unknown one alone.
   */
  state: string;
  /** Why it was `missed`: the kind of the failure, never its words. Absent: not known, or an older record. */
  why?: string;
}

/** What the agent said about a prompt once it took it in. An address and a label, never a permission. */
export interface PromptRef {
  /** The session cursor before the message, which a rewind takes. The agent decides if it still holds. */
  cursor: string;
  /** The model the message was sent to, as the agent's model option names it. */
  model?: string;
}

/** `text` stays the whole story in English, as for `TurnFailure`. */
export interface EntryNotice {
  title: string;
  detail?: string;
  /** The agent's word: `info`, `warning`, `error` or its own. */
  severity?: string;
  /** Set when this is lotsman's own line: the agent moved the session to this model by itself. */
  model?: string;
  /** The same for the effort. Only ever with `before`. */
  effort?: string;
  /** What it was, when the session came back like that from a new start of its agent. */
  before?: string;
  /** The session went to this account of its agent (ADR 0056); `default` is the agent's own login. */
  account?: string;
}

/**
 * Why a turn brought no answer, on the `system` line that says so. `text` stays the whole story in
 * English; these fields let a surface say it in the person's language and offer the message again.
 */
export interface TurnFailure {
  /** Lotsman's name for it (`usage-limit`, `model`, `empty`, …). A reader treats an unknown one as an error. */
  kind: string;
  /** The agent's own sentence. */
  reason?: string;
  /** When a limit ends (ISO), if the provider named it. */
  until?: string;
  /** For `memory`: the most memory the session used, in bytes. */
  bytes?: number;
}

/** A background task that ended, or a turn the agent started without a prompt. */
export type TaskNote =
  | {
      readonly event: 'ended';
      readonly kind: 'script' | 'watcher' | 'background' | 'subagent';
      readonly state: 'completed' | 'failed' | 'stopped';
      /** The agent's own name for the work. */
      readonly title: string;
      /** ISO 8601. */
      readonly from: string;
      readonly to: string;
    }
  /** "Send now" sent a running script to the background (`moved`), or it failed or was cut off instead (`lost`). */
  | { readonly event: 'moved' | 'lost'; readonly title: string }
  | {
      readonly event: 'woke';
      /** Why, in the agent's own words, when it said so. */
      readonly reason?: string;
      /** The watcher that reported; `''` when several run and the agent did not say which. */
      readonly watcher?: string;
    };

/** A preview of an image a prompt carried: base64, at most a few hundred pixels on its long side. */
export interface EntryImage {
  mimeType: string;
  data: string;
  width: number;
  height: number;
}

/**
 * Which copy of the agent holds a session's history: the person's own install (`host`) or the copy
 * shipped inside the build (`bundled`). The two keep separate databases, so `resume` has to go back
 * to the one that has the session. A label, never a permission.
 */
export type AgentSource = 'host' | 'bundled';

/** The agent that holds a session: which one, which copy of it and which of its accounts. */
export interface AgentRef {
  readonly id: string;
  /** Absent means `host`. */
  readonly source?: AgentSource;
  /** Absent means the agent's own login. */
  readonly account?: string;
}

export function agentRefOf(record: Pick<SessionRecord, 'agent' | 'agentSource' | 'agentAccount'>): AgentRef {
  return {
    id: record.agent,
    ...(record.agentSource ? { source: record.agentSource } : {}),
    ...(record.agentAccount !== undefined ? { account: record.agentAccount } : {}),
  };
}

/**
 * The model and effort a person asked for in one session, as the agent's own value ids (ADR 0049).
 * **These two and nothing else**: never an agent's mode, which decides what the agent may do unasked, and
 * never a value the agent chose by itself.
 */
export interface WantedSettings {
  model?: string;
  effort?: string;
}

/**
 * Its folder was gone: the person had it `made` again, empty, or `moved` the session on `from` it. Or the person
 * `changed` it while the old one stays (ADR 0068). Or it is the
 * chat's `own`: a git worktree Lotsman made for it (ADR 0060), on `branch`, from the repository at `checkout`.
 */
export type FolderNews =
  | { readonly how: 'made' }
  | { readonly how: 'moved'; readonly from: string }
  | { readonly how: 'changed'; readonly from: string }
  | {
      readonly how: 'own';
      readonly branch: string;
      readonly checkout: string;
      /** What the person's setup command did there, in the words the agent gets. */
      readonly setup?: string;
    }
  /** That worktree was put away and is back, as it was saved. */
  | {
      readonly how: 'back';
      /** `null`: on none, as before. */
      readonly branch: string | null;
      /** The branch it was on, when that one had moved on or was in use elsewhere. */
      readonly before?: string;
      readonly checkout: string;
      /** Files git could not bring back; of many, the first ones. */
      readonly missing?: readonly string[];
      readonly setup?: string;
    }
  /** Somebody removed that worktree, and the person had it made `again` on its branch. Nothing of it was saved. */
  | {
      readonly how: 'again';
      readonly branch: string | null;
      readonly checkout: string;
      readonly missing?: readonly string[];
      readonly setup?: string;
    };

export interface SessionRecord {
  /** The agent's own session id. Opaque; lotsman stores it and hands it back, never parses it. */
  id: SessionId;
  /** Which adapter started the agent, e.g. `opencode`. */
  agent: string;
  /**
   * Which copy of `agent` started the session. **Absent means `host`**: records written before this
   * field existed were all started on the person's own install.
   */
  agentSource?: AgentSource;
  /**
   * Which of the agent's further accounts holds the session (ADR 0056), by the id the person's settings give
   * it. **Absent means the agent's own login.** Never a folder or a credential: a label, like `agentSource`.
   */
  agentAccount?: string;
  /** The working directory the session runs in. Part of its *scope*, so part of the record. */
  cwd: string;
  principal: Principal;
  /**
   * What this session is bound to in the wider suite — a curlew conversation, later. `null`
   * means standalone, and standalone is a first-class case, not a missing feature.
   */
  boundTo: string | null;
  createdAt: string;
  updatedAt: string;
  /** The first line of the first prompt, cut at 72 characters (`titleFromPrompt`). */
  title: string | null;
  /**
   * The last title the agent gave the session (`session_info_update`). Absent until one arrives, so a
   * record older lotsman wrote reads back byte-identical.
   */
  agentTitle?: string;
  /**
   * The name the person chose. **Wins over every other title** and nothing but a rename changes
   * it — an agent's later `session_info_update` lands in `agentTitle` and stays out of sight
   * ([ADR 0019](../../../docs/adr/0019-session-rename-is-local.md)). Absent: never renamed, or
   * renamed back to the agent's.
   */
  userTitle?: string;
  /**
   * The name Lotsman's naming agent gave a session its own agent did not name (ADR 0039). Below a real
   * `agentTitle` and the person's name in `labelOf`. Display only.
   */
  namedTitle?: string;
  /** The avatar's symbol the naming agent picked (ADR 0039), an icon name; the colour stays the id's. */
  avatarIcon?: string;
  /**
   * What the person picked for this session, put to every agent process that takes it over (ADR 0049).
   * Absent: the agent decides. A preference, not a permission (guardrail 1): `cleanWanted` is the only
   * way in, from disk as from a caller.
   */
  wanted?: WantedSettings;
  /**
   * The model and effort the agent last reported for this session (ADR 0049), to show while no agent runs.
   * An observation: never sent to an agent, never taken for a pick or a permission. Absent: none known.
   */
  reported?: WantedSettings;
  /**
   * The **names** of the MCP servers this session has switched on (ADR 0052), so that whoever starts its
   * agent again gives it the same ones. Never a command, an address, a variable or a token: those come from
   * the settings and the keyring of the moment, and a name without a server there does nothing.
   * `@claude` stands for the servers Claude Code starts from its own files. It says what is
   * reachable, not what is allowed (guardrail 1): every call is still asked. Absent: nobody chose, which
   * means every server, as for all sessions before that ADR.
   */
  mcp?: readonly string[];
  /**
   * What became of `cwd` that the agent has not been told yet (ADR 0045). Gone with the message that tells it.
   */
  folderNews?: FolderNews;
  /** How this session is put back in front of an agent. Recorded, then honoured on resume. */
  reattach: 'load' | 'resume' | null;
  turns: TranscriptEntry[];
  /** The last turn brought no answer (`TurnFailure`). Gone with the next message. For the session list. */
  lastTurnFailed?: true;
  /**
   * The session that started this one through the session tools (ADR 0023). **Display only**: the
   * sidebar draws the tree from it, and a restarted desk puts the child back under its parent from it
   * (#349). It grants nothing: no token survives, every call is checked again (guardrail 1). Absent:
   * started by the person.
   */
  parent?: SessionId;
  /**
   * The paired device `parent` runs on, when it is not this one (ADR 0034 amendment §11): a session
   * started here as the child of another device's session. **Display only**, like `parent`.
   */
  parentDevice?: string;
  /**
   * The agent's own subagent (ADR 0051): `parent` runs it, on `parent`'s process and connection, and only
   * the process that holds `parent` writes this record. It has no process of its own and cannot be prompted
   * or continued by itself. Never without `parent`.
   */
  agentChild?: true;
  /**
   * How many times the transcript was cut (ADR 0044). A reader that follows it by position (`s.read`)
   * learns from it that the lines it has are not the ones there now. Absent: never.
   */
  revision?: number;
  /**
   * Set on the device a session was taken over *from* (ADR 0040): it now runs on `device`, and this
   * record stays as a read-only copy of what was said until then. **Display only**, like `parent`: it
   * grants nothing, and a record with it is not sent to again.
   */
  movedTo?: MovedTo;
  /**
   * A session Lotsman may have started by itself (ADR 0053): every act in it needs a person, whatever the mode
   * of other chats is. It only ever takes away, so it is no permission (guardrail 1).
   */
  supervised?: true;
  /**
   * It was begun with nothing but the tools of the app it runs in (ADR 0062), so its stored history holds nothing
   * an agent brought from the person's own settings. A fact about its past, not a permission: without it an app
   * that asks for those limits does not continue the session.
   */
  hostOnly?: true;
  /**
   * When the person put this session away (ADR 0055), ISO 8601. **Display only**, like `parent`: it grants and
   * forbids nothing. What the session started is put away with it without a mark of its own (`archivedIds`).
   * A new message takes the mark off (`holdsPrompt`, in the store). Absent: in the list.
   */
  archivedAt?: string;
  /**
   * It went into the archive because nobody touched it for a while (ADR 0067), not by the person's hand, so
   * nobody has decided about its files yet. Never without `archivedAt`. Absent: the person put it there.
   */
  archivedBy?: 'age';
  /**
   * When the person made it a favourite (ADR 0067), ISO 8601. **Display only**: it stands in a group of its own and
   * is not archived by itself. Counts only for a session nobody started (`isFavourite`). Archiving takes it off.
   */
  favouriteAt?: string;
  /**
   * When the person last had it open, or brought it back from the archive (ADR 0067), ISO 8601, to the hour.
   * Says how long nobody touched it, and nothing else: `updatedAt` stays. Absent: not known.
   */
  touchedAt?: string;
}

/** A record without its transcript. */
export type SessionHead = Omit<SessionRecord, 'turns'>;

/**
 * A head as a list shows it. **`label` is `labelOf` of the whole record**, worked out by whoever read the head:
 * without the transcript `labelOf` cannot be asked, and the type does not let anyone try.
 */
export interface ListedSession extends SessionHead {
  readonly label: string;
}

/** Where a session went when another device took it over, and when. */
export interface MovedTo {
  /** The device's id. */
  device: string;
  /** The name the person gave that device, for "Continued on Phone". */
  name: string;
  at: string;
}

/** What `lotsman start` needs to open a session. The clock is injected, so the model stays pure. */
export interface NewSession {
  id: SessionId;
  agent: string;
  agentSource?: AgentSource;
  agentAccount?: string;
  cwd: string;
  principal?: Principal;
  boundTo?: string | null;
  title?: string | null;
  reattach?: 'load' | 'resume' | null;
  mcp?: readonly string[];
  at: string;
  supervised?: true;
  hostOnly?: true;
}

export function newSession(input: NewSession): SessionRecord {
  const record: SessionRecord = {
    id: input.id,
    agent: input.agent,
    cwd: input.cwd,
    principal: input.principal ?? LOCAL_PRINCIPAL,
    boundTo: input.boundTo ?? null,
    createdAt: input.at,
    updatedAt: input.at,
    title: input.title ?? null,
    reattach: input.reattach ?? null,
    turns: [],
  };
  // Left off the record when not given, so a record stays byte-identical to what older lotsman wrote.
  if (input.agentSource) record.agentSource = input.agentSource;
  if (input.agentAccount !== undefined) record.agentAccount = input.agentAccount;
  if (input.supervised) record.supervised = true;
  if (input.hostOnly) record.hostOnly = true;
  const mcp = cleanMcp(input.mcp);
  if (mcp !== null) record.mcp = mcp;
  assertScopeIsNotAuthority(record as unknown as Record<string, unknown>);
  return record;
}

/** Whether a line is somebody saying or doing something, as opposed to bookkeeping (`system`, `host`). */
function speaks(entry: { readonly kind: EntryKind }): boolean {
  return entry.kind !== 'system' && entry.kind !== 'host';
}

/**
 * Whether nobody has spoken since the last failed turn; `before` answers for what came before `turns`.
 * Reads entries and the rows projected from them alike: bookkeeping after a failure does not end it.
 */
export function endsInFailure(
  turns: readonly { readonly kind: EntryKind; readonly failure?: TurnFailure }[],
  before = false,
): boolean {
  for (let index = turns.length - 1; index >= 0; index--) {
    const entry = turns[index];
    if (entry?.failure !== undefined) return true;
    if (entry && speaks(entry)) return false;
  }
  return before;
}

/** The same for a last message without an answer, whether its turn failed or none was started for it. */
export function endsUnanswered(
  turns: readonly {
    readonly kind: EntryKind;
    readonly failure?: TurnFailure;
    readonly delivery?: Delivery;
  }[],
  before = false,
): boolean {
  for (let index = turns.length - 1; index >= 0; index--) {
    const entry = turns[index]!;
    if (entry.failure !== undefined || entry.delivery?.state === 'missed') return true;
    if (speaks(entry) || entry.delivery?.state === 'sent') return false;
  }
  return before;
}

/** The failure a conversation ends in (`endsInFailure`), or `null`. */
export function failureAtEnd(turns: readonly TranscriptEntry[]): TurnFailure | null {
  if (!endsInFailure(turns)) return null;
  for (let index = turns.length - 1; index >= 0; index--) {
    const failure = turns[index]?.failure;
    if (failure) return failure;
  }
  return null;
}

/**
 * Append transcript lines. Mutates nothing: the store persists, so an update that cannot be written
 * must not be visible in memory either. Returns a new record.
 */
export function appendTurns(record: SessionRecord, entries: TranscriptEntry[]): SessionRecord {
  if (entries.length === 0) return record;
  const at = entries[entries.length - 1]?.at ?? record.updatedAt;
  const next: SessionRecord = { ...record, turns: [...record.turns, ...entries], updatedAt: at };
  // The last one in the batch wins, as it would have one batch later. `userTitle` is not touched:
  // that the agent renamed its session is recorded, and the person's name still wins in `labelOf`.
  for (const entry of entries) {
    if (typeof entry.agentTitle === 'string' && entry.agentTitle.trim() !== '')
      next.agentTitle = entry.agentTitle;
  }
  if (endsUnanswered(entries, record.lastTurnFailed)) next.lastTurnFailed = true;
  else delete next.lastTurnFailed;
  return next;
}

/**
 * Rename a session: `title` becomes the person's name for it, and an empty one (after trimming)
 * removes that name, so the agent's title — or the prompt's — is shown again.
 *
 * **`updatedAt` is left alone.** The list is ordered by it and grouped by day; a rename is not
 * something that happened in the conversation, and a row that jumped to "Today" because it was
 * renamed would be the list lying about when the person last talked to that agent.
 */
export function withUserTitle(record: SessionRecord, title: string): SessionRecord {
  const trimmed = title.trim();
  const { userTitle: _previous, ...rest } = record;
  return trimmed === '' ? rest : { ...rest, userTitle: trimmed };
}

/** A value id is the agent's own string; the cap only keeps a record from growing without bound. */
const MAX_WANTED_LENGTH = 200;

/**
 * `value` as `WantedSettings`: the known fields with a usable value id, or `null` when none is left. Anything
 * else is dropped, so a `mode` written into a record by hand or sent by another device never gets out of it.
 */
export function cleanWanted(value: unknown): WantedSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const out: WantedSettings = {};
  for (const key of ['model', 'effort'] as const) {
    const wish = (value as Record<string, unknown>)[key];
    if (typeof wish === 'string' && wish.trim() !== '' && wish.length <= MAX_WANTED_LENGTH) out[key] = wish;
  }
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * Keep what the person wants for this session; nothing wanted removes the field. `updatedAt` stays, as for a
 * rename: a setting is not something that was said.
 */
export function withWanted(record: SessionRecord, wanted: WantedSettings): SessionRecord {
  const { wanted: _previous, ...rest } = record;
  const clean = cleanWanted(wanted);
  return clean === null ? rest : { ...rest, wanted: clean };
}

/** Keep what the agent last reported for this session. `updatedAt` stays, as for `withWanted`. */
export function withReported(record: SessionRecord, reported: WantedSettings): SessionRecord {
  const { reported: _previous, ...rest } = record;
  const clean = cleanWanted(reported);
  return clean === null ? rest : { ...rest, reported: clean };
}

/** The session goes on with `account` of its agent, `null` for the agent's own login. `updatedAt` stays. */
export function withAccount(record: SessionRecord, account: string | null): SessionRecord {
  const { agentAccount: _previous, ...rest } = record;
  return account === null ? rest : { ...rest, agentAccount: account };
}

/** `value` as `FolderNews`, `null` for anything else. */
export function cleanFolderNews(value: unknown): FolderNews | null {
  const { how, from, branch, before, checkout, missing, setup } = (value ?? {}) as Record<string, unknown>;
  if (how === 'made') return { how };
  if (how === 'back' || how === 'again')
    return (branch === null || typeof branch === 'string') &&
      typeof checkout === 'string' &&
      checkout.startsWith('/')
      ? {
          how,
          branch,
          checkout,
          ...(how === 'back' && typeof before === 'string' ? { before } : {}),
          ...(Array.isArray(missing) && missing.every((one) => typeof one === 'string') ? { missing } : {}),
          ...(typeof setup === 'string' ? { setup } : {}),
        }
      : null;
  if (how === 'own')
    return typeof branch === 'string' && typeof checkout === 'string' && checkout.startsWith('/')
      ? { how, branch, checkout, ...(typeof setup === 'string' ? { setup } : {}) }
      : null;
  return (how === 'moved' || how === 'changed') && typeof from === 'string' && from.startsWith('/')
    ? { how, from }
    : null;
}

/** The session runs in `cwd` from here on; `news` is what its agent still has to hear. `updatedAt` stays. */
export function withFolder(record: SessionRecord, cwd: string, news: FolderNews | null): SessionRecord {
  const { folderNews: _previous, ...rest } = record;
  return { ...rest, cwd, ...(news === null ? {} : { folderNews: news }) };
}

// `@` and a launcher id stand for that agent's own servers, as one entry (`ownMcpMark` in the core).
const MCP_NAME = /^@?[a-z0-9][a-z0-9._-]*$/i;
const MAX_MCP_NAME = 200;
const MAX_MCP = 200;

/**
 * `value` as a record's list of server names, or `null` when it is no list. **Only what looks like a name
 * gets in**, on read, on write and from another device, so nothing else (a command, a header) can.
 */
export function cleanMcp(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names = value.filter(
    (name): name is string => typeof name === 'string' && name.length <= MAX_MCP_NAME && MCP_NAME.test(name),
  );
  return [...new Set(names)].slice(0, MAX_MCP);
}

/** Keep which servers the session has on. An empty list is a choice: none. `updatedAt` stays. */
export function withMcp(record: SessionRecord, names: readonly string[]): SessionRecord {
  return { ...record, mcp: cleanMcp(names) ?? [] };
}

/** Record which session started `record` (ADR 0023). Display only, like `userTitle`; `updatedAt` stays. */
export function withParent(record: SessionRecord, parent: SessionId, device?: string): SessionRecord {
  if (parent === '' || (parent === record.id && device === undefined)) return record;
  const { parentDevice: _old, ...rest } = record;
  return device === undefined || device === ''
    ? { ...rest, parent }
    : { ...rest, parent, parentDevice: device };
}

/** `record` as a session of its own: the one that started it was deleted (ADR 0055). `updatedAt` stays. */
export function withoutParent(record: SessionRecord): SessionRecord {
  const { parent: _gone, parentDevice: _there, agentChild: _run, ...rest } = record;
  return rest;
}

/**
 * Mark `record` as taken over by another device (ADR 0040). `updatedAt` stays: nothing was said. A mark
 * with an empty device or name changes nothing, because "continued on …" with a blank says nothing.
 */
export function withMovedTo(record: SessionRecord, to: MovedTo): SessionRecord {
  if (to.device.trim() === '' || to.name.trim() === '' || to.at === '') return record;
  return { ...record, movedTo: { device: to.device, name: to.name.trim(), at: to.at } };
}

/** Whether another device took this session over: the record is a read-only copy. */
export function isMoved(record: Pick<SessionRecord, 'movedTo'>): boolean {
  return record.movedTo !== undefined;
}

/** The sessions `parent` started, in the order given. */
export function childrenOf(records: readonly SessionRecord[], parent: SessionId): SessionRecord[] {
  return records.filter((record) => record.parent === parent);
}

/**
 * Put `record` away (ADR 0055); it is no favourite any more. `updatedAt` stays, as for a rename: nothing was said.
 * `by`: nobody asked for it, it was left alone for too long.
 */
export function withArchived<T extends SessionHead>(record: T, at: string, by?: 'age'): T {
  if (at.trim() === '') return record;
  const next = { ...record, archivedAt: at };
  delete next.favouriteAt;
  if (by === undefined) delete next.archivedBy;
  else next.archivedBy = by;
  return next;
}

/** Back into the list, as no favourite, whoever wrote what into the archived record. `updatedAt` stays. */
export function withoutArchived<T extends SessionHead>(record: T): T {
  if (record.archivedAt === undefined) return record;
  const next = { ...record };
  delete next.archivedAt;
  delete next.archivedBy;
  delete next.favouriteAt;
  return next;
}

/** Mark `record` as a favourite, or take the mark off with `null` (ADR 0067). `updatedAt` stays. */
export function withFavourite<T extends SessionHead>(record: T, at: string | null): T {
  const next = { ...record };
  if (at === null || at.trim() === '') delete next.favouriteAt;
  else next.favouriteAt = at;
  return next;
}

/** Whether `record` stands among the favourites: marked, in the list, and started by nobody else. */
export function isFavourite(record: Pick<SessionRecord, 'favouriteAt' | 'archivedAt' | 'parent'>): boolean {
  return record.favouriteAt !== undefined && record.archivedAt === undefined && record.parent === undefined;
}

/** The person had `record` open at `at`, or brought it back (ADR 0067). `updatedAt` stays. */
export function withTouched<T extends SessionHead>(record: T, at: string): T {
  return at.trim() === '' ? record : { ...record, touchedAt: at };
}

/** Which lines of a transcript a reader wants (`windowStart`). */
export interface TailWindow {
  /** At most this many, the newest. */
  readonly max: number;
  /** Only those from this index on: how many lines the reader has. Absent: a snapshot. */
  readonly after?: number;
}

/** The end of a transcript, as `SessionStore.tail` reads it. */
export interface TranscriptTail {
  readonly head: SessionHead;
  /** How many lines the transcript has. */
  readonly total: number;
  /** The index of `entries[0]`. */
  readonly from: number;
  readonly entries: readonly TranscriptEntry[];
}

/** Where a window over `total` lines begins. A reader too far behind, or ahead, gets a snapshot again. */
export function windowStart(total: number, { max, after }: TailWindow): number {
  return after === undefined || after > total || total - after > max ? Math.max(0, total - max) : after;
}

/** What the archive reads of a session: a record, or a row built from one. */
export type ArchiveNode = Pick<SessionRecord, 'id' | 'parent' | 'parentDevice' | 'archivedAt' | 'archivedBy'>;

/** The session that started `record` on this device; `null` for none, or one on another device. */
export function localParentOf(record: ArchiveNode): SessionId | null {
  return record.parent !== undefined && record.parentDevice === undefined ? record.parent : null;
}

/**
 * The sessions that are put away: those with a mark, and everything they started on this device. A parent
 * that is not among `records` counts as not put away, and a loop of parents ends.
 */
export function archivedIds(records: readonly ArchiveNode[]): Set<SessionId> {
  const byId = new Map(records.map((record) => [record.id, record]));
  const known = new Map<SessionId, boolean>();
  for (const record of records) {
    const path: SessionId[] = [];
    let at: ArchiveNode | undefined = record;
    let away = false;
    while (at !== undefined && !path.includes(at.id)) {
      const answer = known.get(at.id);
      if (answer !== undefined || at.archivedAt !== undefined) {
        away = answer ?? true;
        path.push(at.id);
        break;
      }
      path.push(at.id);
      const up = localParentOf(at);
      at = up === null ? undefined : byId.get(up);
    }
    for (const id of path) known.set(id, away);
  }
  return new Set([...known].flatMap(([id, away]) => (away ? [id] : [])));
}

/** Why a session is in the archive: since when, and whether it went by itself. */
export interface ArchivedMark {
  readonly at: string;
  readonly by?: 'age';
}

/** The mark an archived session is away by: its own, or that of the nearest one it hangs under. */
export function archivedMark(records: readonly ArchiveNode[]): (id: SessionId) => ArchivedMark | null {
  const byId = new Map(records.map((record) => [record.id, record]));
  return (id) => {
    const seen = new Set<SessionId>();
    for (let at = byId.get(id); at !== undefined && !seen.has(at.id);) {
      seen.add(at.id);
      if (at.archivedAt !== undefined)
        return { at: at.archivedAt, ...(at.archivedBy === undefined ? {} : { by: at.archivedBy }) };
      const up = localParentOf(at);
      at = up === null ? undefined : byId.get(up);
    }
    return null;
  };
}

/** `id` and everything it started on this device, `id` first; a loop of parents ends. */
export function treeOf(records: readonly ArchiveNode[], id: SessionId): SessionId[] {
  const byParent = new Map<SessionId, SessionId[]>();
  for (const record of records) {
    const up = localParentOf(record);
    if (up !== null) byParent.set(up, [...(byParent.get(up) ?? []), record.id]);
  }
  const out = new Set<SessionId>([id]);
  for (const one of out) for (const child of byParent.get(one) ?? []) out.add(child);
  return [...out];
}

/** Whether these lines hold a message somebody sent, which brings an archived session back. */
export function holdsPrompt(entries: readonly TranscriptEntry[]): boolean {
  return entries.some((entry) => entry.kind === 'user' && entry.prompt === true);
}

/** `record` as the session of a subagent that the agent of `parent` runs by itself (ADR 0051). */
export function asAgentChild(record: SessionRecord, parent: SessionId): SessionRecord {
  return { ...record, parent, agentChild: true };
}

/** Whether the agent itself runs this session, as a subagent of `parent`. */
export function isAgentChild(record: Pick<SessionRecord, 'agentChild' | 'parent'>): boolean {
  return record.agentChild === true && record.parent !== undefined;
}

/** What `labelOf` would say if the person had never renamed the session — what a cleared name falls back to. */
export function defaultLabelOf(record: SessionRecord): string {
  const { userTitle: _ignored, ...rest } = record;
  return labelOf(rest);
}

/**
 * Stamp `updatedAt` without adding anything.
 *
 * Exists for the case a record is edited without a new transcript line — a rename, a re-bind.
 * A turn write goes through `appendTurns`, which sets the timestamp from the entry itself, so
 * that the recorded time is when the thing happened rather than when it was saved.
 */
export function touch(record: SessionRecord, at: string): SessionRecord {
  return { ...record, updatedAt: at };
}

/** Bound sessions first for the same principal, then newest — the order a list wants. */
export function byRecency(a: Pick<SessionRecord, 'updatedAt'>, b: Pick<SessionRecord, 'updatedAt'>): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

export function forPrincipal<T extends Pick<SessionRecord, 'principal'>>(
  records: readonly T[],
  principal: Principal,
): T[] {
  return records.filter((record) => record.principal === principal);
}

/**
 * The label a human sees: the person's own name for the session (`userTitle`), else the agent's
 * (`agentTitle`), else the prompt's (`title`), else the agent's opening answer, else the id.
 *
 * "Opening answer" means the **whole run of leading agent turns**, not the first one. An agent's
 * reply arrives as `session/update` chunks and a stream boundary lands wherever the model happened
 * to emit — measured: a one-word answer split into `RESUME-` and `OK`, two turns, and a `lotsman
 * sessions` row labelled `RESUME-`. Joining until the first user turn is what makes the label a
 * sentence rather than a fragment of one.
 */
export function labelOf(record: SessionRecord): string {
  if (record.userTitle) return record.userTitle;
  if (record.agentTitle && !isPromptTitle(record)) return record.agentTitle;
  if (record.namedTitle) return record.namedTitle;
  // A prompt-cut agent title still beats the answer's opening when the record kept no title of its own.
  if (record.agentTitle && !record.title) return record.agentTitle;
  if (record.title) return record.title;
  const parts: string[] = [];
  for (const turn of record.turns) {
    if (turn.kind === 'agent') {
      parts.push(turn.text);
      continue;
    }
    // A `thought`, `tool` or `host` line before the answer is not part of it and is skipped; one *between*
    // the answer's chunks ends the run. Concatening across it would splice "reading the file" into
    // a sentence that never contained it.
    if (parts.length > 0) break;
  }
  // Trim once, at the end. Trimming each chunk before joining glues words together at the seam —
  // `'first '` + `'answer'` becomes `'firstanswer'` — which is the same mid-word artefact this
  // function exists to remove. Caught by the test that asserts the joined form.
  const joined = parts.join('').trim();
  if (!joined) return record.id;
  return joined.length > LABEL_MAX ? `${joined.slice(0, LABEL_MAX)}…` : joined;
}

/** How much of a label's text is shown before the ellipsis. */
const LABEL_MAX = 72;

/** A whole record as a list shows it. */
export function listedOf(record: SessionRecord): ListedSession {
  const { turns: _turns, ...head } = record;
  return { ...head, label: labelOf(record) };
}

/**
 * `labelOf` for a head: the same answer, with as little of the transcript as it takes. `start` gives its
 * lines from the first one on and is asked only when a line can matter: whether an agent's title is just the
 * start of the first prompt, or, with no title at all, the opening of the first answer. `settled: false` says
 * the lines ran out before that was clear, so a line added later may change the label.
 *
 * A subagent's label never comes from its transcript, in `SessionStore.all` as here.
 */
export function labelFromStart(
  head: SessionHead,
  start: () => Iterable<TranscriptEntry>,
): { readonly label: string; readonly settled: boolean } {
  const bare: SessionRecord = { ...head, turns: [] };
  const other = Boolean(head.namedTitle || head.title);
  // An agent's title is weighed against the first prompt only when there is another one to show instead.
  const titled = Boolean(head.userTitle) || (head.agentTitle ? !other : other);
  if (titled || isAgentChild(head) || isPromptTitle(bare)) return { label: labelOf(bare), settled: true };
  const turns: TranscriptEntry[] = [];
  let settled = false;
  let opening = '';
  for (const turn of start()) {
    turns.push(turn);
    if (head.agentTitle) settled = turn.kind === 'user';
    else if (turn.kind === 'agent') settled = (opening += turn.text).trim().length > LABEL_MAX;
    else settled = opening !== '';
    if (settled) break;
  }
  return { label: labelOf({ ...head, turns }), settled };
}

/**
 * `record` for a list that is kept: of its transcript only the lines its label is read from (`labelOf`), for most
 * records none. A list lives as long as its window, and transcripts are most of what a store holds.
 */
export function forList(record: SessionRecord): SessionRecord {
  if (record.turns.length === 0) return record;
  const { turns, ...head } = record;
  const read: TranscriptEntry[] = [];
  labelFromStart(head, function* () {
    for (const turn of turns) {
      read.push(turn);
      yield turn;
    }
  });
  return { ...head, turns: read.filter(({ kind }) => kind === 'user' || kind === 'agent') };
}

/** Whitespace folded, an ellipsis at the end dropped: how two cuts of one prompt are compared. */
function promptKey(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/…$/, '').trim().toLowerCase();
}

/**
 * Whether the agent's title is only the start of the first prompt (ADR 0039): pi-acp sends the
 * prompt's first 80 characters as its "title". Compared with the record's own cut of the prompt and
 * with the first prompt itself; `false` without an agent title.
 */
export function isPromptTitle(record: SessionRecord): boolean {
  if (!record.agentTitle) return false;
  const title = promptKey(record.agentTitle);
  if (title === '') return false;
  const first = promptKey(record.turns.find((turn) => turn.kind === 'user')?.text ?? '');
  if (first !== '' && first.startsWith(title)) return true;
  const own = promptKey(record.title ?? '');
  if (own === '') return false;
  // The record's own cut (72 characters and an ellipsis) is shorter than pi's 80: only a cut prompt may
  // be the start of the title. An uncut short title ("fix") says nothing about "Fix login redirect".
  return own.startsWith(title) || (record.title!.trimEnd().endsWith('…') && title.startsWith(own));
}

/** Whether the naming agent should name this session: no name of the person's, no real agent title, none given yet. */
export function needsNaming(record: SessionRecord): boolean {
  if (record.userTitle || record.namedTitle) return false;
  return !record.agentTitle || isPromptTitle(record);
}

/**
 * The naming agent's answer, kept (ADR 0039). `updatedAt` stays, as for a rename: naming is not
 * something that happened in the conversation. An empty title keeps the record as it was.
 */
export function withNaming(record: SessionRecord, naming: { title: string; icon?: string }): SessionRecord {
  const title = naming.title.trim();
  if (title === '') return record;
  return { ...record, namedTitle: title, ...(naming.icon ? { avatarIcon: naming.icon } : {}) };
}
