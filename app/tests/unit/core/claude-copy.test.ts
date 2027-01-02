/**
 * Moving a very large Claude Code file to another account (ADR 0056 points 11 to 14): what counts is what is
 * copied, the process goes on meanwhile, and whatever fails leaves both folders as they were. Synthetic files.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { accountMover, placeOnAccount, type PlaceOptions } from '../../../src/core/account-state.ts';
import { readClaudeFile, whenStill } from '../../../src/core/claude-copy.ts';
import { Slices, eachLine } from '../../../src/core/file-lines.ts';

const ID = 'syn-1';
const CWD = '/syn/pc';
const MB = 1024 * 1024;
type Row = Record<string, unknown>;

const row = (type: string, uuid: string, parentUuid: string | null, more: Row = {}): Row => ({
  type,
  uuid,
  parentUuid,
  sessionId: ID,
  cwd: CWD,
  message: { role: type, content: `says ${uuid}` },
  ...more,
});
const compaction = (name: string, after: string): Row[] => [
  row('system', name, null, { subtype: 'compact_boundary', logicalParentUuid: after, message: undefined }),
  row('user', `${name}-summary`, name, { isCompactSummary: true }),
];
const textOf = (rows: readonly Row[]): string => rows.map((one) => `${JSON.stringify(one)}\n`).join('');
/** Two parts, the first one large in what is copied. */
const parts = (size: number): Row[] => [
  row('user', 'u1', null, { message: { role: 'user', content: 'ä'.repeat(size) } }),
  ...compaction('c1', 'u1'),
  row('user', 'u2', 'c1-summary'),
];

interface Two {
  readonly from: { readonly pi: string; readonly claude: string };
  readonly to: { readonly pi: string; readonly claude: string };
  readonly source: string;
  readonly target: string;
  /** Every file under the base, with its size: what a failed move must not change. */
  all(): string[];
}

async function twoAccounts(rows: readonly Row[] | string, run: (two: Two) => Promise<void>): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), 'lotsman-claude-copy-'));
  const rootsOf = (name: string) => ({ pi: join(base, 'pi'), claude: join(base, name, 'projects') });
  const [from, to] = [rootsOf('first'), rootsOf('second')];
  const fileIn = (root: string) => join(root, '-syn-pc', `${ID}.jsonl`);
  const list = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      return entry.isDirectory()
        ? [relative(base, path), ...list(path)]
        : [`${relative(base, path)} ${statSync(path).size}`];
    });
  try {
    mkdirSync(dirname(fileIn(from.claude)), { recursive: true });
    mkdirSync(join(base, 'second'));
    writeFileSync(fileIn(from.claude), typeof rows === 'string' ? rows : textOf(rows));
    await run({
      from,
      to,
      source: fileIn(from.claude),
      target: fileIn(to.claude),
      all: () => list(base).sort(),
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const place = ({ from, to }: Two, options: PlaceOptions = {}) => placeOnAccount(ID, CWD, from, to, options);
const refusal = (what: Promise<unknown>): Promise<string> =>
  what.then(
    () => 'nothing',
    (error: Error) => error.message,
  );
const idsIn = (path: string): unknown[] =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => (JSON.parse(line) as Row)['uuid']);

export default async () => {
  await describe('the lines of a large file', async () => {
    await it('come whole across every border of a chunk, also in the middle of a character', async () => {
      const base = mkdtempSync(join(tmpdir(), 'lotsman-file-lines-'));
      try {
        const file = join(base, 'lines');
        // Three bytes a character and lines of odd lengths, so that chunk borders fall everywhere; one line is
        // longer than several chunks, one blank, and the last has no end.
        const lines = [
          ...Array.from({ length: 300 }, (_none, index) => `${index}:${'€'.repeat(5000 + index * 7)}😀`),
          'é'.repeat(2 * MB),
          '',
          'the end',
        ];
        writeFileSync(file, lines.join('\n'));
        const read: string[] = [];
        const places: number[] = [];
        await eachLine(file, new Slices(), (line, at) => {
          read.push(new TextDecoder().decode(line));
          places.push(at);
          return true;
        });
        expect(read.length).toBe(302);
        expect(read.every((line, index) => line === lines.filter((one) => one !== '')[index])).toBe(true);
        const again: string[] = [];
        await eachLine(
          file,
          new Slices(),
          (line) => {
            again.push(new TextDecoder().decode(line));
            return again.length < 2;
          },
          places[200],
        );
        expect([again.length, again[0] === lines[200], again[1] === lines[201]]).toStrictEqual([
          2,
          true,
          true,
        ]);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  });

  await describe('a large file goes to another account (ADR 0056)', async () => {
    await it('when the conversation in it is small, whatever the size of the file', async () => {
      const noise = { type: 'api-request-blob', text: 'x'.repeat(MB) };
      const result = { toolUseResult: 'y'.repeat(MB) };
      const rows = [
        row('user', 'u1', null, result),
        noise,
        noise,
        noise,
        row('user', 'u2', 'u1', result),
        noise,
      ];
      await twoAccounts(rows, async (two) => {
        const placed = await place(two, { budget: 10_000, max: 10_000 });
        placed.settle();
        expect(placed.cut).toBe(false);
        expect(idsIn(two.target)).toStrictEqual(['u1', 'u2']);
        expect(statSync(two.target).size < 1000).toBe(true);
        expect(statSync(two.target).mode & 0o777).toBe(0o600);
      });
    });

    await it('without its oldest part over the budget, and says so', async () => {
      await twoAccounts(parts(MB), async (two) => {
        const placed = await place(two, { budget: MB });
        expect(placed.cut).toBe(true);
        expect(idsIn(two.target)).toStrictEqual(['c1', 'c1-summary', 'u2']);
        expect(statSync(two.source).size > 2 * MB).toBe(true);
      });
    });

    await it('comes back beside the whole file, which is kept', async () => {
      await twoAccounts(parts(MB), async (two) => {
        (await place(two, { budget: MB })).settle();
        writeFileSync(two.target, `${readFileSync(two.target, 'utf8')}${textOf([row('user', 'u3', 'u2')])}`);
        const before = readFileSync(two.source, 'utf8');
        const back = await placeOnAccount(ID, CWD, two.to, two.from, { budget: MB });
        back.settle();
        expect(back.kept).toBe(null);
        expect(readFileSync(back.older ?? '', 'utf8') === before).toBe(true);
        expect(idsIn(two.source)).toStrictEqual(['c1', 'c1-summary', 'u2', 'u3']);
      });
    });

    await it('is refused with a way out when its last part alone is too large', async () => {
      await twoAccounts(parts(1000), async (two) => {
        const before = two.all();
        expect(await refusal(place(two, { budget: 10, max: 100 }))).toContain('/compact');
        expect(two.all()).toStrictEqual(before);
      });
    });
  });

  await describe('a file the ended agent still writes to', async () => {
    const late = `${JSON.stringify(row('user', 'late', 'u2'))}\n`;

    await it('is read again when a line comes after the reading, and the line goes along', async () => {
      await twoAccounts(parts(1000), async (two) => {
        let once = false;
        const free = async () => {
          if (!once) appendFileSync(two.source, late);
          once = true;
          return null;
        };
        (await place(two, { free, stillMs: 5 })).settle();
        expect(idsIn(two.target).includes('late')).toBe(true);
        expect(readdirSync(dirname(two.target))).toStrictEqual([`${ID}.jsonl`]);
      });
    });

    await it('is not called damaged when its last line was only half there', async () => {
      const text = textOf(parts(1000));
      await twoAccounts(`${text}${late.slice(0, 20)}`, async (two) => {
        // Asked after every line: the rest of the last one comes once its first half was read.
        let lines = text.split('\n').length;
        class Writing extends Slices {
          override get due(): boolean {
            lines -= 1;
            if (lines === 0) appendFileSync(two.source, late.slice(20));
            return super.due;
          }
        }
        const slices = new Writing();
        const read = () => readClaudeFile(dirname(two.source), ID, null, slices);
        const { file, choice } = await whenStill(two.source, undefined, read, 5);
        expect(file !== undefined && choice.bytes > text.length).toBe(true);
      });
    });

    await it('is no longer waited for when the move is called off', async () => {
      await twoAccounts(parts(1000), async (two) => {
        const stop = new AbortController();
        const before = two.all().length;
        const free = async () => {
          appendFileSync(two.source, late);
          setTimeout(() => stop.abort(), 5);
          return null;
        };
        expect(await refusal(place(two, { free, stillMs: 50, signal: stop.signal }))).not.toContain(
          'changed',
        );
        expect(two.all().length).toBe(before);
      });
    });
  });

  await describe('a move that fails', async () => {
    const theirs = textOf([row('user', 'u1', null), row('user', 'other', 'u1')]);
    /** Both ways: with a copy on the other account, and with no folder there. */
    const unchanged = async (
      rows: readonly Row[] | string,
      run: (two: Two) => Promise<void>,
    ): Promise<void> => {
      for (const copy of [theirs, null])
        await twoAccounts(rows, async (two) => {
          if (copy !== null) {
            mkdirSync(dirname(two.target), { recursive: true });
            writeFileSync(two.target, copy);
          }
          const before = two.all();
          await run(two);
          expect(two.all()).toStrictEqual(before);
          if (copy !== null) expect(readFileSync(two.target, 'utf8')).toBe(copy);
        });
    };

    await it('for want of space says how much is needed, and writes nothing', async () => {
      await unchanged(parts(1000), async (two) => {
        const why = await refusal(place(two, { free: async () => 5_000_000 }));
        expect(why).toContain('not enough space');
        expect(why).toContain('5 MB');
      });
    });

    await it('over a line that cannot be read', async () => {
      const text = `${textOf(parts(1000))}{"type":"user","uuid":"torn`;
      await unchanged(text, async (two) => expect(await refusal(place(two))).toContain('damaged'));
    });

    await it('because the file changes at every try', async () => {
      await unchanged(parts(1000), async (two) => {
        const text = readFileSync(two.source, 'utf8');
        let tries = 0;
        const why = await refusal(
          place(two, {
            stillMs: 5,
            // Asked after the reading and before the writing, and once more when the writing failed.
            free: async () => {
              tries += 1;
              writeFileSync(two.source, text.replace('says u2', `said ${'u2'.repeat(tries)}`));
              return null;
            },
          }),
        );
        expect(why).toContain('changed while it was read');
        expect(tries).toBe(10);
        writeFileSync(two.source, text);
      });
    });

    await it('because it is called off', async () => {
      await unchanged(parts(1000), async (two) => {
        const stop = new AbortController();
        const free = async () => (stop.abort(), null);
        expect(await refusal(place(two, { free, signal: stop.signal }))).not.toBe('nothing');
      });
    });

    await it('after a crash leaves a name no agent reads, which the next move takes away', async () => {
      await twoAccounts(parts(1000), async (two) => {
        mkdirSync(dirname(two.target), { recursive: true });
        writeFileSync(`${two.target}.moving`, 'half');
        (await place(two)).settle();
        expect(readdirSync(dirname(two.target))).toStrictEqual([`${ID}.jsonl`]);
      });
    });

    await it('a copy that is written to while it is compared is kept as one of its own', async () => {
      await twoAccounts(parts(1000), async (two) => {
        mkdirSync(dirname(two.target), { recursive: true });
        writeFileSync(two.target, textOf([row('user', 'u1', null)]));
        const placed = await place(two, {
          free: async () => (writeFileSync(two.target, theirs), null),
        });
        placed.settle();
        expect(readFileSync(placed.kept ?? '', 'utf8')).toBe(theirs);
      });
    });
  });

  await describe('the process goes on during a move', async () => {
    await it('the main loop gets its turn again and again', async () => {
      const rows: Row[] = [];
      for (let index = 0; index < 3000; index += 1)
        rows.push(
          row('user', `u${index}`, index === 0 ? null : `u${index - 1}`, { toolUseResult: 'z'.repeat(8000) }),
        );
      await twoAccounts(rows, async (two) => {
        let turns = 0;
        const timer = setInterval(() => (turns += 1), 1);
        const started = performance.now();
        await place(two);
        const took = performance.now() - started;
        clearInterval(timer);
        // One turn for every slice of 8 ms at the least; how long the gaps are is measured by the probe.
        expect(turns >= Math.floor(took / 100)).toBe(true);
        expect(turns > 3).toBe(true);
        expect(existsSync(two.target)).toBe(true);
      });
    });
  });

  await describe('what the person is told', async () => {
    await it('about a part that was left behind, and nothing else', async () => {
      await twoAccounts(parts(35 * MB), async (two) => {
        const base = dirname(dirname(two.from.claude));
        const settings = join(base, 'settings.json');
        const accounts = ['first', 'second'].map((id) => ({ id, name: id, folder: join(base, id) }));
        writeFileSync(settings, JSON.stringify({ version: 1, agentAccounts: { claude: accounts } }));
        const agent = { id: 'claude', source: 'host' as const, account: 'first' };
        const { note } = await accountMover(settings)(
          { id: ID, cwd: CWD, agent },
          'second',
          new AbortController().signal,
        );
        expect(note).toContain('very long');
        expect(note?.includes('kept as')).toBe(false);
      });
    });
  });
};
