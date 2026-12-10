/**
 * The session tools against the real stand-in agent, on two launchers (ADR 0021 stage 2).
 *
 * The unit test (`tests/unit/mcp/session-tools.test.ts`) runs the same path against an in-process
 * fixture. This one starts real subprocesses: the main session's launcher is `stand-in`, the child's is
 * `stand-in-b`, the same script under another id and session id, so the child goes through
 * `resolveAgent` to a second launcher over real stdio, the cross-provider path. The tools are the real
 * ones from `lotsman mcp`, talking to the desk through a real control inbox in a temp directory.
 *
 * Exits 1 on the first broken step. No GUI, no headless session needed. Run from the repository root:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/session-tools.ts --app gjs --outfile /tmp/session-tools.gjs.mjs
 * ./node_modules/.bin/gjsify run /tmp/session-tools.gjs.mjs
 * ```
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { standInCommand, type AgentCommand } from '@lotsman/core';

import { controlInbox } from '../../src/core/control-inbox.ts';
import { SessionDesk } from '../../src/core/session-desk.ts';
import {
  lotsmanTools,
  TOOL_SESSION_READ,
  TOOL_SESSION_SEND,
  TOOL_SESSION_START,
  TOOL_SESSION_STOP,
  TOOL_SESSIONS_LIST,
} from '../../src/frontends/cli/tools.ts';
import { TestSessionHost } from '../support/session-host.ts';

const TOKEN = 'synthetic-probe-token';
const quick = { LOTSMAN_STANDIN_DELAY_MS: '0' };
// The bundle lives in /tmp, where the default path next to the module points nowhere: name the
// script from the repository root the probe is run in, or from LOTSMAN_STANDIN_AGENT.
const SCRIPT = process.env['LOTSMAN_STANDIN_AGENT']?.trim() || resolve('scripts/stand-in-agent.mjs');
const MAIN: AgentCommand = { ...standInCommand(SCRIPT), env: { ...quick } };
const CHILD: AgentCommand = {
  ...standInCommand(SCRIPT),
  id: 'stand-in-b',
  title: 'Stand-in, second launcher',
  // It reports a model row, so a model asked for by its display name can be seen applied.
  env: { ...quick, LOTSMAN_STANDIN_SESSION_ID: 'ses_standin_b_0001', LOTSMAN_STANDIN_CONFIG: '1' },
};

function check(what: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
  if (!ok) throw new Error(what);
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-session-tools-'));
  const root = mkdtempSync(join(tmpdir(), 'lotsman-root-'));
  const host = new TestSessionHost({
    launchers: { 'stand-in': MAIN, 'stand-in-b': CHILD },
    defaultCwd: root,
    mainModel: 'paid-model',
    dataTier: () => 'public',
  });
  const desk = new SessionDesk({
    host,
    token: TOKEN,
    limits: { roots: [root], maxChildren: 1, askBeforeStart: false },
  });
  host.desk = desk;
  const inbox = controlInbox(dir);
  const pump = async (): Promise<void> => {
    for (const request of inbox.take()) inbox.respond(request.id, await desk.handle(request));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const listen = {
    stateDir: dir,
    usersFile: '',
    profilesFile: '',
    tasksFile: '',
    tasksDir: join(dir, 'tasks'),
  };
  const tools = lotsmanTools(listen, undefined, inbox, { maxPolls: 500, sleep: pump }, TOKEN);
  const tool = (name: string) => tools.find((candidate) => candidate.name === name)!;
  let id = '';
  let other = '';
  try {
    const started = await tool(TOOL_SESSION_START).run({
      settings: { agent: 'stand-in-b', cwd: root, mode: 'manual', model: 'MODEL-001' },
      prompt: 'Probe the second launcher.',
    });
    id = String(started.data?.['id']);
    check('start answers started', started.data?.['status'] === 'started', started.text);
    check('the child ran on the second launcher', host.opened.map((c) => c.id).join() === 'stand-in-b');
    check("the child has the second launcher's session id", id === 'ses_standin_b_0001', id);

    const model = host.child(id)?.configOptions?.find((option) => option.category === 'model');
    check(
      'the model asked for by name is applied by its id',
      model?.currentValue === 'openrouter/vendor/model-001',
      String(model?.currentValue),
    );

    await host.settle(id);
    const notice = desk.takeNotices();
    check('one finished notice', notice === 'Session Probe the second launcher.: finished.', String(notice));

    // The first child is idle now, and only running or waiting children count against the limit.
    const second = await tool(TOOL_SESSION_START).run({
      settings: { agent: 'stand-in', cwd: root, mode: 'manual' },
      prompt: 'An idle child does not count.',
    });
    other = String(second.data?.['id']);
    check(
      'a second child starts while the first is idle',
      second.data?.['status'] === 'started',
      second.text,
    );
    await host.settle(other);
    desk.takeNotices();

    const listed = await tool(TOOL_SESSIONS_LIST).run({});
    check('the list says it is held', listed.text.includes(`${id}  idle  stand-in-b  held`), listed.text);

    const read = await tool(TOOL_SESSION_READ).run({ id });
    check(
      'read returns the latest answer',
      String(read.data?.['answer'] ?? '').length > 0,
      read.text.split('\n')[0],
    );

    const sent = await tool(TOOL_SESSION_SEND).run({ id, message: 'Once more.' });
    check('send is sent', sent.data?.['status'] === 'sent', sent.text);
    await host.settle(id);
    check('its end is a notice', desk.takeNotices() !== null);

    const ended = await tool(TOOL_SESSION_STOP).run({ id, end: true });
    check('stop with end ends it', ended.data?.['status'] === 'ended', ended.text);
    check('its agent is shut down', host.child(id) === undefined);
  } finally {
    if (host.child(id)) await host.end(id);
    if (host.child(other)) await host.end(other);
    rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  await main();
  console.log('session tools probe: all steps passed');
  process.exit(0);
} catch (error) {
  console.error(`session tools probe failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
