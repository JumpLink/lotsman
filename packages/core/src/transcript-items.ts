/**
 * A transcript, projected onto the things a surface can draw.
 *
 * `toTranscript` decides what a line *is*; this decides what one line *looks like*. The two are kept
 * apart for the same reason `config.ts` exists: a projection is pure, so it is testable on Node and
 * GJS alike, and a widget is not. Nothing here imports `gi://`, reads a clock, or knows a widget
 * exists — the surface asks for items and builds whatever it likes from them.
 *
 * Four decisions are in here, and they are the ones a reader is most likely to "fix" wrongly:
 *
 * **1. Consecutive chunks of one message are one bubble.** An ACP message arrives as
 * `session/update` chunks, and a stream boundary lands wherever the model happened to emit —
 * measured, a one-word answer arrived as `RESUME-` and `OK`. Rendering the chunks as they came
 * would put two bubbles where the person sent one, and would make an answer's own bubbles
 * indistinguishable from two answers. So a run of adjacent entries of one kind is joined.
 *
 * **2. Joined with nothing between, and trimmed only at the end.** `labelOf` in `@lotsman/session`
 * arrived at this first and says why: trimming each chunk before joining glues words together at the
 * seam (`'first '` + `'answer'` becomes `'firstanswer'`), which is the mid-word artefact both
 * functions exist to remove. A test here asserts the two agree on the same input, so a change to one
 * that the other does not follow fails a test rather than showing up in one surface and not the
 * other.
 *
 * **3. A run ends at anything that is not the same kind.** A `thought` or a `tool` line *between*
 * two chunks ends the answer: concatenating across it would splice "reading the file" into a
 * sentence that never contained it. `labelOf` breaks on the same boundary, for the same reason. A
 * usage line ends a run too, though it is not drawn: the agent sends it when a message is finished.
 *
 * **4. Order is the record's, not the clock's.** Nothing is sorted. The transcript is a record of
 * what happened in the order it was appended; a surface that re-sorted it by timestamp would be
 * re-deriving history the agent's own `session/load` is the authority on — and it would be
 * re-deriving it from timestamps that a hand-edited store can carry as garbage.
 *
 * **A tool entry is one item per line, deliberately.** `toTranscript` records a `tool_call` and each
 * of its `tool_call_update`s as its own line, so one read can be three rows. Collapsing them by
 * `toolCallId` would have to decide which text is the newer state, and a `tool_call_update` is
 * allowed to carry a status and no title — so "the newer one wins" silently drops the title and the
 * row becomes ` — completed`. The record has the lines; this projection does not second-guess the
 * agent's protocol with them. One row per recorded line, and the summary is that line.
 *
 * **The fold lives beside the rows, not instead of them.** Since lines carry a structured `tool`
 * record, each `ToolItem` also has `call`: the call's state folded field by field across every line
 * of the same id up to this one. Field by field is what the text-level collapse above could not do —
 * an update without a title keeps the earlier title, because an absent field is "unchanged" in the
 * record and not an empty string. A surface that wants one row per call can now draw only the last
 * row of each id; this projection still does not make that choice for it.
 *
 * **A tool line has no body, and that is the honest outcome rather than a missing feature.** A
 * `tool_call` carries `rawOutput` in whatever shape the agent's tool used, and `toTranscript`
 * deliberately does not keep it (its own file header is about this). The input it does keep is for a
 * host to recognise its own call through `call`, not a body to print: a code-mode script or a JSON
 * blob behind a disclosure is not something a person reads. The first version put the recorded line,
 * the agent's `toolCallId` and the raw ISO timestamp in the body — which is the summary again, an
 * internal id, and a timestamp no surface renders. Repeating the summary behind a disclosure and
 * calling it a body is a control that points at nothing, so a tool line is its summary and a surface
 * draws it as a plain row.
 *
 * **A host line is never merged.** See `HostItem`.
 */

import {
  foldDelivery,
  marksOnly,
  sentNowNote,
  undeliveredIn,
  type DeliveryMarks,
  type Undelivered,
} from './delivery.ts';
import { answeredIn, type FragmentAnswers } from './fragment/answer.ts';
import { readFragment, type Fragment } from './fragment/fragment.ts';
import { parseOrigin, type MessageOrigin } from './origin-line.ts';
import { _n, fmt } from './i18n.ts';
import { IMAGES_REFUSED_PREFIX } from './prompt-images.ts';
import { steerNote } from './steering.ts';
import { isReplayedEnd, taskNoteLine } from './task-note.ts';
import { AGENT_TITLE_PREFIX } from './transcript.ts';
import { startsTurn } from './turn-failure.ts';
import { AGENT_EXITED_PREFIX, permissionDecisionNote } from './turn.ts';
import { USAGE_PREFIX } from './usage.ts';
import type {
  Delivery,
  EntryImage,
  EntryKind,
  EntryNotice,
  McpCall,
  TranscriptEntry,
  TurnFailure,
} from '@lotsman/session';

/**
 * Kinds whose adjacent entries are one message rather than several — see decision 1.
 *
 * `tool` is left out, and the reason is in the file header: a `tool_call` and its updates are
 * separate *protocol* lines, and how to fold them is a question about the agent's stream that this
 * module does not get to answer for it. `host` is left out because a host line is not a stream
 * fragment at all — each one is a whole thing the host did.
 */
const MERGED_KINDS: ReadonlySet<EntryKind> = new Set<EntryKind>(['user', 'agent', 'thought', 'system']);

/**
 * How long a closed disclosure's one line may be.
 *
 * The transcript's measure is about 76 characters at 1em (`css.ts`), and a disclosure line is 0.9em,
 * so 84 fits about the same physical width. A tool title can be an entire shell command, and a
 * disclosure that wraps is no longer a disclosure — it is a paragraph between two answers, which is
 * the thing the "one collapsible line" is for. The cut is only ever in the summary; the full text is
 * in the body, so nothing is lost by it.
 */
const SUMMARY_MAX = 84;

/** One message, in the speaker's own style. The side is the surface's choice; this only says who. */
export interface UserItem {
  readonly kind: 'user';
  /** May be empty when the message was only pictures. */
  readonly text: string;
  readonly at: string;
  /** Previews of the images the message carried, in order. Absent when it had none. */
  readonly images?: readonly EntryImage[];
  /** Another session wrote it (ADR 0035 §2): `text` is then the message without Lotsman's line. */
  readonly from?: MessageOrigin;
  /** It was added to the running turn instead of starting one (ADR 0037). */
  readonly steered?: true;
}

/** The agent's answer. Merged across chunks, so one of these is one answer however it streamed. */
export interface AgentItem {
  readonly kind: 'agent';
  /** Of a fragment too: whoever cannot draw one has all of it here. */
  readonly text: string;
  readonly at: string;
  /** Data the agent showed (ADR 0065), checked. Always an item of its own. */
  readonly fragment?: {
    readonly id: string;
    readonly data: Fragment;
    /** The page of a `page` block (ADR 0066), by the name it is kept under. Absent: it could not be kept. */
    readonly page?: string;
  };
}

/**
 * A line that is closed until somebody opens it.
 *
 * Both a thought and a tool call are this, which is why the surface builds **one** disclosure
 * widget for them instead of two: the shape is the same and the difference is the icon and the
 * summary. `summary` is the closed line and is always one line; `detail` is what there is behind it,
 * and `null` when there is nothing — then it is not a disclosure at all and the surface draws a
 * plain row.
 */
export interface DisclosureItem {
  /** The one line, truncated to `SUMMARY_MAX`. */
  readonly summary: string;
  /**
   * What the record holds to show behind the line, or `null` when it holds nothing.
   *
   * `null` rather than an empty string, because the two are different claims: an empty string is a
   * body somebody has to look at and find blank, and `null` is a surface free to draw a line
   * instead of a disclosure.
   */
  readonly detail: string | null;
  /**
   * Whether this starts open.
   *
   * Here rather than in the widget because it is a decision about the *content* — a model thinking
   * out loud in paragraphs does not belong in the surface (the plan's §3) — and a rule that lives
   * in the widget is a rule each surface re-decides.
   */
  readonly expanded: boolean;
  /** ISO 8601, from the entry the run started with. */
  readonly at: string;
}

/** A thought, closed by default. Its body is the reasoning itself, so there always is one. */
export interface ThoughtItem extends DisclosureItem {
  readonly kind: 'thought';
}

/**
 * A tool call's state as of one line: every earlier line of the same call folded in, newer fields
 * winning. What a host presenter is handed (`LotsmanChatOptions.toolPresenter`), so it can recognise
 * its own MCP call without replaying the stream itself.
 */
export interface ToolCallView {
  /** `null` for a line that carried no id — then the view is that line alone. */
  readonly toolCallId: string | null;
  readonly kind?: string;
  readonly title?: string;
  readonly status?: string;
  readonly rawInput?: unknown;
  readonly rawInputOmitted?: true;
  /** From the latest line that named any; empty when none did. */
  readonly mcp: readonly McpCall[];
}

/**
 * A tool call, closed by default — and with no body, because lotsman records the line and the call's
 * input, never its output. See the file header; the `detail` a future one would carry is a tool's
 * output, and `TranscriptEntry` is where it would have to arrive.
 */
export interface ToolItem extends DisclosureItem {
  readonly kind: 'tool';
  /** The folded call, or `null` for a line written before lines carried a structured record. */
  readonly call: ToolCallView | null;
}

/** Bookkeeping the conversation did with itself: a mode change, a plan, an unknown update. */
export interface SystemItem {
  readonly kind: 'system';
  readonly text: string;
  readonly at: string;
  /** `'error'` for a line that says something went wrong (the agent exited mid-turn); else `null`. */
  readonly tone: 'error' | null;
  /** Set for a turn that failed: a row of its own, said in the person's language (`failureText`). */
  readonly failure?: TurnFailure;
  /** Set for a notice of the agent's or a model change it made: a compact row of its own. */
  readonly notice?: EntryNotice;
}

/**
 * A line the embedding application recorded (`LotsmanChat.appendHostItem`). Never merged: two host
 * lines are two things the host did, and joining them would make one claim out of two.
 */
export interface HostItem {
  readonly kind: 'host';
  /** The host's own type name; empty when the stored record was unreadable and dropped. */
  readonly type: string;
  readonly text: string;
  readonly data: unknown;
  /** The icon the host asked for, or `null` for none. */
  readonly icon: string | null;
  readonly at: string;
}

/** A control that passed the projection. Nothing else reaches a surface. */
export type TranscriptItem = UserItem | AgentItem | ThoughtItem | ToolItem | SystemItem | HostItem;

/** One run of adjacent entries of a single kind, before it is turned into an item. */
/** System lines in one row at most: a row is laid out as one text, and a very long one holds up the window. */
const SYSTEM_RUN_MAX = 12;

interface Run {
  readonly kind: EntryKind;
  /**
   * When the run **started** — the first entry's timestamp, not the last.
   *
   * A run is one message, so it begins when the message began. The alternative — the last chunk's
   * time — would put a bubble's clock at the moment it happened to finish streaming, which is a
   * number that moves while the person is reading and means nothing to them.
   */
  readonly at: string;
  /** Raw chunks, untrimmed, in arrival order. See decision 2. */
  readonly chunks: string[];
  /** The entry the run started with — the only one, for a kind that is never merged. */
  readonly entry: TranscriptEntry;
  /** The folded call as of `entry`, for a `tool` run. */
  readonly call: ToolCallView | null;
}

/**
 * Project a transcript onto display items.
 *
 * Accepts the same `readonly TranscriptEntry[]` the store holds, so a surface can hand over
 * `record.turns` unchanged. An entry whose text is blank is dropped: `toTranscript` already skips
 * empty chunks, so one here means a hand-edited store, and a bubble with nothing in it is a hole in
 * the conversation rather than a message.
 */
export function toTranscriptItems(entries: readonly TranscriptEntry[]): TranscriptItem[] {
  const projection = new TranscriptProjection();
  projection.push(entries);
  return [...projection.items];
}

/**
 * `toTranscriptItems`, kept up to date one batch at a time.
 *
 * **Why it exists — measured.** A surface used to re-project the *whole* transcript for every streamed
 * chunk, to learn whether the chunk extended the last bubble or added a row. On a long conversation
 * (10,664 entries, 2,869 tool lines) that is 29 ms per chunk on Node on the phone, much of it the
 * deep-frozen copy of every tool call's state, every time. This keeps the fold's state between batches,
 * so a chunk costs what it adds, and it says which rows moved: a `tool_call_update` changes the row of
 * its call, which is often *not* the last one.
 *
 * The result is the same as `toTranscriptItems` over all entries pushed so far; a test holds the two
 * to that on every prefix.
 */
export class TranscriptProjection {
  readonly #runs: Run[] = [];
  readonly #calls = new Map<string, ToolCallView>();
  readonly #rowOf = new Map<string, number>();
  /** The rows of calls that still run. */
  readonly #open = new Set<number>();
  readonly #items: TranscriptItem[] = [];
  /** What was said about messages, and after how many rows: a cut takes the later ones back. */
  #deliveries: { readonly after: number; readonly delivery: Delivery }[] = [];
  /** A usage line was the last thing seen, so the next entry starts a run of its own. See `push`. */
  #sealed = false;

  /** The items so far. Owned by the projection: copy it to keep a snapshot. */
  get items(): readonly TranscriptItem[] {
    return this.#items;
  }

  /** The person's newest message that started a turn, as it was recorded, or `null`. */
  get lastPrompt(): TranscriptEntry | null {
    for (let index = this.#runs.length - 1; index >= 0; index--)
      if (startsTurn(this.#runs[index]!.entry)) return this.#runs[index]!.entry;
    return null;
  }

  /** The person's messages that can go out again (`undeliveredIn`); `index` is the item's. */
  undelivered(atRest: boolean): Undelivered[] {
    return undeliveredIn(this.#lines, this.#marks, atRest);
  }

  /** The fragments the person has answered, by id, with what they chose. Not part of the items, like the above. */
  get answered(): FragmentAnswers {
    return answeredIn(this.#lines, this.#marks);
  }

  get #lines(): TranscriptEntry[] {
    return this.#runs.map((run) => run.entry);
  }

  get #marks(): DeliveryMarks {
    const marks = new Map() as DeliveryMarks;
    for (const { delivery } of this.#deliveries) foldDelivery(marks, delivery);
    return marks;
  }

  /**
   * Drop the items from `index` on, as a rewind does with the lines behind them. `index` is a message of
   * the person's, which always starts an item, so no item is left that the record holds only half of.
   */
  cut(index: number): void {
    this.#runs.length = Math.min(this.#runs.length, index);
    this.#items.length = this.#runs.length;
    for (const [key, row] of this.#rowOf) if (row >= index) this.#rowOf.delete(key);
    for (const row of this.#open) if (row >= index) this.#open.delete(row);
    this.#deliveries = this.#deliveries.filter(({ after }) => after <= index);
    this.#sealed = false;
  }

  /**
   * Fold `entries` in. Returns the indices of the items that changed or were added, ascending; an index
   * at or past the previous length is a new row.
   */
  push(entries: readonly TranscriptEntry[]): number[] {
    const runs = this.#runs;
    const dirty = new Set<number>();
    for (const entry of entries) {
      if (entry.delivery) this.#deliveries.push({ after: runs.length, delivery: entry.delivery });
      if (marksOnly(entry)) continue;
      if (startsTurn(entry) || entry.failure !== undefined) this.#cutOffCalls(dirty);
      // Folded before the blank test, so a line with nothing to read still contributes its state to
      // the next one that has.
      const call = entry.kind === 'tool' ? foldCall(this.#calls, entry) : null;
      // The raw chunk, not a trimmed one. An ACP chunk is a stream fragment and can split mid-word
      // (measured: `RESUME-` then `OK`), so the spaces in it are part of the message — trimming here
      // is exactly the bug decision 2 is about. The blank test below is on the trimmed value only to
      // decide whether there is anything to show at all.
      const chunk =
        (entry.kind === 'system' && entry.task ? taskNoteLine(entry.task) : null) ??
        (entry.delivery?.state === 'sent' ? sentNowNote(entry.delivery.of.length) : null) ??
        (entry.kind === 'system' && entry.text ? permissionDecisionNote(entry.text) : null) ??
        entry.text ??
        '';
      const pictures = entry.kind === 'user' && (entry.images?.length ?? 0) > 0;
      if (chunk.trim() === '' && !pictures) continue;
      if (shownElsewhere(entry, chunk)) {
        if (isUsageLine(chunk)) this.#sealed = true;
        continue;
      }
      // **A usage line ends a message, though it is not drawn.** The agent reports usage when it has
      // finished one, and the next answer can follow with no user line between: an agent that takes a
      // second turn of its own answers twice to one prompt. Measured on the phone, 26 of 26 agent lines
      // on both sides of a usage line were two messages, never one split mid-sentence, and joined they
      // read `…30 seconds.Hello, I can hear you…` in one bubble. System notes are left joining across it:
      // they are a block of bookkeeping, not a message. A title line does not seal: it can arrive while
      // an answer streams.
      const sealed = this.#sealed && entry.kind !== 'system';
      this.#sealed = false;
      const last = runs[runs.length - 1];
      // A prompt is one whole message: two of them in a row (a queued one cut off by a restart, then the
      // restart's own turn) are two bubbles, never `AußerdemLotsman restarted…`.
      if (
        last &&
        !sealed &&
        last.kind === entry.kind &&
        MERGED_KINDS.has(entry.kind) &&
        !(entry.kind === 'system' && last.chunks.length >= SYSTEM_RUN_MAX) &&
        entry.prompt !== true &&
        !standsAlone(entry) &&
        !standsAlone(last.entry)
      ) {
        last.chunks.push(chunk);
        dirty.add(runs.length - 1);
        continue;
      }
      if (this.#absorb(entry, dirty)) continue;
      if (entry.fragment !== undefined && this.#takeRow(entry, chunk, dirty)) continue;
      // **One call is one row.** `tool_call` and each `tool_call_update` are recorded as lines of
      // their own; drawn one by one, the "pending" line of a finished call stays on screen beside its
      // "completed" one, and a call whose update never came looks like a finished one. The row keeps
      // the call's first position and shows its newest state.
      const key = call !== null && entry.toolCallId !== undefined ? callKey(entry, entry.toolCallId) : null;
      const seen = key === null ? undefined : this.#rowOf.get(key);
      const first = seen === undefined ? undefined : runs[seen];
      if (first?.entry.fragment !== undefined && call !== null && isTheSameCall(first, entry)) continue;
      if (seen !== undefined && first && first.entry.fragment === undefined) {
        runs[seen] = { kind: 'tool', at: first.at, chunks: [chunk], entry, call };
        this.#follow(seen);
        dirty.add(seen);
        continue;
      }
      if (key !== null) this.#rowOf.set(key, runs.length);
      dirty.add(runs.length);
      runs.push({
        kind: entry.kind,
        at: entry.at,
        chunks: [chunk],
        entry,
        call,
      });
      this.#follow(runs.length - 1);
    }
    const changed = [...dirty].sort((a, b) => a - b);
    for (const index of changed) {
      const run = runs[index];
      if (run) this.#items[index] = toItem(run);
    }
    return changed;
  }

  /**
   * Put a fragment in the row of the call that showed it: the two say the same thing, and a row that went away
   * would move all behind it. `false` when it needs a row of its own.
   */
  #takeRow(entry: TranscriptEntry, chunk: string, dirty: Set<number>): boolean {
    if (entry.toolCallId === undefined) return false;
    const index = this.#rowOf.get(callKey(entry, entry.toolCallId));
    const row = index === undefined ? undefined : this.#runs[index];
    if (index === undefined || row?.kind !== 'tool') return false;
    this.#runs[index] = { kind: 'agent', at: row.at, chunks: [chunk], entry, call: row.call };
    this.#follow(index);
    dirty.add(index);
    return true;
  }

  #follow(index: number): void {
    const run = this.#runs[index];
    if (run?.kind === 'tool' && RUNNING.has(run.call?.status ?? '')) this.#open.add(index);
    else this.#open.delete(index);
  }

  /**
   * The turn is over, so its calls are too. An agent that was stopped or ended with Lotsman never says so, and
   * the row read "Pending" for good. Only the row: what the agent does say later still counts.
   */
  #cutOffCalls(dirty: Set<number>): void {
    for (const index of this.#open) {
      const run = this.#runs[index];
      if (run?.call) this.#runs[index] = { ...run, call: { ...run.call, status: CUT_OFF } };
      dirty.add(index);
    }
    this.#open.clear();
  }

  /**
   * Let `entry` take the last row's place when it says the same thing better. `false` when `entry` still
   * needs a row of its own.
   *
   * - A model change takes in the notice right before it, which is the agent's explanation of it. One found
   *   after a new start (`before`) has none: what stands before it is about something else.
   * - A refusal takes in the message it was explained with (`TurnFailure.reason`), so that its ids and
   *   boilerplate are read on demand. Text the agent had written before it stays a bubble.
   *
   * The record keeps every line; only the rows are joined.
   */
  #absorb(entry: TranscriptEntry, dirty: Set<number>): boolean {
    const index = this.#runs.length - 1;
    const last = this.#runs[index];
    if (!last) return false;
    const own = entry.notice;
    const swapped = own?.model !== undefined && own.before === undefined;
    const said = last.entry.notice;
    if (swapped && said && said.model === undefined && said.account === undefined) {
      const { title, detail } = said;
      const why = [title, detail].filter(Boolean).join('\n\n');
      const notice = { ...own, detail: why };
      this.#runs[index] = { ...last, chunks: [entry.text], entry: { ...entry, notice } };
      dirty.add(index);
      return true;
    }
    const reason = entry.failure?.kind === 'refusal' ? entry.failure.reason : undefined;
    if (reason === undefined) return false;
    // A notice may have come between the explanation and the end of the turn.
    let at = index;
    while (this.#runs[at]?.kind === 'system' && this.#runs[at]?.entry.failure === undefined) at--;
    const run = this.#runs[at];
    if (run?.kind !== 'agent' || run.chunks.at(-1) !== reason) return false;
    dirty.add(at);
    if (run.chunks.slice(0, -1).join('').trim() === '') {
      this.#runs[at] = { kind: 'system', at: entry.at, chunks: [entry.text], entry, call: null };
      return true;
    }
    run.chunks.pop();
    return false;
  }
}

/** A line that says one thing of its own and is never joined with those around it. */
function standsAlone(entry: TranscriptEntry): boolean {
  return (
    entry.failure !== undefined ||
    entry.notice !== undefined ||
    entry.delivery !== undefined ||
    entry.fragment !== undefined
  );
}

const callKey = ({ sessionId }: TranscriptEntry, call: string): string => `${sessionId ?? ''}\u0000${call}`;

/**
 * Whether a tool line is more about the call whose row a fragment took: a replay, or a sign of progress that
 * came late. Another tool under the same id (`call_0` of some providers), or a failure, gets a row.
 */
function isTheSameCall(row: Run, { tool }: TranscriptEntry): boolean {
  return tool?.status !== 'failed' && (tool?.title === undefined || tool.title === row.call?.title);
}

/** The status of a call whose turn ended before it did. Lotsman's own word, never recorded. */
export const CUT_OFF = 'cut-off';
const RUNNING: ReadonlySet<string> = new Set(['pending', 'in_progress']);

/** How far a call has got. A status not listed here is an agent's own and is taken as it comes. */
const STATUS_RANK: Readonly<Record<string, number>> = { pending: 0, in_progress: 1, completed: 2, failed: 2 };

/**
 * The newer status, unless it would move the call backwards. ACP does not order a call's updates
 * for us: claude-agent-acp sends a progress beat (`in_progress`) for a held call id after the
 * call's result, so a `run_in_background` command finished, then read "running" or "pending"
 * again for good. A finished call cannot start again, so a final status is only replaced by
 * another final one (a `failed` correcting a `completed`), and a running one never falls back
 * to `pending`.
 */
function foldStatus(before: string | undefined, next: string | undefined): string | undefined {
  if (next === undefined) return before;
  if (before === undefined) return next;
  const from = STATUS_RANK[before];
  const to = STATUS_RANK[next];
  if (from !== undefined && to !== undefined && to < from) return before;
  return next;
}

/**
 * Whether a system line is drawn somewhere other than the transcript, and so is not a row here.
 *
 * **The record keeps both lines; only the chat skips them.** The usage line is the turn's account
 * (`usage: context …, … USD`), and since ADR 0017 the indicator above the composer shows it live; the
 * agent's title (`title: …`) is the chat header's since ADR 0019. Drawn as notes as well they repeated,
 * under every turn, what the window already showed. `lotsman sessions` and the store are the record and
 * still hold every line. A legacy `usage: reported` carried nothing and is skipped the same way.
 *
 * A title line is recognised by its `agentTitle` field, or by its prefix in a store written before the
 * field existed. Both prefixes are lotsman's own (`toTranscript` writes them), not an agent's wording.
 */
function shownElsewhere(entry: TranscriptEntry, chunk: string): boolean {
  if (entry.kind !== 'system') return false;
  const line = chunk.trimStart();
  if (entry.task && isReplayedEnd(entry.task)) return true;
  if (entry.agentTitle !== undefined || line.startsWith(AGENT_TITLE_PREFIX)) return true;
  return isUsageLine(chunk);
}

/** A `usage_update` line: the agent's account of a finished message. */
function isUsageLine(chunk: string): boolean {
  return chunk.trimStart().startsWith(USAGE_PREFIX);
}

/**
 * Fold one tool line into the state of its call, and return that state as of this line.
 *
 * Keyed by agent session and `toolCallId`, because an id is only unique within the session that
 * issued it and one record can span a `session/load` into a new one. A line with no id, or written
 * before lines carried a `tool` record, is not folded: `null` is the honest "the record does not
 * say", and a view built from the text would be `parseToolLine` again in a second place.
 */
function foldCall(calls: Map<string, ToolCallView>, entry: TranscriptEntry): ToolCallView | null {
  const record = entry.tool;
  if (!record) return null;
  const key = entry.toolCallId === undefined ? null : callKey(entry, entry.toolCallId);
  const before = key === null ? undefined : calls.get(key);
  const next: { -readonly [K in keyof ToolCallView]: ToolCallView[K] } = {
    toolCallId: entry.toolCallId ?? null,
    mcp: before?.mcp ?? [],
  };
  for (const field of ['kind', 'title'] as const) {
    const value = record[field] ?? before?.[field];
    if (value !== undefined) next[field] = value;
  }
  const status = foldStatus(before?.status, record.status);
  if (status !== undefined) next.status = status;
  // A newer input and a newer "omitted" each replace the other: they are two answers to the same
  // question, and keeping both would claim an input the agent later said was too large, or the
  // reverse.
  if (record.rawInput !== undefined) next.rawInput = record.rawInput;
  else if (record.rawInputOmitted) next.rawInputOmitted = true;
  else if (before?.rawInput !== undefined) next.rawInput = before.rawInput;
  else if (before?.rawInputOmitted) next.rawInputOmitted = true;
  // Replaced, never merged: a later line's list is the agent's fuller account of the same run (the
  // code reading while it runs, the reported calls once it is done), not further calls. One exception:
  // a list read off the code never replaces a reported one — the code only says what the script
  // *names*, the report says what ran, and a late code-only line must not downgrade that.
  if (record.mcp && record.mcp.length > 0) {
    const downgrade =
      record.mcp.every((call) => call.source === 'code') &&
      (before?.mcp ?? []).some((call) => call.source === 'reported');
    if (!downgrade) next.mcp = record.mcp;
  }
  // The map keeps `next` as built; the caller gets a frozen copy of it. The view is handed to a
  // host presenter, and `mcp` and `rawInput` are the stored entries' own objects — a presenter that
  // mutated them would rewrite the transcript, and every later fold with it. Copying here (rather
  // than freezing in place) leaves the stored entries writable for their real owner, and freezing
  // makes a mutating presenter throw, which `toolRow` already treats as a failed presenter.
  if (key !== null) calls.set(key, next);
  return frozenCopy(next);
}

/** A deep copy of plain JSON-shaped data with every object and array frozen. */
function frozenCopy<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  const copy: unknown = Array.isArray(value)
    ? value.map((item: unknown) => frozenCopy(item))
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, frozenCopy(v)]));
  return Object.freeze(copy) as T;
}

function toItem(run: Run): TranscriptItem {
  // Trimmed exactly once, here, on the finished run — never per chunk.
  // System lines are whole lines, so they are joined by a newline; stream fragments are not.
  const text = (
    run.kind === 'system'
      ? run.chunks.map((chunk) => steerNote(chunk) ?? chunk).join('\n')
      : run.chunks.join('')
  ).trim();
  switch (run.kind) {
    case 'user': {
      const origin = run.entry.prompt ? parseOrigin(text) : null;
      const said = origin ? { text: origin.body.trim(), from: origin.from } : { text };
      const steered = run.entry.steered === true ? { steered: true as const } : {};
      return run.entry.images?.length
        ? { kind: 'user', ...said, at: run.at, images: run.entry.images, ...steered }
        : { kind: 'user', ...said, at: run.at, ...steered };
    }
    case 'agent': {
      const { id, data, page } = run.entry.fragment ?? {};
      const read = id === undefined ? null : readFragment(data);
      return id === undefined || read === null
        ? { kind: 'agent', text, at: run.at }
        : {
            kind: 'agent',
            text,
            at: run.at,
            fragment: { id, data: read, ...(page === undefined ? {} : { page }) },
          };
    }
    case 'system':
      return {
        kind: 'system',
        text,
        at: run.at,
        tone:
          run.entry.failure !== undefined ||
          run.chunks.some(
            (chunk) => chunk.startsWith(AGENT_EXITED_PREFIX) || chunk.startsWith(IMAGES_REFUSED_PREFIX),
          )
            ? 'error'
            : null,
        ...(run.entry.failure ? { failure: run.entry.failure } : {}),
        ...(run.entry.notice ? { notice: run.entry.notice } : {}),
      };
    case 'thought':
      return {
        kind: 'thought',
        summary: thoughtSummary(run.chunks.length),
        detail: text,
        expanded: false,
        at: run.at,
      };
    case 'tool':
      return {
        kind: 'tool',
        summary: oneLine(text),
        // `null`, not the recorded line again: the summary IS that line, and `toTranscript` keeps no
        // output for the body to be anything else. See the file header.
        detail: null,
        expanded: false,
        at: run.at,
        call: run.call,
      };
    case 'host':
      return {
        kind: 'host',
        type: run.entry.host?.type ?? '',
        text,
        data: run.entry.host?.data,
        icon: run.entry.host?.icon || null,
        at: run.at,
      };
    // A kind a newer lotsman wrote. Shown as a note with its text rather than dropped (the person's
    // history stays whole) or returned as `undefined` (a surface would crash on it).
    default:
      return { kind: 'system', text: `(${String(run.kind)}) ${text}`, at: run.at, tone: null };
  }
}

/**
 * A closed line out of a body of text.
 *
 * Whitespace collapses first: an agent's tool `title` is free text and can hold a newline, and a
 * closed row that wraps is a row that has stopped being a disclosure. Then the cut, so a shell
 * command can be scanned by its first few words.
 */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SUMMARY_MAX ? `${flat.slice(0, SUMMARY_MAX - 1)}…` : flat;
}

/** What the disclosure says while it is closed. */
function thoughtSummary(chunks: number): string {
  return fmt(_n('Thought', '{n} thoughts', chunks), { n: chunks });
}
