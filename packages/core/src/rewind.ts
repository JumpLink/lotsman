/**
 * Rewinding a session (ADR 0044): which messages of the transcript it can go back to.
 *
 * The agent names a position with a cursor and knows its messages by ids lotsman never saw; the
 * transcript has the person's words. `rewindPoints` puts the two together. **The agent decides what is
 * reachable**: a point needs a cursor it announced as rewindable on this connection. What the transcript
 * remembers (`promptRef`) only says which line a cursor belongs to.
 *
 * Pure: no client, no store.
 */

import type { UserMessage } from '@lotsman/acp/cursors';
import type { SessionId } from '@lotsman/acp/types';
import { isAgentChild, type SessionStore, type TranscriptEntry, type TurnWriter } from '@lotsman/session';

import { _ } from './i18n.ts';
import { SENT_AGAIN_LINE } from './steering.ts';
import { startsTurn } from './turn-failure.ts';
import { isEchoOf } from './turn.ts';

/** A message of the person's the session can go back to: it and everything after it would go. */
export interface RewindPoint {
  readonly cursorId: string;
  /** Where the message is in the transcript: that many lines stay. */
  readonly index: number;
  readonly text: string;
  readonly at: string;
  /** The model in use when it was sent, when that was recorded. */
  readonly model: string | null;
  /** How many of the person's messages go, this one included. */
  readonly prompts: number;
}

/** Where a rewind reads the transcript and cuts it. Without one, `AgentSession` refuses to rewind. */
export interface TranscriptHistory {
  read(sessionId: SessionId): readonly TranscriptEntry[];
  /** Keep the lines before `point`, back up the rest. Throws when the transcript is not the one read. */
  cut(sessionId: SessionId, point: RewindPoint, at: string): void;
  /**
   * Whose the stored session is (ADR 0051): `parent` is the chat whose subagent it is, `null` for a chat of its
   * own. `null` as a whole: no such session is stored.
   */
  ownerOf?(sessionId: SessionId): { readonly parent: SessionId | null; readonly agent: string } | null;
  /** Keep a page beside the transcript (`SessionStore.keepPage`). Absent: an agent can show none. */
  keepPage?(sessionId: SessionId, name: string, html: string): void;
}

/** The history over a session store. `writer` holds lines not written yet, which a cut must not miss. */
export function transcriptHistory(
  store: Pick<SessionStore, 'get' | 'truncate' | 'keepPage'>,
  writer?: Pick<TurnWriter, 'flush'>,
): TranscriptHistory {
  return {
    read: (sessionId) => {
      writer?.flush();
      return store.get(sessionId)?.turns ?? [];
    },
    cut: (sessionId, point, at) => {
      writer?.flush();
      store.truncate(sessionId, { keep: point.index, first: { text: point.text, at: point.at }, at });
    },
    keepPage: (sessionId, name, html) => {
      // The session's own record may still wait in there.
      writer?.flush();
      store.keepPage(sessionId, name, html);
    },
    ownerOf: (sessionId) => {
      const record = store.get(sessionId);
      return record ? { parent: isAgentChild(record) ? record.parent! : null, agent: record.agent } : null;
    },
  };
}

interface Prompt {
  readonly index: number;
  readonly entry: TranscriptEntry;
  cursorId: string | null;
  model: string | null;
}

/**
 * The person's messages of a transcript, each with what a later line of its turn recorded about it. Every
 * `user` line counts, not only those marked `prompt`: the CLI and an older window wrote them without.
 *
 * `lineless`: the cursors of turns that repeat messages added to an earlier turn (ADR 0037). They have no
 * line of their own, and must not be taken for one by their text: "one" and "two" sent again as one message
 * end like "two", and a cut there would leave "one" in a transcript whose agent has forgotten it.
 */
function promptsOf(turns: readonly TranscriptEntry[]): { prompts: Prompt[]; lineless: string[] } {
  const prompts: Prompt[] = [];
  const lineless: string[] = [];
  // What a `promptRef` is about: the last line that started a turn. `AgentSession` writes both. One added to
  // a running turn started none.
  let last: Prompt | null = null;
  for (const [index, entry] of turns.entries()) {
    if (entry.kind === 'user') {
      const prompt = { index, entry, cursorId: null, model: null };
      prompts.push(prompt);
      if (startsTurn(entry)) last = prompt;
      continue;
    }
    if (entry.kind === 'system' && entry.text === SENT_AGAIN_LINE) last = null;
    if (entry.promptRef === undefined) continue;
    if (last === null) {
      lineless.push(entry.promptRef.cursor);
      continue;
    }
    last.cursorId = entry.promptRef.cursor;
    last.model = entry.promptRef.model ?? null;
  }
  return { prompts, lineless };
}

/** Whether `sent` is the message the person wrote as `body`, with or without context in front of it. */
function carries(sent: string, body: string): boolean {
  return isEchoOf(sent, body) || (body.trim() !== '' && sent.trim().endsWith(`\n\n${body.trim()}`));
}

/** Length of the longest common subsequence of every pair of prefixes, as one flat table. */
function commonPrefixes(rows: number, columns: number, same: (row: number, column: number) => boolean) {
  const width = columns + 1;
  const table = new Uint16Array((rows + 1) * width);
  for (let row = 1; row <= rows; row += 1) {
    for (let column = 1; column <= columns; column += 1) {
      table[row * width + column] = same(row - 1, column - 1)
        ? table[(row - 1) * width + column - 1]! + 1
        : Math.max(table[(row - 1) * width + column]!, table[row * width + column - 1]!);
    }
  }
  return (row: number, column: number): number => table[row * width + column]!;
}

/**
 * The points of `turns` the agent can rewind to, oldest first.
 *
 * A prompt whose turn recorded its cursor is matched by that. The rest, from before lotsman recorded
 * cursors, is matched by order and text. **Only an unambiguous match counts**: with "go on" sent twice
 * and one of them unknown to the agent, either line could be meant, and cutting at the wrong one would
 * delete the wrong messages. So a pair is taken only if every best alignment of the two lists that uses
 * either side uses exactly this pair.
 */
export function rewindPoints(
  turns: readonly TranscriptEntry[],
  messages: readonly UserMessage[],
): RewindPoint[] {
  const { prompts, lineless } = promptsOf(turns);
  const known = new Set(messages.map((message) => message.cursorId).filter((id) => id !== null));
  const recorded = new Set(
    [...prompts.map((prompt) => prompt.cursorId), ...lineless].filter((id) => id !== null),
  );
  const same = (row: number, column: number): boolean => {
    const prompt = prompts[row]!;
    const message = messages[column]!;
    const byRecord = prompt.cursorId !== null && known.has(prompt.cursorId);
    if (byRecord || (message.cursorId !== null && recorded.has(message.cursorId)))
      return prompt.cursorId === message.cursorId;
    return carries(message.text, prompt.entry.text);
  };
  const [rows, columns] = [prompts.length, messages.length];
  const before = commonPrefixes(rows, columns, same);
  const after = commonPrefixes(rows, columns, (row, column) => same(rows - 1 - row, columns - 1 - column));
  const best = before(rows, columns);

  const byRow = new Map<number, number[]>();
  const uses = new Array<number>(columns).fill(0);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      if (!same(row, column)) continue;
      if (before(row, column) + 1 + after(rows - 1 - row, columns - 1 - column) !== best) continue;
      byRow.set(row, [...(byRow.get(row) ?? []), column]);
      uses[column]! += 1;
    }
  }
  const points: RewindPoint[] = [];
  for (const [row, matches] of byRow) {
    const column = matches[0]!;
    const { cursorId, rewindable } = messages[column]!;
    if (matches.length !== 1 || uses[column] !== 1 || cursorId === null || !rewindable) continue;
    const { index, entry, model } = prompts[row]!;
    points.push({ cursorId, index, text: entry.text, at: entry.at, model, prompts: rows - row });
  }
  return points;
}

/** The agent refused a rewind, or it cannot start now. Nothing changed, in the agent or the transcript. */
export class RewindRefusedError extends Error {
  /** `busy`, `backgroundWork`, `starting`, or the agent's own word. */
  readonly reason: string;
  /** What is running, by the names the chat shows. */
  readonly running: readonly string[];

  constructor(reason: string, message: string, running: readonly string[] = []) {
    super(message);
    this.name = 'RewindRefusedError';
    this.reason = reason;
    this.running = running;
  }
}

/** A prompt came while the conversation was being reset. It was neither recorded nor sent. */
export class RewindInProgressError extends Error {
  /** Travels over the host's link, where the class does not. */
  readonly code = 'rewinding';

  constructor() {
    super(_('The chat is being reset, so this message was not sent. Send it again in a moment.'));
    this.name = 'RewindInProgressError';
  }
}

/** What a rewind did. */
export interface RewindResult {
  readonly point: RewindPoint;
  /** The model in use now, `null` when the agent offers no model option. */
  readonly model: string | null;
  /** The agent had fallen back to another model, and the one before could not be selected again. */
  readonly modelNotRestored: boolean;
}
