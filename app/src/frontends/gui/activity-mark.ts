/** What a session does, as a row says it: a badge on its avatar and a word. In the list and on the main session's page. */

import Gtk from '@girs/gtk-4.0';

import { _ } from '../../i18n.ts';
import type { RowActivity } from './chat-pool.ts';
import { CSS } from './css.ts';

/** Read with the row, so the mark is never colour or motion alone (ADR 0015). */
export const activityLabel = (activity: RowActivity): string => {
  switch (activity) {
    case 'running':
      return _('Running');
    case 'waiting':
      return _('Waiting for you');
    case 'failed':
      return _('The last message was not answered');
    case 'background':
      return _('Working in the background');
    case 'queued':
      return _('Interrupted, goes on in a moment');
    case 'stuck':
      return _('Interrupted, not continued');
  }
};

/** The two places a row says its state in. */
export interface ActivityMark {
  readonly badge: Gtk.Label;
  readonly word: Gtk.Label;
}

/** The word below the title. Shorter than `activityLabel`, which is read out and is the tooltip. */
const activityWord = (activity: RowActivity): string => {
  switch (activity) {
    case 'running':
      return _('Working…');
    case 'waiting':
      return _('Waiting for you');
    case 'failed':
      return _('Not answered');
    case 'background':
      return _('In the background');
    case 'queued':
      return _('Goes on soon');
    case 'stuck':
      return _('Interrupted');
  }
};

/** What a badge says. A plain dot for the rest: only what asks for something needs a sign. */
const BADGE_SIGN: Partial<Record<RowActivity, string>> = { waiting: '?', failed: '!', stuck: '!' };

/**
 * The state of a row as a messenger shows it: a badge on the avatar and a word where "typing…" stands.
 * Hidden while idle. **Nothing in it turns**: a session works for minutes to hours, and whatever moves
 * meanwhile redraws the window at 60 frames a second (`taskIcon`). The title keeps its whole line.
 */
export function activityMark(): ActivityMark {
  const badge = new Gtk.Label({
    visible: false,
    // The row's description says it in words.
    accessibleRole: Gtk.AccessibleRole.PRESENTATION,
    halign: Gtk.Align.END,
    valign: Gtk.Align.END,
    cssClasses: [CSS.badge],
  });
  const word = new Gtk.Label({
    visible: false,
    xalign: 0,
    // Not ellipsized: in a narrow sidebar the folder gives way first, not this.
    cssClasses: ['caption', CSS.activity],
  });
  return { badge, word };
}

/** Draw a state into a mark from `activityMark`. `own`: it is the row's, not of a session beneath it. */
export function showActivity(
  { badge, word }: ActivityMark,
  activity: RowActivity | null,
  own: boolean,
): void {
  badge.visible = activity !== null;
  word.visible = activity !== null && own;
  if (activity === null) return;
  badge.label = BADGE_SIGN[activity] ?? '';
  badge.cssClasses = [CSS.badge, `is-${activity}`];
  badge.tooltipText = activityLabel(activity);
  word.label = activityWord(activity);
  word.cssClasses = ['caption', CSS.activity, `is-${activity}`];
}
