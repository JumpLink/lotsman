/**
 * What a chat and a terminal say when no agent can be started, and when the bundled-agent notice is owed. Pure.
 * The window's page for that is `first-run.ts`.
 */

import { _ } from './i18n.ts';
import type { ResolvedAgent, ResolvedSource } from './agents/resolve.ts';
import { CLAUDE_INSTALL_COMMAND } from './agents/claude.ts';
import { PI_INSTALL_COMMAND } from './agents/pi.ts';
import { noticeDue, type NoticeId } from './notices.ts';

export const INSTALL_COMMAND = 'curl -fsSL https://opencode.ai/install | bash';
export const DOCS_URL = 'https://opencode.ai/docs';

/** The remedy as one sentence, for a terminal. */
export const NO_AGENT_REMEDY =
  `install opencode (${INSTALL_COMMAND}, or see ${DOCS_URL}), ` +
  `install Claude Code's adapter (${CLAUDE_INSTALL_COMMAND}), ` +
  `install Pi and its adapter (${PI_INSTALL_COMMAND}), ` +
  'or install Lotsman from Flatpak, which bundles one';

export type EmptyStateView =
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'no-agent';
      /** Why Send is off, shown under the composer. */
      readonly sendReason: string;
    };

/** For a chat. The page that helps is `firstRunView`. */
export function emptyStateView(resolution: { readonly agent: ResolvedAgent | null }): EmptyStateView {
  if (resolution.agent !== null) return { kind: 'ready' };
  return { kind: 'no-agent', sendReason: _('No agent found, so there is nothing to send to.') };
}

export interface NoticeView {
  readonly id: NoticeId;
  readonly text: string;
  readonly button: string;
}

// Three lines at the 360 px floor: Adw.Banner ellipsizes beyond that, which would cut the statement itself.
const bundledText = () =>
  _(
    'Bundled OpenCode, free models: time-limited, and use without an account is undocumented. ' +
      'What you send goes to that provider.',
  );

/** The banner to show, or `null`: only the bundled copy earns one, and only until it was dismissed. */
export function noticeView(source: ResolvedSource | null, seen: readonly string[]): NoticeView | null {
  if (source !== 'bundled' || !noticeDue('bundled-agent', seen)) return null;
  return { id: 'bundled-agent', text: bundledText(), button: _('Got it') };
}
