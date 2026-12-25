/** What the window and the agents' tools say about an overloaded processor (ADR 0063). */

import { PROCESSOR_FINE, type ProcessorState, type ProcessorUser } from '@lotsman/core';

import { _, _n, fmt } from '../i18n.ts';
import type { TitleOf } from './memory-notice.ts';
import type { ProcessorNow } from './processor-watch.ts';
import type { WaitingStart } from './waiting-starts.ts';

const TITLE_LENGTH = 30;
/** The sentence about waiting sessions needs the room as well. */
const TITLE_LENGTH_WAITING = 18;

const short = (title: string, length: number): string =>
  title.length > length ? `${title.slice(0, length - 1).trimEnd()}…` : title;

/** Whole threads: a tenth of one says nothing. What is listed uses half a one or more, so never "0". */
export const threadsOf = ({ threads }: ProcessorUser): number => Math.max(1, Math.round(threads));

/** The largest user in one sentence, or `null` when none is known. */
export function processorUserText(
  user: ProcessorUser | undefined,
  threads: number,
  titleOf: TitleOf = () => null,
  titleLength = TITLE_LENGTH,
): string | null {
  if (!user) return null;
  const used = { used: String(threadsOf(user)), threads: String(threads) };
  switch (user.kind) {
    case 'session': {
      const title = user.session === null ? null : titleOf(user.session);
      return title === null
        ? fmt(_('One session uses {used} of {threads} threads.'), used)
        : fmt(_('The session “{title}” uses {used} of {threads} threads.'), {
            ...used,
            title: short(title, titleLength),
          });
    }
    case 'left':
      return fmt(_('An ended session or another Lotsman uses {used} of {threads} threads.'), used);
    case 'container':
      return fmt(_('A container uses {used} of {threads} threads.'), used);
    case 'build':
      return fmt(_('A build outside Lotsman uses {used} of {threads} threads.'), used);
    case 'program':
      return user.name === null
        ? fmt(_('Another program uses {used} of {threads} threads.'), used)
        : fmt(_('{name} uses {used} of {threads} threads.'), { ...used, name: user.name });
  }
}

/** The banner's text, or `null` for none. Three lines at 360 px at most: `Adw.Banner` cuts what is longer. */
export function processorNotice(
  { overloaded, users }: ProcessorState,
  threads: number,
  waiting: number,
  titleOf?: TitleOf,
): string | null {
  if (!overloaded) return null;
  const parts = [
    _('The processor is overloaded.'),
    processorUserText(users[0], threads, titleOf, waiting > 0 ? TITLE_LENGTH_WAITING : TITLE_LENGTH),
    waiting > 0
      ? fmt(_n('{count} new session waits.', '{count} new sessions wait.', waiting), {
          count: String(waiting),
        })
      : null,
  ];
  return parts.filter((part) => part !== null).join(' ');
}

/** For an agent, in English: its reader is a model. `null` where nothing says. */
export function processorForAgents(now: ProcessorNow | null): string | null {
  if (!now) return null;
  return now.overloaded
    ? `Processor: overloaded for minutes (work waited for it ${now.waiting} % of the last minute). Hold back large ` +
        'builds and test runs, or run them with fewer jobs. New sub-sessions wait until it is over.'
    : 'Processor: not overloaded.';
}

/** The states `LOTSMAN_APP_PROCESSOR` shows, for a look without the load; else `null`. `ids` are the window's. */
export function stagedProcessor(
  name: string | undefined,
  ids: readonly string[],
): { readonly state: ProcessorState; readonly waiting: readonly WaitingStart[] } | null {
  const since = Date.UTC(2026, 0, 2, 9);
  const container: ProcessorUser = { kind: 'container', threads: 6.8 };
  if (name === 'fine') return { state: PROCESSOR_FINE, waiting: [] };
  if (name === 'container') return { state: { overloaded: true, since, users: [container] }, waiting: [] };
  if (name !== 'session') return null;
  const parent = ids[0] ?? null;
  return {
    state: {
      overloaded: true,
      since,
      users: [
        { kind: 'session', session: parent, threads: 15.2 },
        container,
        { kind: 'build', threads: 2.1 },
        { kind: 'program', name: 'example-browser', threads: 0.9 },
      ],
    },
    waiting: [
      { id: 'waiting-1', title: 'Example of a sub-session', agent: 'example-agent', parent, since },
      { id: 'waiting-2', title: null, agent: 'example-agent', parent: null, since },
    ],
  };
}
