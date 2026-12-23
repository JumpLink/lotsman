/** `lotsman status [--json]` — what is running, the last run of each task, the open questions (ADR 0007 §9). */

import { _, fmt } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import { memoryText, scopesWork, type LotsmanPaths } from '@lotsman/core';

import type { ListenPaths } from '../../core/paths.ts';
import { sessionScopeSettings } from '../../core/session-scopes.ts';
import { out, pickArgv } from './output.ts';
import { statusView } from './task-commands.ts';

/** What one session and all of them may use (ADR 0047), or `null` where agents run without a limit. */
function sessionLimits(): { readonly sessionBytes: number; readonly allBytes: number } | null {
  const settings = sessionScopeSettings();
  if (!settings || !scopesWork(settings)) return null;
  return { sessionBytes: settings.limits.session.memoryMax, allBytes: settings.limits.all.memoryMax };
}

const command = (_paths: LotsmanPaths, listen: ListenPaths): CommandModule => ({
  command: 'status',
  describe: _('show running tasks, recent runs and open questions'),
  builder: (yargs) =>
    yargs.option('json', { type: 'boolean', describe: _('print the status as JSON') }).strict(),
  handler: (argv) => {
    const { report, text } = statusView(listen);
    const limits = sessionLimits();
    if (pickArgv<boolean>(argv as Record<string, unknown>, 'json') === true) {
      out(JSON.stringify({ ...report, sessionLimits: limits }, null, 2));
      return;
    }
    out(text);
    out('');
    out(
      limits
        ? fmt(_('Memory limit: {session} per session, {all} for all sessions together'), {
            session: memoryText(limits.sessionBytes),
            all: memoryText(limits.allBytes),
          })
        : _('Memory limit: none, sessions run without their own group here'),
    );
  },
});

export const statusCommand = command;
