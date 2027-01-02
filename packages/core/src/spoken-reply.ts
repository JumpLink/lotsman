/**
 * What of an agent's turn is spoken in a hands-free conversation — the ship's-computer rule.
 *
 * **Only the reply.** In ACP terms that is `agent_message_chunk` with text content. Thinking
 * (`agent_thought_chunk`), tool calls and their output, plans, permission prompts, diffs and terminal
 * output are for the eye: they stay in the transcript, and a voice never reads them. Inside the reply,
 * code blocks, inline code, file paths, tables and raw URLs are dropped as well (`speakable.ts`, the
 * options below). A dropped block is replaced with nothing: the sentences around it stay whole.
 *
 * Pure and platform-free: the widget feeds it entries as they stream, a test feeds it synthetic updates.
 */

import type { TranscriptEntry } from '@lotsman/session';

import { readFragment, type Fragment } from './fragment/fragment.ts';
import { chunkToText } from './policy.ts';
import { sentenceChunker, type SentenceChunkerOptions } from './sentence-chunker.ts';

/** A `session/update` payload as far as this file reads it; any real `SessionUpdate` fits. */
export interface UpdateLike {
  readonly sessionUpdate: string;
  readonly [key: string]: unknown;
}

/** The transcript kind that is the agent's reply, and the only one a voice reads. */
export const SPOKEN_KIND = 'agent';

/** What is said of a fragment: its title and what to take from it, never its tables (ADR 0065 point 5). */
export const spokenFragment = ({ title, summary }: Fragment): string => `\n\n${title}\n\n${summary}\n\n`;

/** What a voice reads of a line of the transcript, with its expression tags; `''` for nothing. */
export function spokenEntry(entry: TranscriptEntry): string {
  if (entry.kind !== SPOKEN_KIND) return '';
  const fragment = entry.fragment ? readFragment(entry.fragment.data) : null;
  return fragment ? spokenFragment(fragment) : (entry.spoken ?? entry.text);
}

/** The filter a conversation applies inside the reply: no code, no commands, no paths, no URLs. */
export const SPOKEN_REPLY_OPTIONS: SentenceChunkerOptions = { dropInlineCode: true, dropPaths: true };

/** The text of one update that may be spoken, or `''`. Anything but a text reply chunk is silent. */
export function spokenText(update: UpdateLike): string {
  if (update.sessionUpdate !== 'agent_message_chunk') return '';
  const content = (update as { content?: Parameters<typeof chunkToText>[0] }).content;
  return content?.type === 'text' ? chunkToText(content) : '';
}

/** A whole turn's updates, in order, as the sentences a voice would say. */
export function speakableSentences(
  updates: readonly UpdateLike[],
  options: SentenceChunkerOptions = SPOKEN_REPLY_OPTIONS,
): string[] {
  const chunker = sentenceChunker(options);
  const out: string[] = [];
  for (const update of updates) {
    const text = spokenText(update);
    if (text !== '') out.push(...chunker.feed(text));
  }
  out.push(...chunker.flush());
  return out;
}
