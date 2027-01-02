// `lotsman_sessions_list` with a long history and hundreds of models (#550): short by default, and every way to the rest.

import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import type { AgentCommand } from '@lotsman/core';
import { appendTurns, newSession, type SessionRecord } from '@lotsman/session';

import { proofOf } from '../../../src/core/control-inbox.ts';
import type { OwnFolders } from '../../../src/core/own-folders.ts';
import { SessionDesk } from '../../../src/core/session-desk.ts';
import {
  chooseSessions,
  listWish,
  MODELS_LISTED,
  nearModels,
  SESSIONS_LISTED,
  type Listable,
  type ListStatus,
} from '../../../src/core/session-list.ts';
import { TestSessionHost } from '../../support/session-host.ts';

const TOKEN = 'synthetic-main-token-0003';
const ROOT = '/synthetic/root';
/** What a default answer may cost its reader, as text and as data. */
const MOST = 8 * 1024;
const SESSIONS = 400;
const MODELS = 400;

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 1) + minute * 60_000).toISOString();
const command = (id: string): AgentCommand => ({ id, title: id, program: `/synthetic/${id}`, args: [] });
/** As long as a real one. */
const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const select = (
  category: 'model' | 'thought_level',
  options: { value: string; name: string }[],
): SessionConfigOption => ({
  id: category,
  name: category,
  type: 'select',
  category,
  currentValue: options[0]!.value,
  options,
});
const EFFORTS = select(
  'thought_level',
  ['default', 'low', 'medium', 'high', 'max'].map((value) => ({ value, name: value })),
);
const model = (n: number) => ({
  value: `vendor-${n % 7}/synthetic-model-${n}`,
  name: `Vendor ${n % 7}/Synthetic Model ${n}`,
});
const MANY = [
  select(
    'model',
    Array.from({ length: MODELS }, (_, n) => model(n)),
  ),
  EFFORTS,
];
const FEW = [
  select(
    'model',
    Array.from({ length: 5 }, (_, n) => model(n)),
  ),
  EFFORTS,
];

/** Session `n`, the higher the newer. Every seventh failed; all ran on one of ten models. */
function past(n: number): SessionRecord {
  const title = `Synthetic piece of work number ${n} with a title of usual length`;
  const record = newSession({ id: idOf(n), agent: 'many', cwd: ROOT, title, at: at(n) });
  record.reported = { model: model(100 + (n % 10)).value };
  return appendTurns(record, [
    { kind: 'user', text: 'question', at: at(n), prompt: true },
    n % 7 === 0
      ? { kind: 'system', text: 'No answer.', at: at(n), failure: { kind: 'empty' } }
      : { kind: 'agent', text: 'answer', at: at(n) },
  ]);
}

function rig(records: readonly SessionRecord[], running: readonly string[] = []) {
  const host = new TestSessionHost({
    launchers: { many: command('many'), few: command('few'), silent: command('silent') },
    agents: [
      { id: 'many', source: 'host', label: 'Many' },
      { id: 'many', source: 'host', label: 'Many · Work', account: 'work' },
      { id: 'few', source: 'host', label: 'Few' },
      { id: 'silent', source: 'host', label: 'Silent' },
    ],
    offered: { many: MANY, few: FEW },
    records,
    defaultCwd: ROOT,
    mcpServers: Array.from({ length: 8 }, (_, n) => ({ name: `synthetic-server-${n}`, on: n % 2 === 0 })),
    ownFolders: {
      bySession: () =>
        new Map(
          records.map(({ id }, n) => [
            id,
            { path: `/synthetic/home/.local/share/lotsman/worktrees/repo-${n}`, branch: `feat/work-${n}` },
          ]),
        ),
    } as unknown as OwnFolders,
  });
  const live = host.live.bind(host);
  host.live = (id) => (running.includes(id) ? { status: 'running' } : live(id));
  const desk = new SessionDesk({
    host,
    token: TOKEN,
    limits: { roots: [ROOT], maxChildren: 2, askBeforeStart: false },
    realpath: (path) => path,
    sleep: () => new Promise(() => {}),
  });
  let n = 0;
  const call = (kind: 'sessions_list' | 'session_start', args: Record<string, unknown> = {}) => {
    const id = `r${++n}`;
    return desk.handle({ id, kind, at: 0, proof: proofOf(TOKEN, id), args });
  };
  return { host, desk, call };
}

type Row = { id: string; title: string; status: ListStatus };
type Offer = { id: string; models: { id: string }[] | null; moreModels?: number; defaultModel: string };
const rowsOf = (answer: { data?: Record<string, unknown> }): Row[] => answer.data!['sessions'] as Row[];
const offersOf = (answer: { data?: Record<string, unknown> }): Offer[] => answer.data!['agents'] as Offer[];
const history = (count = SESSIONS): SessionRecord[] => Array.from({ length: count }, (_, n) => past(n));

function small(answer: { text: string; data?: Record<string, unknown> }): void {
  expect(new TextEncoder().encode(answer.text).length < MOST).toBe(true);
  expect(new TextEncoder().encode(JSON.stringify(answer.data)).length < MOST).toBe(true);
}

export default async () => {
  await describe('the list of sessions, when there are hundreds', async () => {
    await it('stays small by default, and says what it left out and how to reach it', async () => {
      const busy = [idOf(3), idOf(5)];
      const r = rig(history(), busy);
      const listed = await r.call('sessions_list');
      expect(listed.ok).toBe(true);
      small(listed);
      const rows = rowsOf(listed);
      expect(rows.length).toBe(SESSIONS_LISTED);
      // Those that work first, however old; then the last failed ones; then the latest.
      expect(rows.slice(0, 2).map(({ id }) => id)).toStrictEqual([idOf(5), idOf(3)]);
      expect(rows.filter(({ status }) => status === 'failed').length >= 2).toBe(true);
      expect(rows.some(({ id }) => id === idOf(SESSIONS - 1))).toBe(true);
      expect(listed.data?.['moreSessions']).toBe(SESSIONS - SESSIONS_LISTED);
      const by = listed.data?.['moreByStatus'] as Record<string, number>;
      expect(by['failed']! + by['idle']!).toBe(SESSIONS - SESSIONS_LISTED);
      expect(listed.text).toContain(`(${SESSIONS - SESSIONS_LISTED} more left out: `);
      for (const way of ['word="…"', 'status="…"', `skip=${SESSIONS_LISTED}`, 'limit'])
        expect(listed.text).toContain(way);
    });

    await it('lists favourites first, however old they are', async () => {
      const [first, second, ...rest] = history();
      const star = (record: SessionRecord) => ({ ...record, favouriteAt: record.updatedAt });
      const r = rig([star(first!), star(second!), ...rest], [idOf(3)]);
      const rows = rowsOf(await r.call('sessions_list'));
      expect(rows.length).toBe(SESSIONS_LISTED);
      expect(rows.slice(0, 3).map(({ id }) => id)).toStrictEqual([second!.id, first!.id, idOf(3)]);
    });

    await it('leaves places for those that work when there are more favourites than places', async () => {
      const starred = history().map((record, n) =>
        n < 20 ? { ...record, favouriteAt: record.updatedAt } : record,
      );
      const rows = rowsOf(await rig(starred, [idOf(30)]).call('sessions_list'));
      expect(rows.length).toBe(SESSIONS_LISTED);
      expect(rows.slice(0, 9).map(({ id }) => id)).toStrictEqual(
        [19, 18, 17, 16, 15, 14, 13, 12].map(idOf).concat(idOf(30)),
      );
    });

    await it('says which are favourites of the person (ADR 0067)', async () => {
      const [first, ...rest] = history();
      const r = rig([{ ...first!, favouriteAt: first!.updatedAt }, ...rest]);
      const listed = await r.call('sessions_list', { word: first!.title ?? '', limit: 100 });
      const starred = rowsOf(listed).filter((row) => 'favourite' in row);
      expect(starred.map(({ id }) => id)).toStrictEqual([first!.id]);
      expect(listed.text).toContain('  favourite  ');
    });

    await it('stays small when hundreds work, and counts those too', async () => {
      const all = history();
      const r = rig(
        all,
        all.map(({ id }) => id),
      );
      // The longest rows: each names the session above it as well.
      r.desk.holderOf = () => idOf(0);
      const listed = await r.call('sessions_list');
      small(listed);
      expect(listed.data?.['moreByStatus']).toStrictEqual({ running: SESSIONS - SESSIONS_LISTED });
    });

    await it('finds the rest by a word, by status, and by going on', async () => {
      const r = rig(history(), [idOf(3)]);
      const word = await r.call('sessions_list', { word: 'NUMBER 17 work' });
      expect(
        rowsOf(word)
          .map(({ id }) => id)
          .sort(),
      ).toStrictEqual(
        Array.from({ length: SESSIONS }, (_, n) => n)
          .filter((n) => String(n).includes('17'))
          .map(idOf),
      );
      expect(rowsOf(await r.call('sessions_list', { status: 'running' })).map(({ id }) => id)).toStrictEqual([
        idOf(3),
      ]);
      const failed = await r.call('sessions_list', { status: 'failed', limit: 100 });
      expect(rowsOf(failed).length).toBe(Math.ceil(SESSIONS / 7));
      expect(failed.data?.['moreSessions']).toBe(undefined);
      const seen = new Set<string>();
      for (let skip = 0; skip < SESSIONS; skip += 100)
        for (const { id } of rowsOf(await r.call('sessions_list', { limit: 100, skip }))) seen.add(id);
      expect(seen.size).toBe(SESSIONS);
      expect((await r.call('sessions_list', { word: 'nowhere' })).text).toContain('No such sessions');
      for (const wrong of [{ status: 'busy' }, { limit: 0 }, { limit: 101 }, { skip: -1 }, { word: ' ' }])
        expect((await r.call('sessions_list', wrong)).ok).toBe(false);
    });

    await it('names of an agent with many models the default, those in use and a count', async () => {
      const r = rig(history());
      const [many, , few, silent] = offersOf(await r.call('sessions_list'));
      expect(many!.models![0]!.id).toBe(model(0).value);
      expect(many!.models![1]!.id).toBe(model(100 + ((SESSIONS - 1) % 10)).value);
      expect(many!.models!.length <= MODELS_LISTED).toBe(true);
      expect(many!.models!.length + many!.moreModels!).toBe(MODELS);
      expect(few!.models!.length).toBe(5);
      expect(few!.moreModels).toBe(undefined);
      expect(silent!.models).toBeNull();
    });

    await it('lists every model of the one agent asked for, or those with a word', async () => {
      const r = rig(history());
      const all = await r.call('sessions_list', { agent: 'many' });
      expect(offersOf(all)[0]!.models!.length).toBe(MODELS);
      expect(all.data?.['sessions']).toBe(undefined);
      const some = await r.call('sessions_list', { agent: 'many', word: 'model 399' });
      expect(offersOf(some)[0]!.models!.map(({ id }) => id)).toStrictEqual([model(399).value]);
      const none = await r.call('sessions_list', { agent: 'many', word: 'nothing' });
      expect(none.text).toContain('No model of many has "nothing"');
      const unknown = await r.call('sessions_list', { agent: 'gone' });
      expect(unknown.ok).toBe(false);
      expect(unknown.text).toContain('many, few, silent');
      expect((await r.call('sessions_list', { agent: 'many', status: 'idle' })).ok).toBe(false);
    });

    await it('starts on a model the short list does not name, and helps with one that does not exist', async () => {
      const r = rig(history());
      const wanted = model(399);
      const start = (name: string) => ({
        settings: { agent: 'many', cwd: ROOT, model: name },
        prompt: 'Go.',
      });
      expect(JSON.stringify(offersOf(await r.call('sessions_list')))).not.toContain(wanted.value);
      const refused = await r.call('session_start', start('vendor-0/synthetic-model-4000'));
      expect(refused.ok).toBe(false);
      expect(refused.text).toContain(`it offers ${MODELS} models; near ids: vendor-0/synthetic-model-`);
      expect(refused.text).toContain('lotsman_sessions_list with agent="many"');
      expect(refused.text.length < 1500).toBe(true);
      const strange = await r.call('session_start', start('zzz'));
      expect(strange.text).toContain(`ids in use: ${model(0).value}`);
      const asked: string[] = [];
      r.host.start = (spec) => {
        asked.push(spec.model ?? '');
        return Promise.resolve(null);
      };
      await r.call('session_start', start(wanted.name));
      expect(asked).toStrictEqual([wanted.value]);
    });

    await it('holds for the archived sessions and for those of a paired device', async () => {
      const r = rig(history().map((record) => ({ ...record, archivedAt: at(1) })));
      const bare = await r.call('sessions_list');
      expect(bare.data?.['moreArchived']).toBe(SESSIONS);
      const archived = await r.call('sessions_list', { archived: true });
      small(archived);
      expect(rowsOf(archived).length).toBe(SESSIONS_LISTED);
      expect(archived.data?.['moreSessions']).toBe(SESSIONS - SESSIONS_LISTED);
      const one = await r.call('sessions_list', { archived: true, word: 'number 123 ' });
      expect(rowsOf(one).map(({ id }) => id)).toStrictEqual([idOf(123)]);

      r.host.devices = () => [{ id: 'dev1', name: 'Synthetic desk', online: true }];
      r.host.remoteSessions = Array.from({ length: SESSIONS }, (_, n) => ({
        id: idOf(n),
        agent: 'many',
        folder: 'remote',
        label: `Synthetic far work number ${n} with a title of usual length`,
        updatedAt: at(n),
        mayArchive: true as const,
        ...(n === 4 ? { activity: 'running' as const } : {}),
        ...(n % 2 === 1 ? { archived: true as const } : {}),
      }));
      const device = 'dev1';
      const far = await r.call('sessions_list', { device });
      small(far);
      expect(rowsOf(far).length).toBe(SESSIONS_LISTED);
      expect(rowsOf(far)[0]!.id).toBe(idOf(4));
      expect(far.data?.['moreSessions']).toBe(SESSIONS / 2 - SESSIONS_LISTED);
      expect(far.data?.['moreArchived']).toBe(SESSIONS / 2);
      expect(far.text).toContain(`skip=${SESSIONS_LISTED}`);
      const farAway = await r.call('sessions_list', { device, archived: true, limit: 100, skip: 150 });
      expect(rowsOf(farAway).length).toBe(50);
      const farWord = await r.call('sessions_list', { device, word: 'number 200' });
      expect(rowsOf(farWord).map(({ id }) => id)).toStrictEqual([idOf(200)]);
      expect((await r.call('sessions_list', { device, status: 'failed' })).ok).toBe(false);
      expect((await r.call('sessions_list', { device, agent: 'many' })).ok).toBe(false);
    });
  });

  await describe('what a short list picks', async () => {
    const row = (n: number, more: Partial<Listable> = {}): Listable & { n: number } => ({
      n,
      title: `Row ${n}`,
      updatedAt: at(n),
      status: 'idle',
      favourite: false,
      own: false,
      subagent: false,
      ...more,
    });
    const pick = (rows: (Listable & { n: number })[], args: Record<string, unknown> = {}) =>
      chooseSessions(rows, listWish(args)).rows.map(({ n }) => n);

    await it('leaves room for the latest beside many that work, failed or are the caller’s', () => {
      const rows = [
        ...Array.from({ length: 30 }, (_, n) => row(n, { status: 'running' })),
        ...Array.from({ length: 30 }, (_, n) => row(100 + n, { status: 'failed' })),
        ...Array.from({ length: 30 }, (_, n) => row(200 + n, { own: true })),
        ...Array.from({ length: 30 }, (_, n) => row(300 + n)),
      ];
      const picked = pick(rows);
      expect(picked.length).toBe(SESSIONS_LISTED);
      expect(picked.slice(8)).toStrictEqual([129, 128, 229, 228, 329, 328, 327]);
    });

    await it('puts ended subagents behind the sessions, and lists a short history whole', () => {
      expect(pick([row(1), row(9, { subagent: true }), row(2)])).toStrictEqual([2, 1, 9]);
      expect(chooseSessions([row(1)], listWish({})).more).toBe(0);
    });

    await it('ranks near models by the parts they share, and a number alone is none', () => {
      const models = ['alpha-large-5', 'alpha-small-5', 'beta-large-4'].map((id) => ({ id, name: id }));
      expect(nearModels(models, 'Alpha Large 6').map(({ id }) => id)[0]).toBe('alpha-large-5');
      expect(nearModels(models, '5')).toStrictEqual([]);
    });
  });
};
