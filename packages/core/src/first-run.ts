/**
 * The first page on a computer without an agent (ADR 0062): what is missing, one button that
 * says what it fetches, and the other ways in behind it. Pure; `FirstRun` in the widget
 * draws it.
 *
 * Written for somebody who has never heard of an agent. So no command, no terminal and no account, and where the
 * text will go is said here already, before anything is there to write into.
 */

import type { AgentLook } from './agent-setup.ts';
import type { AdapterOffer } from './agents/adapter-setup.ts';
import type { InstallFailure } from './agents/install.ts';
import { _, fmt } from './i18n.ts';
import type { NotOffered } from './limits/offered.ts';
import { freeModelsAllowed, type ModelPolicy } from './model-policy.ts';
import { formatBytes } from './transcribe.ts';

export type FirstRunState =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'loading'; readonly received: number }
  | { readonly kind: 'failed'; readonly why: InstallFailure };

export interface FirstRunView {
  readonly title: string;
  readonly body: string;
  /** The one button, or `null` where nothing can be fetched. */
  readonly button: string | null;
  /** What, how large and from where, right at the button. */
  readonly detail: string;
  /** While it is fetched: how far, from 0 to 1, and in words. */
  readonly progress: { readonly fraction: number; readonly text: string } | null;
  /** What went wrong last time. */
  readonly problem: string | null;
  /** Who gets to read what is written. */
  readonly note: string | null;
  /** Agents that are here and lack only their adapter. */
  readonly adapters: readonly AdapterOffer[];
  /** Agents that are here and cannot be used in this app. */
  readonly notOffered: readonly NotOffered[];
}

/** A failed download in words for the person. */
export function firstRunFailure(why: InstallFailure): string {
  switch (why) {
    case 'download':
      return _('The download did not finish. Check the internet connection and try again.');
    case 'size':
    case 'checksum':
      return _('What arrived is not the expected file, so it was thrown away. Try again later.');
    case 'unpack':
    case 'write':
      return _('It could not be stored. Is there enough free space on the disk?');
    case 'unsupported':
      return _('There is no download for this kind of computer.');
    case 'stopped':
      return _('The download was stopped. Nothing was kept.');
  }
}

/** The page, or `null` when a chat can start. It promises a free model only if `modelPolicy` (`modelPolicyUnder`) allows one. */
export function firstRunView(
  look: AgentLook,
  state: FirstRunState = { kind: 'waiting' },
  modelPolicy?: ModelPolicy,
): FirstRunView | null {
  if (look.agent !== null) return null;
  const { download, adapters, notOffered } = look;
  const rest = { adapters, notOffered };
  if (download === null)
    return {
      title: _('No Assistant on This Computer'),
      body: _(
        'The assistant needs a program that runs on this computer, and there is no download for this kind of ' +
          'computer. Install OpenCode, Claude Code or Pi yourself and start the app again.',
      ),
      button: null,
      detail: '',
      progress: null,
      problem: null,
      note: null,
      ...rest,
    };
  const { agent, bytes, from } = download;
  const size = formatBytes(bytes) ?? '';
  const fraction = state.kind === 'loading' && bytes > 0 ? Math.min(1, state.received / bytes) : 0;
  return {
    title: _('Set Up the Assistant'),
    body: fmt(
      _(
        'The assistant needs {agent}, a free program that connects it to AI models. It is downloaded once and ' +
          'stays in the folder of this app.',
      ),
      { agent: agent.title },
    ),
    button: state.kind === 'failed' ? _('Try Again') : _('Download and Start'),
    detail: fmt(_('{agent} {version}, {size}, from {server}'), {
      agent: agent.title,
      version: agent.version,
      size,
      server: from,
    }),
    progress:
      state.kind === 'loading'
        ? {
            fraction,
            text:
              fraction >= 1
                ? _('Checking and unpacking…')
                : fmt(_('{received} of {size}'), { received: formatBytes(state.received) ?? '0 MB', size }),
          }
        : null,
    problem: state.kind === 'failed' ? firstRunFailure(state.why) : null,
    note: freeModelsAllowed(modelPolicy)
      ? _(
          'You need no account: it starts with a free model. The provider of that model gets what you write and ' +
            'what the assistant reads for you, and may store it and train on it. You can connect a provider of ' +
            'your own afterwards.',
        )
      : _('After that you connect a provider of your own. This app does not use the free models.'),
    ...rest,
  };
}
