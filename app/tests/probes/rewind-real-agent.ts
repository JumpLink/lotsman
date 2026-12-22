/**
 * Rewind against the real `claude-agent-acp` (ADR 0044): `AgentSession` over a store in a temp directory.
 * Costs a few short turns on the cheapest model of the person's own login; deletes the session at the end
 * (Claude Code's own transcript file stays, see docs/dev-fixtures.md).
 *
 *   gjsify build tests/probes/rewind-real-agent.ts --app gjs --outfile dist/rewind-real.gjs.mjs
 *   gjsify run dist/rewind-real.gjs.mjs
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AcpClient } from '@lotsman/acp';
import { AgentSession, openAgent, projectConfigOptions, transcriptHistory } from '@lotsman/core';
import { createSessionStore } from '@lotsman/session';

const dir = mkdtempSync(join(tmpdir(), 'lotsman-rewind-real-'));
const store = createSessionStore(join(dir, 'sessions.json'));
let client: AcpClient | null = null;
let id = '';
let failed = false;

function check(what: string, ok: boolean, seen: unknown): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${JSON.stringify(seen)}`);
  if (!ok) failed = true;
}

const session = new AgentSession({
  command: { id: 'claude', title: 'Claude', program: 'claude-agent-acp', args: [] },
  events: {
    onSnapshot: () => {},
    onEntries: () => {},
    onPermission: async (question) =>
      question.view.options.find((o) => o.kind === 'allow_once')?.optionId ?? null,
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
  // What a fallback does: the model moves without the person picking it.
  await client!.setConfigOption({ sessionId: id, configId: 'model', value: second! });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const running = session.prompt('Run the bash command `sleep 45` in the foreground, then reply: done');
  await new Promise((resolve) => setTimeout(resolve, 9000));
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
  check('the model of the message is back', result.model === first, [result.model, second]);
  check('the record is cut', !texts().includes('BETA') && texts().includes('ALPHA'), texts().slice(0, 80));
  await session.prompt('What is the word? Reply with the word only.');
  check('the agent forgot the dropped turns', /ALPHA/.test(answer()) && !/BETA/.test(answer()), answer());
} finally {
  if (client !== null && id !== '')
    await (client as AcpClient).deleteSession({ sessionId: id }).catch(() => {});
  await session.shutdown();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? 'FAILED' : 'all good');
process.exit(failed ? 1 : 0);
