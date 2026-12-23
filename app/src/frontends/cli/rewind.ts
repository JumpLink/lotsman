/**
 * `lotsman rewind <id> [--to <n>]` — go back to a message of a stored session (ADR 0044).
 *
 * Hidden from `--help`: it is how the mechanism is driven without the transcript's menu. Without `--to`
 * it lists the messages the agent can go back to and changes nothing. It runs the same `AgentSession` as
 * the window, so what it shows is what the window does.
 *
 * Refused for a session the window or `lotsman listen` may have open: that agent process holds the
 * conversation in memory and would go on from the messages dropped here.
 */

import type { CommandModule } from 'yargs';

import { AgentSession, subagentReadOnly, transcriptHistory, type LotsmanPaths } from '@lotsman/core';
import { createSessionStore, isAgentChild } from '@lotsman/session';

import { listenPaths } from '../../core/paths.ts';
import { sessionHeldElsewhere } from '../../core/session-host.ts';
import { agentForRecorded } from './choose.ts';
import { err, out, pickArgv } from './output.ts';

const SHOWN = 60;

const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > SHOWN ? `${line.slice(0, SHOWN)}…` : line;
};

export const rewindCommand = (paths: LotsmanPaths): CommandModule => ({
  command: 'rewind <id>',
  describe: false,
  builder: (yargs) => yargs.positional('id', { type: 'string' }).option('to', { type: 'number' }).strict(),
  handler: async (argv) => {
    const raw = argv as Record<string, unknown>;
    const id = pickArgv<string>(raw, 'id') ?? '';
    const to = pickArgv<number>(raw, 'to');
    const store = createSessionStore(paths.sessionsFile);
    const record = store.get(id);
    if (!record) {
      err(`no session with id ${id}`);
      process.exitCode = 1;
      return;
    }
    if (to !== undefined && (await sessionHeldElsewhere(listenPaths().stateDir, id))) {
      err('a running Lotsman may have this session open; close the window (or stop `lotsman listen`) first');
      process.exitCode = 1;
      return;
    }
    if (isAgentChild(record)) {
      err(subagentReadOnly());
      process.exitCode = 1;
      return;
    }
    const resolved = agentForRecorded(paths, record.agent, record.agentSource, record.agentAccount);
    if (!resolved) return;
    const session = new AgentSession({
      command: resolved.command,
      events: {
        onSnapshot: () => {},
        onEntries: () => {},
        onNotice: (message) => {
          // The adapter's own log is long and says nothing about the rewind.
          if (!message.startsWith('[agent]')) err(message);
        },
      },
      append: (sessionId, entries) => void store.append(sessionId, entries),
      history: transcriptHistory(store),
    });
    session.bind({ id: record.id, cwd: record.cwd });
    try {
      const points = await session.prepareRewind();
      if (to === undefined) {
        points.forEach((point, at) =>
          out(`${at + 1}\t${point.at}\t${point.model ?? '-'}\t${oneLine(point.text)}`),
        );
        if (points.length === 0) err('the agent offers no message of this session to go back to');
        return;
      }
      const point = points[to - 1];
      if (!point) {
        err(`no message ${to}; without --to the command lists them`);
        process.exitCode = 1;
        return;
      }
      const result = await session.rewind(point.cursorId);
      out(`went back to before "${oneLine(point.text)}": ${point.prompts} message(s) dropped`);
      if (result.model !== null) out(`model: ${result.model}`);
      if (result.modelNotRestored) err(`the model ${point.model} could not be selected again`);
    } finally {
      await session.shutdown();
    }
  },
});
