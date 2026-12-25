/**
 * `lotsman cancel <id>` — ask the agent to stop a turn.
 *
 * A cancellation needs a *live* session: `session/cancel` is a notification to an agent process
 * that is mid-turn, and there is no queue to put it in. So this command starts the agent, finds
 * out whether it can even reattach the session, and says so plainly if it cannot — instead of
 * writing a cheerful "cancelled" for a turn that is still running somewhere.
 *
 * Ctrl-C inside `lotsman start` and `lotsman resume` does the same thing without a second process.
 * This command exists for the case where the first terminal is gone.
 */

import { _, fmt } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import { onlyTheList, openAgent, sessionMeta, subagentNoStop, type LotsmanPaths } from '@lotsman/core';
import { createSessionStore, isAgentChild } from '@lotsman/session';

import { agentForRecorded } from './choose.ts';
import { silentGate } from './gate.ts';
import { err, out, pickArgv } from './output.ts';

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'cancel <id>',
  describe: _('send session/cancel for a session (Ctrl-C does the same inside a running turn)'),
  builder: (yargs) =>
    yargs
      .positional('id', { type: 'string', describe: _('the session id to cancel') })
      .option('agent', { type: 'string', describe: _('the agent that owns the session') })
      .option('quiet', { type: 'boolean', describe: _("do not echo the agent's log lines") })
      .strict(),
  handler: async (argv) => {
    const raw = argv as Record<string, unknown>;
    const id = pickArgv<string>(raw, 'id') ?? '';
    const quiet = pickArgv<boolean>(raw, 'quiet') === true;

    const store = createSessionStore(paths.sessionsFile);
    const record = store.get(id);
    const agentId = pickArgv<string>(raw, 'agent') ?? record?.agent;
    if (!agentId) {
      err(
        fmt(_('no session with id {id} and no --agent — `lotsman sessions` lists what Lotsman has'), { id }),
      );
      process.exitCode = 1;
      return;
    }
    if (record && pickArgv<string>(raw, 'agent') && record.agent !== pickArgv<string>(raw, 'agent')) {
      err(
        fmt(_('session {id} belongs to agent "{agent}", not "{agentId}"'), {
          id,
          agent: record.agent,
          agentId,
        }),
      );
      process.exitCode = 1;
      return;
    }

    if (record && isAgentChild(record)) {
      err(subagentNoStop());
      process.exitCode = 1;
      return;
    }

    const resolved = agentForRecorded(paths, agentId, record?.agentSource, record?.agentAccount);
    if (!resolved) return;
    const launcher = resolved.command;
    // It only asks for the stop: no server is needed, the agent's own ones neither.
    const hold = record ? onlyTheList(launcher, record.cwd) : undefined;
    const handle = await openAgent({
      command: launcher,
      ...(hold ? { mcpHold: hold } : {}),
      gate: silentGate(),
      onLog: (line) => {
        if (!quiet) err(fmt(_('  [agent] {line}'), { line }));
      },
      onNotice: (message) => err(message),
    });
    try {
      // Reattaching first is what proves the agent knows the session. An agent that cannot
      // reattach it cannot have a turn running in it, and pretending otherwise would be a lie the
      // user acts on.
      if (record) {
        await handle.client.reattach(id, {
          cwd: record.cwd,
          mcpServers: [],
          ...sessionMeta(launcher.id, { hold }),
        });
      }
      handle.client.cancel({ sessionId: id });
      out(fmt(_('session/cancel sent for {id}'), { id }));
      err(
        'A cancel is a request: the agent stops, flushes what it has, and answers the turn with ' +
          '`cancelled`. Nothing is written to the record here — the transcript is written by ' +
          'whichever command was running the turn.',
      );
    } finally {
      handle.close();
    }
  },
});

export const cancelCommand = command;
