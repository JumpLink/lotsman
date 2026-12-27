/**
 * Rewind against the real `claude-agent-acp` (ADR 0044): `AgentSession` over a store in a temp directory.
 * Costs a few short turns on the cheapest model of the person's own login; deletes the session at the end
 * (Claude Code's own transcript file stays, see docs/dev-fixtures.md).
 *
 *   gjsify build tests/probes/rewind-real-agent.ts --app gjs --outfile dist/rewind-real.gjs.mjs
 *   gjsify run dist/rewind-real.gjs.mjs
 */

import '../support/run-folder.ts';

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AcpClient } from '@lotsman/acp';
import { AgentSession, openAgent, projectConfigOptions, transcriptHistory } from '@lotsman/core';
import { createSessionStore, newSession } from '@lotsman/session';

import { defaultStateRoots, fileAgentState, readAgentState } from '../../src/core/agent-state-files.ts';

const dir = mkdtempSync(join(tmpdir(), 'lotsman-rewind-real-'));
const store = createSessionStore(join(dir, 'sessions.json'));
let client: AcpClient | null = null;
let id = '';
let failed = false;
let asking = false;
let moved = '';

function check(what: string, ok: boolean, seen: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${JSON.stringify(seen)}`);
  if (!ok) failed = true;
}

const newChat = (): AgentSession =>
  new AgentSession({
    command: { id: 'claude', title: 'Claude', program: 'claude-agent-acp', args: [] },
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onNotice: (message) => {
        if (!message.startsWith('[agent]')) console.log(`notice ${message.slice(0, 300)}`);
      },
      // Unanswered once `asking` is set, like a card nobody has looked at yet.
      onPermission: (question) =>
        asking
          ? new Promise(() => {})
          : Promise.resolve(question.view.options.find((o) => o.kind === 'allow_once')?.optionId ?? null),
      onConversation: (record) => (id = record.id),
    },
    append: (sessionId, entries) => void store.append(sessionId, entries),
    create: (record) => void store.create(record),
    history: transcriptHistory(store),
    open: async (options) => {
      const handle = await openAgent(options);
      client = handle.client;
      return handle;
    },
  });
let session = newChat();
const texts = (): string => (store.get(id)?.turns ?? []).map((turn) => turn.text).join('|');
/** What the agent said to the last message. */
const answer = (): string => {
  const said: string[] = [];
  for (const turn of store.get(id)?.turns ?? []) {
    if (turn.kind === 'user') said.length = 0;
    else if (turn.kind === 'agent') said.push(turn.text);
  }
  return said.join('');
};

try {
  session.startConversation(dir);
  await session.prompt('The word is ALPHA. Reply only: ok');
  const control = projectConfigOptions(session.configOptions).find((option) => option.category === 'model');
  const models = control?.kind === 'select' ? control.values.map((option) => option.value) : [];
  const first = models.find((value) => /haiku/i.test(value));
  const second = models.find((value) => /sonnet/i.test(value));
  await session.setConfigOption('model', first!);
  await session.prompt('The word is BETA. Reply only: ok');
  const running = session.prompt('Run the bash command `sleep 45` in the foreground, then reply: done');
  await new Promise((resolve) => setTimeout(resolve, 7000));
  // A change nobody announced to this client, like a pick in another window. (A real fallback cannot be
  // provoked here; it comes as a `config_option_update` and is tested with the fixture agent.)
  await client!.setConfigOption({ sessionId: id, configId: 'model', value: second! });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  check('a turn is running', session.turnRunning, session.turnRunning);
  const points = session.rewindPoints();
  check(
    'both later messages are offered',
    points.length === 2,
    points.map((point) => point.text.slice(0, 20)),
  );
  const result = await session.rewind(points[0]!.cursorId);
  await running;
  check('the turn was stopped', !session.turnRunning, session.turnRunning);
  check('an unexplained model is left alone', result.model === second, [result.model, second]);
  check('the record is cut', !texts().includes('BETA') && texts().includes('ALPHA'), texts().slice(0, 80));
  await session.prompt('What is the word? Reply with the word only.');
  check('the agent forgot the dropped turns', /ALPHA/.test(answer()) && !/BETA/.test(answer()), answer());

  // A rewind with a permission question open, and then the take-over of ADR 0040 while the cut is pending.
  await session.prompt('The word is GAMMA. Reply only: ok');
  await client!.setMode({ sessionId: id, modeId: 'default' });
  asking = true;
  const waiting = session.prompt('Run the bash command `mkfifo synthetic-pipe`, then reply: done');
  for (let i = 0; i < 200 && !session.permissionWaiting; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 100));
  check('a question is open', session.permissionWaiting, session.permissionWaiting);
  const gamma = session.rewindPoints().find((point) => point.text.includes('GAMMA'));
  await session.rewind(gamma!.cursorId);
  await waiting;
  check(
    'the question went with its turn',
    !session.permissionWaiting,
    existsSync(join(dir, 'synthetic-pipe')),
  );
  const state = await readAgentState('claude', dir, id);
  const text = state.ok ? state.text : '';
  check(
    'the dropped turns stay here',
    /ALPHA/.test(text) && !/BETA|sleep 45|GAMMA|synthetic-pipe/.test(text),
    text.length,
  );
  await session.shutdown();
  // The other device: only the exported file, in another folder, and no rewind.json beside it.
  const root = join(defaultStateRoots().claude, dir.replace(/[^A-Za-z0-9]/g, '-'));
  rmSync(join(root, `${id}.jsonl`), { force: true });
  rmSync(join(root, id), { recursive: true, force: true });
  moved = mkdtempSync(join(tmpdir(), 'lotsman-rewind-real-'));
  const filed = fileAgentState('claude', text, moved, id);
  check('the file is there', filed.ok, filed.ok);
  store.remove(id);
  store.create(newSession({ id, agent: 'claude', cwd: moved, at: new Date().toISOString() }));
  session = newChat();
  session.bind({ id, cwd: moved });
  asking = false;
  await session.prompt('What is the word? Reply with the word only.');
  check(
    'the other device knows only what was kept',
    /ALPHA/.test(answer()) && !/BETA|GAMMA/.test(answer()),
    answer(),
  );
} finally {
  if (client !== null && id !== '')
    await (client as AcpClient).deleteSession({ sessionId: id }).catch(() => {});
  await session.shutdown();
  rmSync(dir, { recursive: true, force: true });
  if (moved !== '') rmSync(moved, { recursive: true, force: true });
}
console.log(failed ? 'FAILED' : 'all good');
process.exit(failed ? 1 : 0);
