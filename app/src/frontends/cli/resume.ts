/**
 * `lotsman resume <id> [prompt…]` — put a stored session back in front of its agent.
 *
 * How it is put back is the agent's decision, negotiated at the handshake, not ours: `session/load`
 * when the agent offers it (the history is replayed), `session/resume` when it does not (the
 * history is not), and a clear error when it offers neither. The session record remembers which of
 * the two was used when the session was opened, and this command says so when the agent's answer
 * has changed since — "resumed, but this time without the history" is exactly the kind of thing
 * somebody needs told rather than left to discover.
 */

import { _, fmt } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import {
  applyWanted,
  installInterruptHandler,
  openAgent,
  reportedIn,
  sessionMeta,
  runTurn,
  subagentReadOnly,
  toTranscript,
  unofferedSentence,
  withAuthHint,
  type LotsmanPaths,
  folderGone,
  folderNote,
  missingFolderText,
} from '@lotsman/core';
import {
  cleanFolderNews,
  createSessionStore,
  isAgentChild,
  withFolder,
  withReported,
} from '@lotsman/session';
import type { TranscriptEntry } from '@lotsman/session';

import { FolderKeeper } from '../../core/folder-keeper.ts';
import { serversWithoutWindow } from '../../core/listen-mcp.ts';
import { mcpHoldFor, mcpSwitches } from '../../core/mcp-switches.ts';
import { OwnFolders } from '../../core/own-folders.ts';
import { mcpServersFor } from '../../core/own-mcp.ts';
import { ownFoldersRoot } from '../../core/paths.ts';
import { agentForRecorded } from './choose.ts';
import { commandGate } from './gate.ts';
import { err, out, pickArgv, showUpdate } from './output.ts';
import { processTerminal } from './terminal.ts';

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'resume <id> [prompt..]',
  describe: _('reattach a recorded session and optionally run one prompt turn'),
  builder: (yargs) =>
    yargs
      .positional('id', { type: 'string', describe: _('the session id from `lotsman sessions`') })
      .positional('prompt', {
        type: 'string',
        array: true,
        describe: _('the prompt; omit it to reattach and stop'),
      })
      .option('agent', {
        type: 'string',
        describe: _("must match the session's agent; the session's own agent is used when omitted"),
      })
      .option('deny-all', { type: 'boolean', describe: _('refuse every tool call without asking') })
      .option('quiet', { type: 'boolean', describe: _("do not echo the agent's log lines") })
      .strict(),
  handler: async (argv) => {
    const raw = argv as Record<string, unknown>;
    const id = pickArgv<string>(raw, 'id') ?? '';
    const agentId = pickArgv<string>(raw, 'agent');
    const prompt = pickArgv<string[]>(raw, 'prompt') ?? [];
    const denyAll = pickArgv<boolean>(raw, 'deny-all', 'denyAll') === true;
    const quiet = pickArgv<boolean>(raw, 'quiet') === true;
    const text = prompt.join(' ').trim();

    const store = createSessionStore(paths.sessionsFile);
    const record = store.get(id);
    if (!record) {
      err(fmt(_('no session with id {id} — `lotsman sessions` lists what lotsman has'), { id }));
      process.exitCode = 1;
      return;
    }
    if (record.supervised) {
      // What holds such a session to asking (its agent's mode, its servers, its gate) lives in the window's
      // controller. A second copy of it here would be one that can be forgotten.
      err(_('Lotsman may have started this session by itself, so it goes on only in the window.'));
      process.exitCode = 1;
      return;
    }
    if (agentId !== undefined && record.agent !== agentId) {
      // A session is a conversation with *an* agent. Handing an opencode session id to a different
      // launcher is a guess about somebody's history, so it is refused with the way out.
      err(
        `session ${id} belongs to agent "${record.agent}", not "${agentId}". ` +
          `Re-run with --agent ${record.agent}.`,
      );
      process.exitCode = 1;
      return;
    }
    if (isAgentChild(record)) {
      err(subagentReadOnly());
      process.exitCode = 1;
      return;
    }
    if (folderGone(record.cwd)) {
      const log = (line: string): void => err(line);
      const keeper = new FolderKeeper({ folders: new OwnFolders({ root: ownFoldersRoot(), log }), log });
      err(
        keeper.saved(record.cwd)
          ? _(
              'The folder of this session was saved and removed. Open the chat in the window to bring it back.',
            )
          : missingFolderText(record.cwd),
      );
      process.exitCode = 1;
      return;
    }
    const resolved = agentForRecorded(paths, record.agent, record.agentSource, record.agentAccount);
    if (!resolved) return;
    const launcher = resolved.command;
    const terminal = processTerminal();
    const at = () => new Date().toISOString();

    // Before the agent exists, for the same reason as in `start`: no window without a way out.
    let handle: Awaited<ReturnType<typeof openAgent>> | null = null;
    const interrupt = installInterruptHandler({
      onCancel: (sessionId) => {
        err('\n  cancelling — the agent will stop and report `cancelled`');
        handle?.client.cancel({ sessionId });
      },
    });

    const transcript: TranscriptEntry[] = [];
    try {
      // The servers: the ones on its record, minus what only a window can hand out (a key from the
      // keyring, a sign-in). A record without the field was opened before ADR 0052 and gets Lotsman's own.
      const on = record.mcp;
      const mcpServers =
        on === undefined
          ? mcpServersFor(paths.settingsFile)
          : serversWithoutWindow(paths.settingsFile).filter(({ name }) => on.includes(name));
      const names = mcpServers.map((server) => server.name);
      const hold = mcpHoldFor(mcpSwitches(paths.settingsFile), launcher, record.cwd, names, on ?? null);
      const agent = await openAgent({
        command: launcher,
        session: id,
        mcpHold: hold,
        gate: commandGate({ terminal, denyAll }),
        onLog: (line) => {
          if (!quiet) err(fmt(_('  [agent] {line}'), { line }));
        },
        onNotice: (message) => err(message),
        onSpawn: (close) => {
          interrupt.setClose(close);
          interrupt.update({ agentRunning: true, turnRunning: false, sessionId: id });
        },
      });
      handle = agent;
      agent.keepTmpFor?.(id);

      // The cwd comes from the record, not from the shell: a session's scope is part of what it
      // is, and resuming it from somewhere else would change what it can reach.
      const { configOptions } = await withAuthHint(`reattach ${id}`, () =>
        agent.client.reattach(id, {
          cwd: record.cwd,
          mcpServers,
          ...sessionMeta(launcher.id, { hold }),
        }),
      );
      const how: 'load' | 'resume' = agent.client.supportsLoadSession ? 'load' : 'resume';
      if (record.reattach && record.reattach !== how) {
        err(
          `  note: the agent ${how === 'load' ? 'loaded' : 'resumed'} this session; when it was ` +
            `opened it was ${record.reattach === 'load' ? 'loaded' : 'resumed'}. A resume does not ` +
            'replay the history.',
        );
      }
      err(`${agent.agentInfo} — ${how === 'load' ? 'loaded' : 'resumed'} ${id} in ${record.cwd}`);

      if (!text) return;

      // The model and effort picked in this session: a new process knows neither (ADR 0049).
      const put = await applyWanted(agent.client, id, configOptions ?? null, record.wanted ?? {});
      if (put.missed.length > 0) err(unofferedSentence(put.missed));
      if (put.options !== null) store.update(id, (now) => withReported(now, reportedIn(put.options)));

      transcript.push({ kind: 'user', text, at: at(), sessionId: id });
      interrupt.update({ agentRunning: true, turnRunning: true, sessionId: id });
      // Its folder was gone and is there again: the agent hears it with the first message (ADR 0045).
      const news = text.startsWith('/') ? null : cleanFolderNews(record.folderNews);
      if (news !== null) store.update(id, (now) => withFolder(now, now.cwd, null));
      const { stopReason } = await runTurn(agent.client, {
        sessionId: id,
        text: news === null ? text : `${folderNote(record.cwd, news)}\n\n${text}`,
        onUpdate: (notification) => {
          transcript.push(...toTranscript(notification, at()));
          showUpdate(notification, (chunk) => out(chunk));
        },
      });

      // `store.append`, not a hand-rolled spread: it is what sets `updatedAt` from the last entry
      // and what runs the scope-canary on the way out. Re-implementing it here meant `resume` and
      // `start` could disagree about what a transcript write does.
      store.append(id, transcript);
      out();
      err(fmt(_('— {stopReason} —'), { stopReason }));
    } finally {
      interrupt.dispose();
      handle?.close();
      terminal.close();
    }
  },
});

export const resumeCommand = command;
