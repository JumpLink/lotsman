/**
 * A server row in "Session info", decided from what `describeSessionServers` (`@lotsman/core`) has
 * answered for it so far — no `gi://`, the same split `tool-line.ts` draws for a tool line, so this
 * is the part of the page Node can test.
 *
 * **A failure is worded here, by its kind.** The transport's own sentence is English, long and
 * written for a log; the row says which of three things happened, and the sentence is one tap away
 * for whoever has to fix the server.
 */

import { _, _n, fmt, type McpServerFailure, type McpServerTools, type McpToolInfo } from '@lotsman/core';

export type SessionInfoTone = 'loading' | 'ok' | 'empty' | 'error';

export interface SessionInfoRow {
  readonly title: string;
  readonly subtitle: string;
  readonly tone: SessionInfoTone;
  /** Whether tapping the row opens something: the tools, or the reason a server gave for failing. */
  readonly tappable: boolean;
}

/** `cancelled` has no wording of its own: the page asks such a server again instead of showing it. */
function failureLine(failure: McpServerFailure | null): string {
  if (failure === 'timeout') return _('Did not answer in time');
  return _('Could not connect');
}

/** `result` is `null` while that server's own connection is still in flight. */
export function sessionInfoRow(name: string, result: McpServerTools | null): SessionInfoRow {
  if (result === null) return { title: name, subtitle: _('Connecting…'), tone: 'loading', tappable: false };
  if (result.state === 'error') {
    return {
      title: name,
      subtitle: failureLine(result.failure),
      tone: 'error',
      tappable: result.error !== null,
    };
  }
  if (result.tools.length === 0) {
    return { title: name, subtitle: _('No tools'), tone: 'empty', tappable: false };
  }
  return {
    title: name,
    subtitle: fmt(_n('{n} tool', '{n} tools', result.tools.length), { n: result.tools.length }),
    tone: 'ok',
    tappable: true,
  };
}

/** One tool as a row: its name, and under it the inputs it takes (nothing when it takes none). */
export function toolRow(tool: McpToolInfo): { readonly title: string; readonly subtitle: string } {
  return { title: tool.name, subtitle: tool.inputs.join(', ') };
}
