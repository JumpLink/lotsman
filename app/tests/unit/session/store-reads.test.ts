/**
 * What the store reads when it is asked again and again: heads without transcripts, the label they carry, and
 * the end of a transcript that is polled (`heads`, `tail`). Synthetic sessions only.
 *
 * **A transcript that must not be read is a directory** of its name: whoever opens it gets an error, on GJS and
 * on Node, also as root.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createSessionStore,
  forList,
  HEADS_LOOK_MS,
  labelOf,
  needsNaming,
  newSession,
  type SessionRecord,
  type SessionStore,
  type TranscriptEntry,
} from '@lotsman/session';

import { ownSessions, refreshedList } from '../../../src/core/own-sessions.ts';
import { tailOf } from '../../support/session-source.ts';

const AT = '2026-10-01T10:00:00.000Z';
const say = (kind: TranscriptEntry['kind'], text: string, more: Partial<TranscriptEntry> = {}) =>
  ({ kind, text, at: AT, ...more }) as TranscriptEntry;
const session = (id: string, patch: Partial<SessionRecord> = {}): SessionRecord => ({
  ...newSession({ id, agent: 'stand-in', cwd: '/synthetic', at: AT }),
  ...patch,
});

interface Rig {
  readonly dir: string;
  readonly store: SessionStore;
  /** The same files as another process has them. */
  readonly other: SessionStore;
  /** Move the clock on, for the store and for the time the files are from. */
  later(ms: number): void;
  file(name: string): string;
}

function withStore(run: (rig: Rig) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-reads-'));
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  try {
    const file = join(dir, 'sessions.json');
    run({
      dir,
      store: createSessionStore(file, { now }),
      other: createSessionStore(file),
      later: (ms) => void (ahead += ms),
      file: (name) => join(dir, 'sessions.d', name),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Put something in the place of a transcript that fails whoever reads it. */
function forbid(path: string): void {
  rmSync(path, { force: true });
  mkdirSync(path);
}

/** The bytes this process has read so far, or `null` where the system does not say. */
function bytesRead(): number | null {
  try {
    return Number(/rchar: (\d+)/.exec(readFileSync('/proc/self/io', 'utf8'))?.[1] ?? Number.NaN);
  } catch {
    return null;
  }
}

export default async () => {
  await describe('SessionStore.heads', async () => {
    await it('reads no transcript of a session that has a title', async () => {
      withStore(({ store, file }) => {
        store.create(session('ses_a', { title: 'Synthetic', turns: [say('user', 'Synthetic question')] }));
        store.create(session('ses_b', { userTitle: 'Mine', agentTitle: 'Theirs' }));
        for (const id of ['ses_a', 'ses_b']) forbid(file(`${id}.jsonl`));
        expect(
          store
            .heads()
            .map((head) => head.label)
            .sort(),
        ).toStrictEqual(['Mine', 'Synthetic']);
        expect(store.head('ses_a')?.label).toBe('Synthetic');
        // The proof that such a file would have been noticed.
        expect(() => store.all()).toThrow();
      });
    });

    await it('says the label the whole record has, whatever that takes', async () => {
      const long = 'a long opening of an answer that says one thing after the other and does not end ';
      const cut = `${long.slice(0, 72)}…`;
      const cases: Partial<SessionRecord>[] = [
        {},
        { turns: [say('agent', 'RESUME-'), say('agent', 'OK'), say('user', 'next'), say('agent', 'no')] },
        { turns: [say('thought', 'hm'), say('tool', 'read'), say('agent', long), say('agent', long)] },
        { turns: [say('agent', '  \n'), say('agent', ' first '), say('agent', 'answer'), say('tool', 'x')] },
        { turns: [say('user', 'a question, no answer')] },
        { agentTitle: 'Fix the login', title: 'please fix it', turns: [say('user', 'please fix it')] },
        // The agent's title is the start of the prompt: the record's own is shown.
        {
          agentTitle: long.slice(0, 80),
          title: 'Another cut',
          turns: [say('system', 'note'), say('user', long)],
        },
        { agentTitle: long.slice(0, 80), title: cut, turns: [say('user', long)] },
        { agentTitle: 'please', namedTitle: 'Login', title: null, turns: [say('user', 'Please  do')] },
        { agentTitle: 'Only this', turns: [say('agent', 'x')] },
        { namedTitle: 'Named', turns: [say('agent', 'x')] },
        { agentTitle: 'Fix it', title: 'never asked', turns: [say('agent', 'x')] },
        // The first prompt is behind the first block that is read, and has letters of several bytes.
        {
          agentTitle: 'Größe',
          title: 'other',
          turns: [say('system', 'ü'.repeat(40_001)), say('user', 'größe ändern')],
        },
      ];
      withStore(({ store, other }) => {
        cases.forEach((patch, index) => store.create(session(`ses_${index}`, patch)));
        const whole = new Map(store.all().map((record) => [record.id, labelOf(record)]));
        for (const read of [store, other, store])
          for (const head of read.heads())
            expect(`${head.id} ${head.label}`).toBe(`${head.id} ${whole.get(head.id)}`);
        expect(whole.get('ses_2')).toBe(cut);
        expect(whole.get('ses_12')).toBe('other');
      });
    });

    await it('a subagent is named by its head alone, as in `all`', async () => {
      withStore(({ store }) => {
        store.create(
          session('ses_sub', { parent: 'ses_a', agentChild: true, turns: [say('agent', 'words')] }),
        );
        expect(store.heads()[0]?.label).toBe('ses_sub');
        expect(labelOf(store.all()[0]!)).toBe('ses_sub');
      });
    });

    await it('a name taken from the first answer grows with it, once it is written', async () => {
      withStore(({ store, other }) => {
        store.create(session('ses_a'));
        expect(store.heads()[0]?.label).toBe('ses_a');
        other.append('ses_a', [say('agent', 'It ')]);
        expect(store.heads()[0]?.label).toBe('It');
        other.append('ses_a', [say('agent', 'works')]);
        expect(store.heads()[0]?.label).toBe('It works');
        other.append('ses_a', [say('user', 'good'), say('agent', 'thanks')]);
        expect(store.head('ses_a')?.label).toBe('It works');
        expect(store.heads()[0]?.label).toBe('It works');
      });
    });

    await it('shows at once what another process writes, creates and removes', async () => {
      withStore(({ store, other, later }) => {
        store.create(session('ses_a', { title: 'A' }));
        store.create(session('ses_b', { title: 'B' }));
        // Long enough ago that the directory's time is relied on.
        later(5_000);
        expect(store.heads().length).toBe(2);
        expect(store.heads().length).toBe(2);
        other.update('ses_a', (record) => ({ ...record, userTitle: 'Renamed' }));
        expect(store.heads().find(({ id }) => id === 'ses_a')?.label).toBe('Renamed');
        later(5_000);
        store.heads();
        other.create(session('ses_c', { updatedAt: '2026-10-02T10:00:00.000Z' }));
        expect(store.heads().map(({ id }) => id)[0]).toBe('ses_c');
        later(5_000);
        store.heads();
        other.remove('ses_a');
        expect(
          store
            .heads()
            .map(({ id }) => id)
            .sort(),
        ).toStrictEqual(['ses_b', 'ses_c']);
        expect(store.head('ses_a')).toBe(undefined);
      });
    });

    await it('does not rely on the time of a directory that was just touched', async () => {
      withStore(({ dir, store, other, file }) => {
        store.create(session('ses_a', { title: 'A' }));
        const stamp = new Date(Math.floor(Date.now() / 1000) * 1000);
        utimesSync(join(dir, 'sessions.d'), stamp, stamp);
        expect(store.heads()[0]?.label).toBe('A');
        // Another write within the same tick of the file system's clock: the time stays, the record does not.
        other.update('ses_a', (record) => ({ ...record, title: 'B' }));
        utimesSync(join(dir, 'sessions.d'), stamp, stamp);
        expect(readFileSync(file('ses_a.json'), 'utf8')).toContain('"B"');
        expect(store.heads()[0]?.label).toBe('B');
      });
    });

    await it('reads nothing but the directory while nothing changed, and looks at all of it now and then', async () => {
      withStore(({ store, later, file }) => {
        store.create(session('ses_a', { title: 'A' }));
        later(5_000);
        expect(store.heads()[0]?.label).toBe('A');
        // Changed in place, as an editor may and no Lotsman does: the directory does not tell.
        writeFileSync(
          file('ses_a.json'),
          readFileSync(file('ses_a.json'), 'utf8').replace('"A"', '"By hand"'),
        );
        expect(store.heads()[0]?.label).toBe('A');
        expect(store.head('ses_a')?.label).toBe('By hand');
        later(HEADS_LOOK_MS);
        expect(store.heads()[0]?.label).toBe('By hand');
      });
    });

    await it('hands out copies, and keeps the authority canary', async () => {
      withStore(({ store, file }) => {
        store.create(session('ses_a', { title: 'A' }));
        store.heads()[0]!.cwd = '/changed';
        expect(store.heads()[0]?.cwd).toBe('/synthetic');
        expect('turns' in store.heads()[0]!).toBe(false);
        writeFileSync(file('.x.tmp'), JSON.stringify({ ...session('ses_a'), allow: ['*'] }));
        renameSync(file('.x.tmp'), file('ses_a.json'));
        expect(() => store.heads()).toThrow(/may not carry "allow"/);
        expect(() => store.head('ses_a')).toThrow(/may not carry "allow"/);
      });
    });
  });

  await describe('SessionStore.tail', async () => {
    const lines = (from: number, to: number): TranscriptEntry[] =>
      Array.from({ length: to - from }, (_, i) => say(i % 2 ? 'agent' : 'user', `line ${from + i} ü`));
    /** `tail` says what a whole read says, for a new reader, one that follows and one that is lost. */
    const agrees = (store: SessionStore, id: string): void => {
      const record = store.get(id)!;
      const total = record.turns.length;
      for (const after of [undefined, 0, total - 3, total - 1, total, total + 5]) {
        if (after !== undefined && after < 0) continue;
        const window = { max: 10, ...(after === undefined ? {} : { after }) };
        const { head: _a, ...read } = store.tail(id, window)!;
        const { head: _b, ...whole } = tailOf(record, window);
        expect(read).toStrictEqual(whole);
      }
    };

    await it('is the end of what `get` reads, while it grows, is cut, torn and mended', async () => {
      withStore(({ store, other, later, file }) => {
        store.create(session('ses_a'));
        agrees(store, 'ses_a');
        for (const step of [3, 9, 14, 40]) {
          other.append('ses_a', lines(step, step + step));
          agrees(store, 'ses_a');
          later(5_000);
          agrees(store, 'ses_a');
        }
        const turns = store.get('ses_a')!.turns;
        other.truncate('ses_a', { keep: 5, first: turns[5]!, at: AT });
        other.append('ses_a', lines(100, 170));
        expect(store.tail('ses_a', { max: 10 })?.head.revision).toBe(1);
        agrees(store, 'ses_a');
        // Rewritten with other lines: a new file of the same name.
        other.update('ses_a', (record) => ({ ...record, turns: lines(500, 520) }));
        agrees(store, 'ses_a');
        // A crash in the middle of an append, then the next one.
        appendFileSync(file('ses_a.jsonl'), '{"kind":"agent","text":"to');
        agrees(store, 'ses_a');
        agrees(store, 'ses_a');
        other.append('ses_a', lines(600, 603));
        agrees(store, 'ses_a');
        // A whole line whose line break is missing counts.
        appendFileSync(file('ses_a.jsonl'), JSON.stringify(say('agent', 'no break')));
        expect(store.tail('ses_a', { max: 1 })?.entries[0]?.text).toBe('no break');
        agrees(store, 'ses_a');
        other.append('ses_a', lines(700, 702));
        agrees(store, 'ses_a');
      });
    });

    await it('knows a removed session, and one another principal filed is not served', async () => {
      withStore(({ store, other }) => {
        store.create(session('ses_a', { turns: lines(0, 4) }));
        store.create(session('ses_b', { principal: 'somebody', turns: lines(0, 4) }));
        const own = ownSessions(store);
        expect(own.tail('ses_a', { max: 2 })?.entries.length).toBe(2);
        expect(own.tail('ses_b', { max: 2 })).toBe(undefined);
        expect(own.head('ses_b')).toBe(undefined);
        expect(own.heads().map(({ id }) => id)).toStrictEqual(['ses_a']);
        other.remove('ses_a');
        expect(own.tail('ses_a', { max: 2 })).toBe(undefined);
      });
    });

    await it('does not read a long transcript again, and of one that grew only what is new', async () => {
      if (bytesRead() === null) return;
      withStore(({ store, other, later }) => {
        store.create(session('ses_a', { title: 'A', turns: [] }));
        const big = Array.from({ length: 400 }, (_, i) => say('agent', `${i} ${'x'.repeat(5_000)}`));
        other.append('ses_a', big);
        expect(store.tail('ses_a', { max: 10 })?.total).toBe(400);
        const cost = (after: number): number => {
          const before = bytesRead()!;
          store.tail('ses_a', { max: 10, after });
          return bytesRead()! - before;
        };
        expect(cost(400) < 50_000).toBe(true);
        later(5_000);
        expect(cost(400) < 50_000).toBe(true);
        other.append('ses_a', [say('agent', 'more')]);
        expect(cost(400) < 50_000).toBe(true);
        expect(store.tail('ses_a', { max: 10, after: 400 })?.entries.map(({ text }) => text)).toStrictEqual([
          'more',
        ]);
      });
    });
  });

  await describe('refreshedList', async () => {
    await it('takes the heads over and reads only a session it cannot name', async () => {
      withStore(({ store, other }) => {
        store.create(session('ses_a', { title: 'A', turns: [say('user', 'a')] }));
        store.create(session('ses_b', { turns: [] }));
        store.create(session('ses_gone', { title: 'Gone' }));
        const known = store.all();
        other.update('ses_a', (record) => ({ ...record, userTitle: 'Renamed' }));
        other.append('ses_b', [say('agent', 'now it has a name')]);
        other.remove('ses_gone');
        other.create(session('ses_new', { title: 'New', turns: [say('user', 'n')] }));
        other.create(
          session('ses_sub', { title: 'Sub', parent: 'ses_a', agentChild: true, turns: [say('user', 's')] }),
        );
        const read: string[] = [];
        const list = refreshedList(known, store.heads(), (id) => (read.push(id), store.get(id)));
        expect(read.sort()).toStrictEqual(['ses_b']);
        const shown = (records: readonly SessionRecord[]) =>
          records.map((record) => `${record.id} ${labelOf(record)}`).sort();
        expect(shown(list)).toStrictEqual(shown(store.all()));
      });
    });

    await it('holds no transcript, only the lines a name is read from', async () => {
      withStore(({ store }) => {
        const talk = [say('user', 'the first question'), say('tool', 'a tool'), say('agent', 'the answer')];
        const more = [...talk, say('user', 'and then'), say('agent', 'more'), say('user', 'a third')];
        store.create(session('ses_titled', { title: 'Titled', turns: more }));
        store.create(session('ses_bare', { turns: more }));
        store.create(
          session('ses_prompt', { title: 'Own', agentTitle: 'the first', turns: more, namedTitle: 'Named' }),
        );
        const list = refreshedList([], store.heads(), (id) => store.get(id));
        const kept = Object.fromEntries(list.map(({ id, turns }) => [id, turns.map(({ text }) => text)]));
        expect(kept).toStrictEqual({
          ses_titled: [],
          ses_bare: ['the first question', 'the answer', 'and then'],
          ses_prompt: ['the first question'],
        });
        expect(list.map(labelOf).sort()).toStrictEqual(store.all().map(labelOf).sort());
        expect(list.map(needsNaming)).toStrictEqual(store.all().map(needsNaming));
        // Taking a listed record into another list changes nothing.
        expect(list.map(forList)).toStrictEqual(list);
      });
    });

    await it('reads no transcript at the start of a store whose sessions have titles', async () => {
      withStore(({ store }) => {
        store.create(session('ses_a', { title: 'A', turns: [say('user', 'a')] }));
        const read: string[] = [];
        refreshedList([], store.heads(), (id) => (read.push(id), store.get(id)));
        expect(read).toStrictEqual([]);
      });
    });
  });
};
