/**
 * What the window says about a device that is short of memory (ADR 0050): one line, and what was done about it.
 * A stopped session says so itself, in its chat.
 */

import { STAGE, type MemoryWatchState } from '@lotsman/core';

import { _, fmt, _n } from '../i18n.ts';

/** The banner's text, or `null` for none. Three lines at 360 px at most: `Adw.Banner` cuts what is longer. */
export function memoryNotice(state: MemoryWatchState): string | null {
  if (state.stage === STAGE.fine) return null;
  if (state.elsewhere) return _('Memory is low, but Lotsman uses little of it. Close another program.');
  if (state.idleEnded > 0)
    return fmt(
      _n(
        'Memory is low. {count} idle agent was ended; your next message starts it again.',
        'Memory is low. {count} idle agents were ended; your next message starts them again.',
        state.idleEnded,
      ),
      { count: String(state.idleEnded) },
    );
  return _('Memory is low. Agents start no new sessions for now.');
}

/** The states `LOTSMAN_APP_MEMORY` shows, for a look at the banner on a device that has enough; else `null`. */
export function stagedMemory(name: string | undefined): MemoryWatchState | null {
  if (name === 'tight') return { stage: STAGE.tight, idleEnded: 0, elsewhere: false };
  if (name === 'idle') return { stage: STAGE.veryTight, idleEnded: 2, elsewhere: false };
  if (name === 'elsewhere') return { stage: STAGE.veryTight, idleEnded: 0, elsewhere: true };
  return null;
}
