/**
 * The tool an agent shows a fragment with (ADR 0065 point 1).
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

/** `ask`: the host's tool for a question that has to be answered within the turn. */
export function showTool(name: string, ask: string, now: () => number = Date.now): ToolDefinition {
  let shown: number[] = [];
  return {
    name,
    description:
      'Show the person data in this chat, drawn with native widgets: key figures, a table, progress bars, a ' +
      'bar or line chart, buttons with short answers, a form, and Markdown text between them. Use it when numbers, a ' +
      'comparison or a state read better drawn than written; a plain answer stays text. A button or form sends ' +
      'its answer as the next message of the person: end your turn and do not wait. What you need to know within the turn, ask ' +
      `with ${ask}. ` +
      'First call it with only {"help": true}: it answers with the format of the ' +
      'blocks. A mistake shows nothing and tells you what to correct. What is shown stays as it is: a new state ' +
      `is a new call, at most ${SHOWN_MAX} a minute. Do not repeat its content in your answer, and put no ` +
      'secrets in it.',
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
