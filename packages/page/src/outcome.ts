/** How it can go with a page, and what a person reads about it. In the domain `lotsman` (ADR 0005). Pure. */

import { _, fmt } from '@lotsman/core';

import type { SizeProblem } from './limits.ts';

/**
 * Why there is no page. `box`: bubblewrap is there and cannot shut anything in, for lack of user namespaces. `flatpak`:
 * the app is a Flatpak, and its portal makes no box for the page.
 */
export type PageProblem =
  | SizeProblem
  | 'system'
  | 'display'
  | 'bubblewrap'
  | 'box'
  | 'flatpak'
  | 'scope'
  | 'webkit'
  | 'viewer';

export type PageEnd =
  | { readonly why: 'no-page'; readonly problem: PageProblem }
  /** The person closed the window. */
  | { readonly why: 'closed' }
  /** `close()` was called. */
  | { readonly why: 'stopped' }
  | { readonly why: 'memory' }
  /** It said more than a caller should have to read. */
  | { readonly why: 'flood' }
  | { readonly why: 'crashed' };

/** The line in the header bar that says whose page it is. `agent` is a name of ours, never of the page. */
export const madeByText = (agent: string): string => fmt(_('Made by {agent}'), { agent });

/** Why there is no page. */
export function pageProblemText(problem: PageProblem): string {
  switch (problem) {
    case 'empty':
      return _('The page is empty.');
    case 'too-large':
      return _('The page is larger than 2 MB.');
    case 'system':
      return _('Pages cannot be opened on this system yet.');
    case 'display':
      return _('Pages can only be opened under Wayland.');
    case 'bubblewrap':
      return _(
        'Pages are only opened isolated from your files. The program that does this is missing: Bubblewrap.',
      );
    case 'box':
      return _(
        'Pages are only opened isolated from your files, and this system does not let Bubblewrap do that.',
      );
    case 'flatpak':
      return _('Pages are only opened isolated from your files, and Flatpak cannot do that here.');
    case 'scope':
      return _('Pages are only opened with a memory limit, and systemd cannot set one here.');
    case 'webkit':
      return _('WebKitGTK 6.0 is missing, which shows the pages.');
    case 'viewer':
      return _('The program that shows pages did not start.');
  }
}

/** Why a page is gone, or `null` where the person or the host closed it. */
export function pageEndText(end: PageEnd): string | null {
  switch (end.why) {
    case 'no-page':
      return pageProblemText(end.problem);
    case 'memory':
      return _('The page was closed because it used too much memory.');
    case 'flood':
      return _('The page was closed because it sent too much.');
    case 'crashed':
      return _('The page ended unexpectedly.');
    case 'closed':
    case 'stopped':
      return null;
  }
}
