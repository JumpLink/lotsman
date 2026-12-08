/**
 * A server row in "Session info", decided from what `describeSessionServers` (`@lotsman/core`) has
 * answered for it so far — no `gi://`, the same split `tool-line.ts` draws for a tool line, so this
 * is the part of the page Node can test.
 */

import { _, _n, fmt, type McpServerTools, type McpToolInfo } from '@lotsman/core';

export type SessionInfoTone = 'loading' | 'ok' | 'empty' | 'error';

export interface SessionInfoRow {
  readonly title: string;
  readonly subtitle: string;
  readonly tone: SessionInfoTone;
  /** Whether tapping the row opens that server's tools — only once there is at least one. */
  readonly tappable: boolean;
}

/** `result` is `null` while that server's own connection is still in flight. */
export function sessionInfoRow(name: string, result: McpServerTools | null): SessionInfoRow {
  if (result === null) return { title: name, subtitle: _('Connecting…'), tone: 'loading', tappable: false };
  if (result.state === 'error') {
    return { title: name, subtitle: result.error ?? '', tone: 'error', tappable: false };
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

/** One tool, as a line: its name, and the inputs it takes (`()` when it takes none). */
export function toolDetail(tool: McpToolInfo): string {
  return `${tool.name} (${tool.inputs.join(', ')})`;
}
