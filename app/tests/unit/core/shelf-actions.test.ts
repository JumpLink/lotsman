/** What the window does and says when a session is archived or deleted (ADR 0055). Synthetic only. */
import { describe, expect, it } from '@gjsify/unit';

import type { FolderAtStake, ShelfOp } from '@lotsman/core';
import { newSession, type SessionRecord } from '@lotsman/session';

import { mergeRows, RemoteRows, remoteKey, type RemoteRowSession } from '../../../src/core/remote-rows.ts';
import { ShelfActions } from '../../../src/core/shelf-actions.ts';
import { agentCopyText, archivedText, deleteQuestion, folderText } from '../../../src/core/shelf-words.ts';

const AT = '2026-09-30T12:00:00.000Z';
const local = (id: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  ...newSession({ id, agent: 'alpha', cwd: '/synthetic', title: id, at: AT }),
  ...extra,
});
const there = (id: string, extra: Partial<RemoteRowSession> = {}): RemoteRowSession => ({
  id,
  agent: 'beta',
  folder: 'proj',
  label: id,
  updatedAt: AT,
  mayArchive: true,
  ...extra,
});

/** Every session is `done`, unless `answer` says something else for a call. */
function world(
  records: readonly SessionRecord[],
  sessions: readonly RemoteRowSession[] = [],
  answer: (op: ShelfOp, device: string | null) => unknown = () => undefined,
  works: readonly string[] = [],
) {
  const log: string[] = [];
  const undo: (() => void)[] = [];
  const dialogs: { text: string; copies: (all: boolean) => Promise<string>; yes: (all: boolean) => void }[] =
    [];
  const remote = RemoteRows.from([{ id: 'dev-b', name: 'Phone', online: true, sessions }], null);
  const it = new ShelfActions({
    local: () => records,
    remote: () => remote,
    rows: () => mergeRows(records, remote, false),
    works: (key) => works.includes(key),
    call: async (device, op, args) => {
      const ids = args['ids'] as string[];
      log.push(
        `${op} ${device ?? 'here'} ${ids.join()}${args['stop'] ? ' stop' : ''}${op === 'delete' && args['folders'] !== true ? ' untold' : ''}`,
      );
      return (
        answer(op, device) ??
        (op === 'delete.ask' ? ids.map((id) => ({ id, agent: 'alpha', agentDeletes: true })) : { done: ids })
      );
    },
    setAsked: (asked) => log.push(`asked ${[...asked].map(([id, on]) => `${id}=${on}`).join()}`),
    refresh: async (devices) => void log.push(`refresh ${devices.join()}`),
    left: (keys) => log.push(`left ${keys.join()}`),
    say: (text, back) => {
      log.push(`say ${text}`);
      if (back) undo.push(back);
    },
    askDelete: (question, copies, yes) =>
      dialogs.push({ text: `${question.body} [${question.below ?? ''}]`, copies, yes }),
    tellLeftovers: (text) => log.push(`tell ${text}`),
  });
  return { it, log, undo, dialogs };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

export default async () => {
  await describe('archiving from the window', async () => {
    await it('takes the row away at once, asks every device, and can be undone', async () => {
      const w = world([local('a')], [there('r', { parent: 'a', parentDevice: 'here' })]);
      await w.it.archive(['a']);
      expect(w.log).toStrictEqual([
        'asked a=true',
        'archive here a',
        'archive dev-b r',
        'refresh dev-b',
        'asked ',
        'left a',
        'say Session archived',
      ]);
      w.log.length = 0;
      w.undo[0]!();
      await settle();
      expect(w.log.slice(1, 3)).toStrictEqual(['unarchive here a', 'unarchive dev-b r']);
    });

    await it('an undo makes a favourite one again, on its own device', async () => {
      const w = world([local('a')], [there('r', { parent: 'a', parentDevice: 'here' })], (op, device) =>
        op === 'archive' && device === null ? { done: ['a'], favourites: ['a'] } : undefined,
      );
      await w.it.archive(['a']);
      w.log.length = 0;
      w.undo[0]!();
      await settle();
      expect(w.log.filter((line) => /^(un|fav|refresh)/.test(line))).toStrictEqual([
        'unarchive here a',
        'unarchive dev-b r',
        'favourite here a',
        'refresh dev-b',
      ]);
    });

    await it('stars one where it runs, and says why that did not work', async () => {
      const w = world([local('a')], [there('r')]);
      await w.it.favourite('a', true);
      await w.it.favourite(remoteKey('dev-b', 'r'), false);
      expect(w.log).toStrictEqual([
        'favourite here a',
        'refresh ',
        'say Added to Favorites',
        'favourite dev-b r',
        'refresh dev-b',
        'say Removed from Favorites',
      ]);
      const old = world([local('a')], [], () => {
        throw new Error('unknown call');
      });
      await old.it.favourite('a', true);
      expect(old.log.at(-1)).toBe('say Favorites not changed: unknown call');
    });

    await it('leaves what works in the list and says so', async () => {
      const w = world([local('a'), local('b')], [], () => undefined, ['b']);
      await w.it.archive(['b']);
      expect(w.log.at(-1)).toBe('say A session that works or waits for you stays');
      expect(w.log.some((line) => line.startsWith('archive'))).toBe(false);
      // Its host knows better than the window.
      const late = world([local('a')], [], () => ({ done: [], busy: ['a'] }));
      await late.it.archive(['a']);
      expect(late.log.at(-1)).toBe('say A session that works or waits for you stays');
      expect(late.undo.length).toBe(0);
    });

    await it('says why a device did not do it, and the row is back', async () => {
      const w = world([], [there('r')], () => {
        throw new Error('gone');
      });
      await w.it.archive([remoteKey('dev-b', 'r')]);
      expect(w.log.slice(-3)).toStrictEqual(['asked ', 'left ', 'say Not archived: Phone: gone']);
    });

    await it('counts in one line', async () => {
      expect(archivedText(3, 0)).toBe('3 sessions archived');
      expect(archivedText(3, 1)).toBe('3 sessions archived. A session that works or waits for you stays');
      expect(archivedText(0, 0)).toBe(null);
    });
  });

  await describe('deleting from the window', async () => {
    await it('says what goes and deletes only after a yes', async () => {
      const w = world([local('a'), local('b', { parent: 'a' })]);
      w.it.delete('a');
      expect(w.log).toStrictEqual([]);
      const [dialog] = w.dialogs;
      expect(dialog!.text).toContain('“a” is deleted for good');
      expect(dialog!.text).toContain('[Also delete the session it started]');
      expect(await dialog!.copies(false)).toBe(
        'Files its agent wrote in the folder stay.\n\nThe agent (alpha) deletes its own copy too.',
      );
      dialog!.yes(false);
      await settle();
      expect(w.log).toStrictEqual([
        'delete.ask here a',
        'left a',
        'delete here a',
        'refresh ',
        'say Session deleted',
      ]);
      w.log.length = 0;
      dialog!.yes(true);
      await settle();
      expect(w.log[1]).toBe('delete here a,b');
    });

    await it('stops one that works only when the question said so', async () => {
      const w = world([local('a')], [], () => undefined, ['a']);
      w.it.delete('a');
      expect(w.dialogs[0]!.text).toContain('It works right now, and is stopped.');
      w.dialogs[0]!.yes(false);
      await settle();
      expect(w.log).toContain('delete here a stop');
      const began = world([local('a')], [], (op) =>
        op === 'delete' ? { done: [], busy: ['a'] } : undefined,
      );
      began.it.delete('a');
      began.dialogs[0]!.yes(false);
      await settle();
      expect(began.log.at(-1)).toBe('tell It could not be deleted: It has started to work. Try again.');
    });

    await it('stops only what the question named, device by device', async () => {
      const w = world([local('a')], [there('r', { parent: 'a', parentDevice: 'here' })], () => undefined, [
        'a',
      ]);
      w.it.delete('a');
      await w.dialogs[0]!.copies(true);
      w.dialogs[0]!.yes(true);
      await settle();
      expect(w.log).toContain('delete here a stop');
      expect(w.log).toContain('delete dev-b r');
    });

    await it('tells what stayed', async () => {
      const w = world([local('a')], [], (op) =>
        op === 'delete' ? { done: ['a'], kept: [{ id: 'a', agent: 'alpha', why: 'refused' }] } : undefined,
      );
      w.it.delete('a');
      await w.dialogs[0]!.copies(false);
      w.dialogs[0]!.yes(false);
      await settle();
      expect(w.log.at(-1)).toBe('tell The agent (alpha) still has its own copy: refused');
      // The question said already that it stays: that is no news.
      const known = world([local('a')], [], (op) =>
        op === 'delete'
          ? { done: ['a'], kept: [{ id: 'a', agent: 'alpha', why: 'cannot' }] }
          : [{ id: 'a', agent: 'alpha', agentDeletes: false }],
      );
      known.it.delete('a');
      await known.dialogs[0]!.copies(false);
      known.dialogs[0]!.yes(false);
      await settle();
      expect(known.log.at(-1)).toBe('say Session deleted');
    });

    await it('tells what stayed when nobody could say so before', async () => {
      const w = world([local('a')], [], (op) => {
        if (op === 'delete.ask') throw new Error('no answer');
        return op === 'delete'
          ? { done: ['a'], kept: [{ id: 'a', agent: 'alpha', why: 'gone' }] }
          : undefined;
      });
      w.it.delete('a');
      expect(await w.dialogs[0]!.copies(false)).toBe(
        'Files its agent wrote in the folder stay.\n\nThe agent (alpha) could not be asked, so its own copy may stay.',
      );
      w.dialogs[0]!.yes(false);
      await settle();
      expect(w.log.at(-1)).toBe('tell The agent (alpha) still has its own copy: gone');
    });

    await it('says what becomes of the files in the folder, and never both', async () => {
      const one = (folder?: FolderAtStake) => ({
        id: 'a',
        agent: 'a',
        agentDeletes: true,
        ...(folder && { folder }),
      });
      const stays = 'Files its agent wrote in the folder stay.';
      expect(folderText([one()])).toBe(stays);
      const saved = folderText([one({ what: 'saved', commits: 1, files: 2 })]);
      expect(saved).toContain('Its saved working folder goes too, with 1 commit and 2 changed files');
      expect(saved).not.toContain('stay');
      expect(folderText([one({ what: 'stays', commits: 0, files: 0 })])).toContain(
        'Its working folder stays',
      );
      const both = [
        one({ what: 'there', commits: 1, files: 0 }),
        one({ what: 'saved', commits: 1, files: 3 }),
      ];
      expect(folderText(both)).toContain('2 working folders go too. 2 commits and 3 changed files');
      expect(folderText([...both, one()])).toContain('Files in other folders stay.');
    });

    await it('says it when the agent keeps its copy, or cannot be asked', async () => {
      const text = agentCopyText([
        { id: 'a', agent: 'alpha', agentDeletes: false },
        { id: 'b', agent: 'beta', agentDeletes: null },
      ]);
      expect(text).toContain('The agent (alpha) cannot delete its own copy');
      expect(text).toContain('The agent (beta) could not be asked');
      const { body } = deleteQuestion({
        label: 'a',
        below: 0,
        works: false,
        alsoOn: ['Tablet'],
        unreachable: ['Phone'],
      });
      expect(body).toContain('Phone cannot be reached');
      expect(body).toContain('Its copy on Tablet goes too.');
    });
  });
};
