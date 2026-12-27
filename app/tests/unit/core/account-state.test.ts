/**
 * `core/account-state.ts` (ADR 0056): a session's file goes to another account's folder, and nothing that is
 * there is lost. Temp folders and synthetic lines only.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  accountMover,
  forgetSetAside,
  moveOthersConfirmation,
  otherAccountsWith,
  placeOnAccount,
} from '../../../src/core/account-state.ts';

const ID = 'syn-1';
const CWD = '/syn/pc';
const DIR = '-syn-pc';
const row = (uuid: string, parentUuid: string | null, more: object = {}) =>
  `${JSON.stringify({ type: 'user', uuid, parentUuid, sessionId: ID, cwd: CWD, message: { content: `says ${uuid}` }, ...more })}\n`;
const OWNER = `${JSON.stringify({ type: 'session-owner', accountUuid: 'acct-syn' })}\n`;
const at = () => new Date('2026-10-01T12:00:00.000Z');

interface Two {
  readonly base: string;
  readonly from: { readonly pi: string; readonly claude: string };
  readonly to: { readonly pi: string; readonly claude: string };
  /** Write a session file (and a rewind mark) under one of them. */
  put(root: string, text: string, dir?: string, mark?: object): string;
}

async function twoAccounts(run: (two: Two) => void | Promise<void>): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), 'lotsman-account-state-'));
  const rootsOf = (name: string) => ({ pi: join(base, 'pi'), claude: join(base, name, 'projects') });
  try {
    await run({
      base,
      from: rootsOf('first'),
      to: rootsOf('second'),
      put: (root, text, dir = DIR, mark) => {
        mkdirSync(join(root, dir), { recursive: true });
        const file = join(root, dir, `${ID}.jsonl`);
        writeFileSync(file, text);
        if (mark) {
          mkdirSync(join(root, dir, ID), { recursive: true });
          writeFileSync(join(root, dir, ID, 'rewind.json'), JSON.stringify(mark));
        }
        return file;
      },
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const refusal = (what: Promise<unknown>): Promise<string> =>
  what.then(
    () => 'nothing',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

export default async () => {
  await describe('a session file goes to another account (ADR 0056)', async () => {
    await it('is copied without what names the account, and the first one stays as it is', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        const text = `${row('a', null)}${OWNER}${row('b', 'a')}`;
        const source = put(from.claude, text);
        const placed = await placeOnAccount(ID, CWD, from, to, { now: at });
        placed.settle();
        const there = readFileSync(join(to.claude, DIR, `${ID}.jsonl`), 'utf8');
        expect(there.includes('says b')).toBe(true);
        expect(there.includes('acct-syn')).toBe(false);
        expect(readFileSync(source, 'utf8')).toBe(text);
        expect(placed.kept).toBe(null);
      });
    });

    await it('finds the file of a chat that goes on in another folder', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        put(from.claude, row('a', null), '-syn-first');
        (await placeOnAccount(ID, CWD, from, to, { now: at })).settle();
        expect(readdirSync(to.claude)).toStrictEqual([DIR]);
      });
    });

    await it('an older copy there makes room, in whatever folder it is, and is gone afterwards', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        put(from.claude, `${row('a', null)}${row('b', 'a')}`);
        const old = put(to.claude, row('a', null), '-syn-first', {
          resumeSessionAt: 'x',
          droppedPromptUuid: 'y',
        });
        rmSync(join(to.claude, '-syn-first', ID, 'rewind.json'));
        put(to.claude, row('a', null));
        const placed = await placeOnAccount(ID, CWD, from, to, { now: at });
        expect(existsSync(old)).toBe(false);
        expect(placed.kept).toBe(null);
        placed.settle();
        expect(readdirSync(join(to.claude, DIR))).toStrictEqual([`${ID}.jsonl`]);
        expect(readdirSync(join(to.claude, '-syn-first'))).toStrictEqual([ID]);
      });
    });

    await it('a copy that went on by itself is kept under a name the agent does not read', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        put(from.claude, row('a', null));
        const theirs = `${row('a', null)}${row('z', 'a')}`;
        put(to.claude, theirs);
        const placed = await placeOnAccount(ID, CWD, from, to, { now: at });
        placed.settle();
        expect(placed.kept?.endsWith('.jsonl')).toBe(false);
        expect(readFileSync(placed.kept ?? '', 'utf8')).toBe(theirs);
      });
    });

    await it('undo leaves both folders as they were', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        const source = put(from.claude, `${row('a', null)}${row('b', 'a')}`);
        const mark = { resumeSessionAt: 'a', droppedPromptUuid: 'z' };
        const theirs = `${row('a', null)}${row('z', 'a')}`;
        const target = put(to.claude, theirs, DIR, mark);
        (await placeOnAccount(ID, CWD, from, to, { now: at })).undo();
        expect(readFileSync(target, 'utf8')).toBe(theirs);
        expect(readdirSync(join(to.claude, DIR)).sort()).toStrictEqual([ID, `${ID}.jsonl`]);
        expect(readdirSync(join(to.claude, DIR, ID))).toStrictEqual(['rewind.json']);
        expect(readFileSync(source, 'utf8').includes('says b')).toBe(true);
      });
    });

    await it('what a rewind dropped does not travel, and does not make the old copy one of its own', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        const mark = { resumeSessionAt: 'a', droppedPromptUuid: 'b' };
        put(from.claude, `${row('a', null)}${row('b', 'a')}`, DIR, mark);
        (await placeOnAccount(ID, CWD, from, to, { now: at })).settle();
        const there = join(to.claude, DIR, `${ID}.jsonl`);
        expect(readFileSync(there, 'utf8').includes('says b')).toBe(false);
        writeFileSync(there, `${readFileSync(there, 'utf8')}${row('c', 'a')}`);
        const back = await placeOnAccount(ID, CWD, to, from, { now: at });
        back.settle();
        expect(back.kept).toBe(null);
        const home = readFileSync(join(from.claude, DIR, `${ID}.jsonl`), 'utf8');
        expect([home.includes('says c'), home.includes('says b')]).toStrictEqual([true, false]);
        // The mark was about the copy that is gone: it would cut this one at a place of the past.
        expect(existsSync(join(from.claude, DIR, ID, 'rewind.json'))).toBe(false);
      });
    });

    await it('does nothing for accounts that share the folder by a link', async () => {
      await twoAccounts(async ({ base, from, to, put }) => {
        const source = put(from.claude, row('a', null));
        mkdirSync(join(base, 'second'), { recursive: true });
        symlinkSync(from.claude, to.claude);
        const placed = await placeOnAccount(ID, CWD, from, to, { now: at });
        placed.undo();
        placed.settle();
        expect(readFileSync(source, 'utf8')).toBe(row('a', null));
      });
    });

    await it('refuses without a file, or with one it cannot read, and changes nothing there', async () => {
      await twoAccounts(async ({ from, to, put }) => {
        const target = put(to.claude, row('a', null));
        expect(await refusal(placeOnAccount(ID, CWD, from, to, { now: at }))).toContain(
          'has no file of this chat',
        );
        put(from.claude, 'not json\n');
        expect(await refusal(placeOnAccount(ID, CWD, from, to, { now: at }))).toContain('damaged');
        expect(readFileSync(target, 'utf8')).toBe(row('a', null));
      });
    });
  });

  await describe('deleting a session that was on several accounts', async () => {
    await it('finds every other account with a file, once per folder, and what a move set aside', async () => {
      await twoAccounts(async ({ base, from, to, put }) => {
        const before = process.env['CLAUDE_CONFIG_DIR'];
        process.env['CLAUDE_CONFIG_DIR'] = join(base, 'first');
        try {
          const settings = join(base, 'settings.json');
          const accounts = ['second', 'third', 'linked'].map((id) => ({
            id,
            name: id,
            folder: join(base, id),
          }));
          writeFileSync(settings, JSON.stringify({ version: 1, agentAccounts: { claude: accounts } }));
          put(from.claude, row('a', null));
          const file = put(to.claude, row('a', null));
          mkdirSync(join(base, 'linked'), { recursive: true });
          symlinkSync(to.claude, join(base, 'linked', 'projects'));
          const on = (account?: string) =>
            otherAccountsWith(
              settings,
              { id: 'claude', source: 'host', ...(account ? { account } : {}) },
              ID,
            );
          expect(on().map(({ account }) => account ?? 'own')).toStrictEqual(['second']);
          expect(on('second').map(({ account }) => account ?? 'own')).toStrictEqual(['own']);
          expect(on('third').map(({ account }) => account ?? 'own')).toStrictEqual(['own', 'second']);
          expect(otherAccountsWith(settings, { id: 'pi' }, ID)).toStrictEqual([]);

          const other = join(to.claude, DIR, `${ID}0.jsonl.kept-x`);
          for (const path of [`${file}.kept-x`, `${file}.before-move`, `${file}.moving`, other])
            writeFileSync(path, 'x');
          expect(forgetSetAside(settings, [ID])).toStrictEqual([]);
          expect(readdirSync(join(to.claude, DIR)).sort()).toStrictEqual([
            `${ID}.jsonl`,
            `${ID}0.jsonl.kept-x`,
          ]);
        } finally {
          if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
          else process.env['CLAUDE_CONFIG_DIR'] = before;
        }
      });
    });
  });

  await describe('the other chats at the same limit', async () => {
    await it('are named, a few of them, with how many more there are', () => {
      const { heading, body } = moveOthersConfirmation(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
      expect(heading).toContain('7');
      expect(body.split('\n').filter((line) => line.startsWith('•'))).toStrictEqual([
        '• A',
        '• B',
        '• C',
        '• D',
        '• E',
        '• 2 more',
      ]);
    });
  });

  await describe('the accounts of the settings', async () => {
    await it('names the account, takes the folder from the settings, and refuses one that is not there', async () => {
      await twoAccounts(async ({ base, to, put }) => {
        const settings = join(base, 'settings.json');
        const accounts = ['second', 'third'].map((id) => ({ id, name: `Syn ${id}`, folder: join(base, id) }));
        writeFileSync(settings, JSON.stringify({ version: 1, agentAccounts: { claude: accounts } }));
        put(to.claude, row('a', null));
        const move = accountMover(settings);
        const agent = { id: 'claude', source: 'host' as const, account: 'second' };
        const signal = new AbortController().signal;
        const moved = await move({ id: ID, cwd: CWD, agent }, 'third', signal);
        expect(moved.label).toBe('Claude Code · Syn third');
        expect(existsSync(join(base, 'third', 'projects', DIR, `${ID}.jsonl`))).toBe(true);
        expect(await refusal(move({ id: ID, cwd: CWD, agent }, 'gone', signal))).toContain('gone');
        expect(await refusal(move({ id: ID, cwd: CWD, agent: { id: 'pi' } }, 'third', signal))).not.toBe(
          'nothing',
        );
      });
    });
  });
};
