/**
 * The tool an agent shows a fragment with (ADR 0065 point 1), for the MCP server of any host: Lotsman's own, and
 * that of an app that embeds the chat (point 7), which names it with the chat's option `showTool`.
 *
 * **It only checks its input and answers.** The chat takes the fragment out of the agent's stream
 * (`calls.ts`), so the tool asks no window, writes no file and waits for nobody. What it cannot know, whether
 * anything was drawn, its answer does not claim. The file of a page it looks at, so that a mistake is told while the
 * agent can correct it, and does not read: that is the chat's, once.
 *
 * Its words are paid for in every session, used or not: a test holds name, description and schema under a
 * limit. The format comes with `help` and with each mistake.
 */

import type { ToolDefinition } from '../tool-server.ts';
import { SESSION_TMP_ENV } from '../agents/session-tmp.ts';
import { blockKinds } from './blocks.ts';
import { checkFragment, fragmentFormat, fragmentProblems } from './fragment.ts';
import { pageFileProblem } from './page.ts';

/** Each one takes a place in the chat that the person has to scroll past. */
const SHOWN_MAX = 6;
const WINDOW_MS = 60_000;

export interface ShowToolOptions {
  /** The host's tool for a question that has to be answered within the turn. Absent: it has none. */
  readonly ask?: string;
  /**
   * The host's chat opens pages (ADR 0066, `ShowTool.pages`): the folders the file of one may lie in, `null` where
   * they are not known. Absent: there are none, and the agent hears nothing of them.
   */
  readonly pages?: () => readonly string[] | null;
  readonly now?: () => number;
}

/**
 * `ShowToolOptions.pages` for a server the agent started: it runs in the session's folder, and has the session's
 * temporary folder from the agent. Without the second it cannot say that a file lies outside, and the chat decides.
 */
export function pageFolders(
  env: Readonly<Record<string, string | undefined>> = process.env,
  cwd: string = process.cwd(),
): readonly string[] | null {
  const tmp = env[SESSION_TMP_ENV];
  return tmp ? [cwd, tmp] : null;
}

/** `name` is the host's choice, and unique in its server. */
export function showTool(name: string, { ask, pages, now = Date.now }: ShowToolOptions = {}): ToolDefinition {
  let shown: number[] = [];
  const kinds = blockKinds(pages !== undefined);
  return {
    name,
    description:
      'Show the person data in this chat, drawn with native widgets: key figures, a table, progress bars, a bar or ' +
      'line chart, buttons with short answers, a form, sliders that calculate, and Markdown text between them' +
      (pages === undefined ? '' : ', or an HTML page of yours that they open in a window') +
      '. Use it when numbers, a comparison or a state read better drawn than written; a plain answer stays text. What the ' +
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
            properties: { kind: { type: 'string', enum: kinds } },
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
        return { text: fragmentFormat(kinds) };
      }
      const check = checkFragment(args, { pages: pages !== undefined });
      if (!check.ok) throw new Error(fragmentProblems(check, kinds));
      if (pages !== undefined && check.page !== null && 'file' in check.page) {
        const problem = pageFileProblem(check.page.file, pages());
        if (problem !== null)
          throw new Error(fragmentProblems({ problems: [`page file: ${problem}`], kinds: ['page'] }));
      }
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
