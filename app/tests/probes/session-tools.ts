/**
 * The session tools against the real stand-in agent, on two launchers (ADR 0021 stage 2), and a session
 * started over (ADR 0029).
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

import '../support/run-folder.ts';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { standInCommand, type AgentCommand } from '@lotsman/core';

import { controlInbox } from '../../src/core/control-inbox.ts';
import { SessionDesk } from '../../src/core/session-desk.ts';
import {
  lotsmanTools,
  TOOL_SESSION_READ,
  TOOL_SESSION_RESET,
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

// A session started over is a second process of the same launcher: each has to name its session itself.
const FRESH: AgentCommand = {
  ...standInCommand(SCRIPT),
  id: 'stand-in-c',
  title: 'Stand-in, one id per process',
  env: { ...quick, LOTSMAN_STANDIN_UNIQUE_ID: '1' },
};

function check(what: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
  if (!ok) throw new Error(what);
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-session-tools-'));
  const root = mkdtempSync(join(tmpdir(), 'lotsman-root-'));
  const host = new TestSessionHost({
    launchers: { 'stand-in': MAIN, 'stand-in-b': CHILD, 'stand-in-c': FRESH },
    defaultCwd: root,
    mainModel: 'paid-model',
    dataTier: () => 'public',
  });
  let mainId: string | null = null;
  const desk = new SessionDesk({
    host,
    token: TOKEN,
    mainId: () => mainId,
    mint: () => 'synthetic-session-token',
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
  // What a tool says, also when it refuses: a refusal is thrown, as `lotsman mcp` answers it with `isError`.
  const said = async (name: string, args: Record<string, unknown>): Promise<string> => {
    try {
      return (await tool(name).run(args)).text;
    } catch (error) {
      return String(error);
    }
  };
  let id = '';
  let other = '';
  let third = '';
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

    // Starting over (ADR 0029). A child asks for itself with its own token; the turn that asked ends
    // first, then its agent is shut down and a fresh one takes its place.
    const begun = await tool(TOOL_SESSION_START).run({
      settings: { agent: 'stand-in-c', cwd: root, mode: 'manual' },
      prompt: 'A topic to leave behind.',
    });
    const old = String(begun.data?.['id']);
    third = old;
    await host.settle(old);
    desk.takeNotices();
    const own = lotsmanTools(
      listen,
      undefined,
      inbox,
      { maxPolls: 500, sleep: pump },
      desk.issue(() => third),
    );
    const asked = await own
      .find((candidate) => candidate.name === TOOL_SESSION_RESET)!
      .run({ note: 'Nothing is held.' });
    check('reset answers requested', asked.data?.['status'] === 'requested', asked.text);
    check('the old agent still runs until the turn has ended', host.child(old) !== undefined);
    third = (await host.startOver('A new topic.')) ?? '';
    check('a fresh session took its place', third !== '' && third !== old, third);
    check("the old conversation's agent is shut down", host.child(old) === undefined);
    const ids = host.records().map((record) => record.id);
    check('both conversations are in the store', ids.includes(old) && ids.includes(third), ids.join());
    const first = host.records().find((record) => record.id === third)?.turns[0];
    check(
      'the note is in front of the first message',
      first?.kind === 'user' &&
        first.text.includes('Nothing is held.') &&
        first.text.endsWith('A new topic.'),
    );
    check('the fresh session is on the same launcher', host.opened.at(-1)?.id === 'stand-in-c');
    check('its holder holds the fresh one, not the old', desk.holds(third) && !desk.holds(old));
    await host.settle(third);
    const moved = String(desk.takeNotices());
    check(
      'the holder is told the new id, and that it finished',
      moved.includes(`${old} is now ${third}`) && moved.includes(': finished.'),
      moved,
    );
    const again = await tool(TOOL_SESSION_SEND).run({ id: third, message: 'Still there?' });
    check('the holder reaches the fresh session', again.data?.['status'] === 'sent', again.text);
    await host.settle(third);
    desk.takeNotices();
    const gone = await said(TOOL_SESSION_SEND, { id: old, message: 'Gone.' });
    check('the old id reaches nothing', gone.includes('not held by you'), gone);

    // The main session: it names no id, the request is filed for the pinned one, and what it holds
    // stays held when the pin has moved to the fresh session.
    const unpinned = await said(TOOL_SESSION_RESET, {});
    check('a main session without a conversation has nothing to start over', unpinned.includes('no id yet'));
    mainId = 'ses_probe_main_1';
    const main = await tool(TOOL_SESSION_RESET).run({ note: 'One session is held.' });
    check('the main session asks for itself', main.data?.['id'] === 'ses_probe_main_1', main.text);
    check('its reset is filed with the note', host.resets.at(-1)?.note === 'One session is held.');
    mainId = 'ses_probe_main_2';
    desk.moved('ses_probe_main_1', 'ses_probe_main_2');
    const after = await tool(TOOL_SESSIONS_LIST).run({});
    check(
      'the fresh main session still holds its sessions',
      after.text.includes(`${third}  idle  stand-in-c  held`),
      after.text,
    );

    const ended = await tool(TOOL_SESSION_STOP).run({ id, end: true });
    check('stop with end ends it', ended.data?.['status'] === 'ended', ended.text);
    check('its agent is shut down', host.child(id) === undefined);
  } finally {
    if (host.child(id)) await host.end(id);
    if (host.child(other)) await host.end(other);
    if (host.child(third)) await host.end(third);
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
