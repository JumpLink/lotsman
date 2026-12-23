/**
 * A chat that goes on with another account of Claude Code (ADR 0056), through the real controller, the real
 * file mover and the real `claude-agent-acp`. What counts is what reaches the model after each move. No login
 * and no cost: a throwaway HOME, two empty account folders, and a local stand-in for the model API.
 *
 * Run it with an empty environment, or the shell's own account gets in, and where only this computer can be
 * reached:
 *
 *   cd app && gjsify build tests/probes/change-account.ts --app node --outfile dist/change-account.mjs
 *   env -i PATH="$PATH" HOME="$(mktemp -d)" unshare -rn sh -c 'ip link set lo up && exec node dist/change-account.mjs'
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  AgentSession,
  agentCopies,
  boundSession,
  continueAfterLimit,
  onAccount,
  type AgentCommand,
} from '@lotsman/core';
import { appendTurns, withAccount, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

// @ts-expect-error a plain script, without types
import { fakeApi } from '../../../scripts/probes/mcp-bench.mjs';
import { accountMover, forgetSetAside, otherAccountsWith } from '../../src/core/account-state.ts';

const home = homedir();
if (process.env['CLAUDE_CONFIG_DIR'] !== undefined || existsSync(join(home, '.claude')))
  throw new Error('this HOME has an account: run it as the comment above says');

const work = join(home, 'work');
const second = join(home, 'second-account');
const settings = join(home, 'settings.json');
for (const dir of [work, second]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }));
writeFileSync(join(second, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true }));
const entry = { id: 'second', name: 'Second', folder: second };
writeFileSync(settings, JSON.stringify({ version: 1, agentAccounts: { claude: [entry] } }));

let bodies: string[] = [];
const api = await fakeApi([], (body: string) => bodies.push(body));
const { port: answers } = api.address() as { port: number };
// In front of it, so that the plan can be used up on demand, with the headers the provider sends then.
let usedUp = false;
const front = createServer((req, res) => {
  if (!usedUp || !req.url?.includes('/messages')) {
    const { method, headers, url } = req;
    const on = request({ port: answers, host: '127.0.0.1', path: url, method, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 500, answer.headers);
      answer.pipe(res);
    });
    req.pipe(on);
    return;
  }
  req.resume();
  const reset = String(Math.floor(Date.now() / 1000) + 7200);
  const limit = 'anthropic-ratelimit-unified';
  res.writeHead(429, {
    'content-type': 'application/json',
    'x-should-retry': 'false',
    [`${limit}-status`]: 'rejected',
    [`${limit}-reset`]: reset,
    [`${limit}-representative-claim`]: 'seven_day',
    [`${limit}-7d-status`]: 'rejected',
    [`${limit}-7d-reset`]: reset,
  });
  res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'used up' } }));
});
await new Promise<void>((done) => front.listen(0, '127.0.0.1', () => done()));
const { port } = front.address() as { port: number };
Object.assign(process.env, {
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  // Made up. A plan's limit is only told to a login with a plan.
  CLAUDE_CODE_OAUTH_TOKEN: 'synthetic',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
});
const command: AgentCommand = { id: 'claude', title: 'Claude', program: 'claude-agent-acp', args: [] };

let record: SessionRecord | null = null;
const lines: TranscriptEntry[] = [];
const open = () =>
  new AgentSession({
    command,
    source: 'host',
    events: { onSnapshot: () => {}, onEntries: () => {} },
    create: (made) => void (record = made),
    append: (_id, entries) => {
      lines.push(...entries);
      if (record) record = appendTurns(record, entries);
    },
    history: { read: () => record?.turns ?? [], cut: () => {} },
    resolveAgent: async (_id, _source, account) => ({
      agent: {
        command: account === undefined ? command : onAccount(command, entry, second),
        source: 'host',
        version: null,
        isolation: null,
      },
    }),
    toAccount: accountMover(settings),
    saveAccount: (_id, account) => void (record = withAccount(record!, account)),
  });

let failed = false;
const check = (what: string, ok: boolean, more = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${more ? ` — ${more}` : ''}`);
};
/** Say `text` and see which of the earlier words the model gets with it. */
const say = async (session: AgentSession, text: string): Promise<string> => {
  bodies = [];
  await session.prompt(text);
  await new Promise((done) => setTimeout(done, 300));
  return bodies.filter((body) => body.includes(text) && JSON.parse(body).tools?.length > 0).at(-1) ?? '';
};
const WORDS = ['PLUM-SEVEN', 'TEAL-NINE', 'FIFTY-ONE', 'GREY-TWO', 'ROUND-SIX', 'MONDAY-ONE', 'PEAR-TEN'];
/** The words a request brings the model, for the line of a failure. */
const wordsIn = (body: string): string => WORDS.filter((word) => body.includes(word)).join(' ') || 'nothing';
const filesOf = (root: string): string[] => {
  const projects = join(root, 'projects');
  if (!existsSync(projects)) return [];
  return readdirSync(projects).flatMap((dir) =>
    readdirSync(join(projects, dir)).map((name) => join(projects, dir, name)),
  );
};
const sessionFile = (root: string) => filesOf(root).find((path) => path.endsWith('.jsonl')) ?? '';
const own = join(home, '.claude');

const session = open();
try {
  session.startConversation(work);
  const first = await say(session, 'The word is PLUM-SEVEN.');
  check('a turn on the first account', first !== '');

  const started = Date.now();
  await session.changeAccount('second');
  check('it moved', record!.agentAccount === 'second', `${Date.now() - started} ms`);
  const left = readFileSync(sessionFile(own), 'utf8');
  check('the first file is still there', left.includes('PLUM-SEVEN'));
  const there = await say(session, 'The colour is TEAL-NINE.');
  check('the model has the first turn on the second account', there.includes('PLUM-SEVEN'));
  check(
    'the second account writes its own file',
    readFileSync(sessionFile(second), 'utf8').includes('TEAL-NINE'),
  );
  check('the first one gets nothing any more', readFileSync(sessionFile(own), 'utf8') === left);

  await session.changeAccount(null);
  const back = await say(session, 'The number is FIFTY-ONE.');
  check('back again: the model has both turns', back.includes('PLUM-SEVEN') && back.includes('TEAL-NINE'));
  check(
    'the older copy made room without a word',
    lines.every(({ notice }) => notice?.detail === undefined),
  );

  // The copy on the second account goes on by itself, as another program's session on it would.
  const row = {
    type: 'user',
    uuid: '00000000-0000-4000-8000-00000000abcd',
    parentUuid: null,
    sessionId: record!.id,
  };
  appendFileSync(
    sessionFile(second),
    `${JSON.stringify({ ...row, message: { role: 'user', content: 'GREY-TWO' } })}\n`,
  );
  await session.changeAccount('second');
  const kept = filesOf(second).find((path) => path.includes('.kept-')) ?? '';
  check(
    'a copy that went on is kept, and said',
    kept !== '' && lines.at(-1)?.notice?.detail?.includes(kept) === true,
  );
  const newer = await say(session, 'The shape is ROUND-SIX.');
  check(
    'the model has this chat, not the other copy',
    newer.includes('FIFTY-ONE') && !newer.includes('GREY-TWO'),
  );

  // Going back to before a message, and then moving: what was taken back must not come along.
  const targets = await session.rewindTargets(true);
  const point = targets.points.at(-1);
  if (!point) check('a message to go back to', false);
  else {
    await session.rewind(point.cursorId);
    if (process.env['PROBE_ROWS'])
      for (const path of filesOf(second))
        if (existsSync(join(path, 'rewind.json')))
          console.log('mark', readFileSync(join(path, 'rewind.json'), 'utf8'), point.at);
    await session.changeAccount(null);
    if (process.env['PROBE_ROWS'])
      for (const root of [own, second])
        for (const path of filesOf(root).filter((one) => one.includes('.jsonl')))
          console.log(
            path.slice(home.length),
            readFileSync(path, 'utf8')
              .trim()
              .split('\n')
              .map((one) => {
                const row = JSON.parse(one) as Record<string, unknown>;
                const word = WORDS.find((each) => one.includes(each)) ?? '';
                return `\n   ${String(row['type'])} ${String(row['uuid'] ?? row['leafUuid'] ?? '').slice(0, 8)} < ${String(row['parentUuid'] ?? '').slice(0, 8)} ${word}`;
              })
              .join(''),
          );
    const cut = await say(session, 'The day is MONDAY-ONE.');
    check(
      'what was taken back did not come along',
      cut.includes('FIFTY-ONE') && !cut.includes('ROUND-SIX'),
      wordsIn(cut),
    );
  }

  const stays = record!.agentAccount;
  const why = await session.changeAccount('gone').then(
    () => 'nothing',
    (error: Error) => error.message,
  );
  check(
    'an account that is not there changes nothing',
    why !== 'nothing' && record!.agentAccount === stays,
    why,
  );
  const still = await say(session, 'Still here: PEAR-TEN.');
  check('and the chat goes on where it was', still.includes('MONDAY-ONE'), wordsIn(still));

  // The case all this is for: the plan is used up in the middle of the work.
  usedUp = true;
  await session.prompt('Do this: LIME-FOUR.');
  usedUp = false;
  check('a used-up plan is told as one', session.snapshot.limitNotice?.usage === true);
  await session.changeAccount(stays === undefined ? 'second' : null);
  check('the banner is gone after the move', session.snapshot.limitNotice === null);
  const going = await say(session, continueAfterLimit());
  check('the refused message is there, once', going.split('LIME-FOUR').length === 2);
  check('what Claude Code said about the limit is not', !/hit your .*limit/i.test(going));

  // A new process on the stored record, as after a restart of Lotsman.
  await session.shutdown();
  const later = open();
  later.bind(boundSession(record!));
  const after = await say(later, 'After the restart: FIG-ONE.');
  check(
    'after a restart it is all there',
    after.includes('PEAR-TEN') && after.includes('PLUM-SEVEN'),
    wordsIn(after),
  );
  await later.shutdown();

  // Deleting it for good (ADR 0055): both accounts have a file by now, and one a copy that was set aside.
  const traces = () => [own, second].flatMap(filesOf).filter((path) => path.includes(record!.id));
  const { agentAccount } = record!;
  const main = { id: 'claude', source: 'host' as const, ...(agentAccount ? { account: agentAccount } : {}) };
  check(
    'before the delete each account has a file',
    otherAccountsWith(settings, main, record!.id).length === 1,
  );
  const stayed = await agentCopies({
    resolve: ({ account }) => ({
      agent: {
        command: account === undefined ? command : onAccount(command, entry, second),
        source: 'host',
        version: null,
        isolation: null,
      },
    }),
    alsoOn: ({ id }) => otherAccountsWith(settings, main, id),
  }).remove([record!]);
  forgetSetAside(settings, [record!.id]);
  check(
    'after it none has',
    stayed.size === 0 && traces().length === 0,
    [...stayed.values()].join() || traces().join(),
  );
} catch (error) {
  check(
    'the probe ran to its end',
    false,
    error instanceof Error ? (error.stack ?? error.message) : String(error),
  );
} finally {
  await session.shutdown().catch(() => {});
  api.close();
  api.closeAllConnections();
  front.close();
  front.closeAllConnections();
}
process.exit(failed ? 1 : 0);
