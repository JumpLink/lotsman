/**
 * The words of "End Agent and Its Background Work": what stops, by name, and what stays. Pure.
 */
import { _, fmt } from '../i18n.ts';

import type { ResetConfirmation } from './session-reset.ts';

const NAMED = 3;

export function endAgentConfirmation(tasks: readonly string[]): ResetConfirmation {
  const names = tasks.slice(0, NAMED).map((title) => fmt(_('“{title}”'), { title }));
  if (tasks.length > NAMED) names.push(_('and more'));
  return {
    heading: _('End the Agent?'),
    body: [
      fmt(_('This stops what it runs in the background: {tasks}.'), { tasks: names.join(', ') }),
      _('The conversation stays. Your next message starts the agent again.'),
    ].join(' '),
    confirm: _('End Agent'),
    cancel: _('Cancel'),
  };
}
