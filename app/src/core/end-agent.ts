/**
 * The words of "End Agent and Its Background Work": what stops, by name, and what stays; and the end of a
 * session that another process hosts. Pure.
 */
import { _, fmt } from '../i18n.ts';

import type { ResetConfirmation } from './session-reset.ts';

const NAMED = 3;

/** The sentence that names what stops with the agent; `NAMED` at most. */
export function stopsInBackground(tasks: readonly string[]): string {
  const names = tasks.slice(0, NAMED).map((title) => fmt(_('“{title}”'), { title }));
  if (tasks.length > NAMED) names.push(_('and more'));
  return fmt(_('This stops what it runs in the background: {tasks}.'), { tasks: names.join(', ') });
}

/**
 * End session `id` on the host that runs it, over the link. A window's chat only watches such a session, and
 * the host keeps one alive whose agent still runs something in the background. One that is gone is ended.
 */
export async function endOnHost(
  call: (op: 'stop', args: { readonly id: string }) => Promise<unknown>,
  id: string,
): Promise<void> {
  try {
    await call('stop', { id });
  } catch (error) {
    if (!String(error).includes('is not live here')) throw error;
  }
}

export function endAgentConfirmation(tasks: readonly string[]): ResetConfirmation {
  return {
    heading: _('End the Agent?'),
    body: [
      stopsInBackground(tasks),
      _('The conversation stays. Your next message starts the agent again.'),
    ].join(' '),
    confirm: _('End Agent'),
    cancel: _('Cancel'),
  };
}
