/**
 * The tool an agent shows a fragment with (ADR 0065 point 1), for the MCP server of any host: Lotsman's own, and
 * that of an app that embeds the chat (point 7), which names it with the chat's option `showTool`.
 *
 * **It only checks its input and answers.** The chat takes the fragment out of the agent's stream
 * (`calls.ts`), so the tool asks no window, writes no file and waits for nobody. What it cannot know, whether
 * anything was drawn, its answer does not claim.
 *
 * Its words are paid for in every session, used or not: a test holds name, description and schema under a
 * limit. The format comes with `help` and with each mistake.
 */

import type { ToolDefinition } from '../tool-server.ts';
import { BLOCK_KIND_NAMES } from './blocks.ts';
import { checkFragment, fragmentFormat, fragmentProblems } from './fragment.ts';

/** Each one takes a place in the chat that the person has to scroll past. */
const SHOWN_MAX = 6;
const WINDOW_MS = 60_000;

export interface ShowToolOptions {
  /** The host's tool for a question that has to be answered within the turn. Absent: it has none. */
  readonly ask?: string;
  readonly now?: () => number;
}

/** `name` is the host's choice, and unique in its server. */
export function showTool(name: string, { ask, now = Date.now }: ShowToolOptions = {}): ToolDefinition {
  let shown: number[] = [];
  return {
    name,
    description:
      'Show the person data in this chat, drawn with native widgets: key figures, a table, progress bars, a bar or ' +
      'line chart, buttons with short answers, a form, sliders that calculate, and Markdown text between them. Use it ' +
      'when numbers, a comparison or a state read better drawn than written; a plain answer stays text. What the ' +
      'person answers with it is their next message: end your turn and do not wait. ' +
      (ask === undefined ? '' : `What you need to know within the turn, ask with ${ask}. `) +
      'First call it with only {"help": true}: it answers with the format of the blocks. A mistake shows nothing and ' +
      'tells you what to correct. What is shown stays as it is: a new state is a new call, at most ' +
      `${SHOWN_MAX} a minute. Do not repeat its content in your answer, and put no secrets in it.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        summary: {
          type: 'string',
          description: 'What the person should take from it, in one to three sentences. It is read aloud.',
        },
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: { kind: { type: 'string', enum: BLOCK_KIND_NAMES } },
            required: ['kind'],
          },
        },
        help: { type: 'boolean', description: 'Only this: the format of the blocks.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: (args) => {
      if (args['help'] !== undefined) {
        if (Object.keys(args).length > 1) throw new Error('Nothing was shown: give "help" alone.');
        return { text: fragmentFormat() };
      }
      const check = checkFragment(args);
      if (!check.ok) throw new Error(fragmentProblems(check));
      const at = now();
      shown = shown.filter((each) => at - each < WINDOW_MS);
      if (shown.length >= SHOWN_MAX)
        throw new Error(
          `Nothing was shown: ${SHOWN_MAX} in a minute is the limit. Put more into one, or say it in your answer.`,
        );
      shown.push(at);
      return {
        text:
          'Accepted. The chat draws it here, or shows it as text where it cannot. You are not told whether the ' +
          'person has seen it.',
      };
    },
  };
}
