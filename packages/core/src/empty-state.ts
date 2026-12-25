/**
 * What the window says when no agent can be started, and when it owes the bundled-agent notice. Pure.
 *
 * The remedy sentence is written once, here: the window's empty state and the command line's
 * `NO_AGENT_MESSAGE` (`agents/resolve.ts`) both read it, so the two never drift apart.
 */

import { _, fmt } from './i18n.ts';
import type { ResolvedAgent, ResolvedSource } from './agents/resolve.ts';
import { CLAUDE_INSTALL_COMMAND } from './agents/claude.ts';
import { PI_INSTALL_COMMAND } from './agents/pi.ts';
import { noticeDue, type NoticeId } from './notices.ts';
import type { AdapterOffer } from './agents/adapter-setup.ts';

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
      readonly title: string;
      readonly body: string;
      readonly commands: readonly string[];
      /** Agents installed without their adapter (ADR 0038): offered first, installed only on a yes. */
      readonly adapters: readonly AdapterOffer[];
      readonly docsUrl: string;
      /** Why Send is off, shown under the composer. */
      readonly sendReason: string;
    };

export function emptyStateView(resolution: {
  readonly agent: ResolvedAgent | null;
  readonly adapters?: readonly AdapterOffer[];
}): EmptyStateView {
  if (resolution.agent !== null) return { kind: 'ready' };
  const adapters = resolution.adapters ?? [];
  return {
    kind: 'no-agent',
    title: _('No agent found'),
    body:
      adapters.length > 0
        ? fmt(
            _(
              '{agents} is installed, but Lotsman needs its adapter to talk to it. Install the adapter ' +
                'below, or install opencode with the command under it. Then start Lotsman again.',
            ),
            { agents: adapters.map((offer) => offer.label).join(', ') },
          )
        : _(
            'Lotsman starts a coding agent but found none on this machine. Install opencode with the command ' +
              'below, or install the Claude Code adapter (claude-agent-acp) or Pi with its adapter (pi-acp) with npm, ' +
              'or install Lotsman from Flatpak, which bundles one. Then start Lotsman again.',
          ),
    commands: [INSTALL_COMMAND],
    adapters,
    docsUrl: DOCS_URL,
    sendReason: _('No agent found, so there is nothing to send to.'),
  };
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
