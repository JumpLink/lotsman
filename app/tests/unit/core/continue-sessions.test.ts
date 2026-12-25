/**
 * Going on with interrupted sessions (ADR 0045): the line they stand in, what each agent is told, the
 * question about Auto, the offer after a quit and stopping all of it. Fakes only, no window, no agent.
 */

import { describe, expect, it } from '@gjsify/unit';

import { ContinuationQueue } from '../../../src/core/continuation-queue.ts';
import { continuationText, withoutMessages } from '../../../src/core/continuation-text.ts';
import {
  beginIn,
  ContinueSessions,
  stopAllConfirmation,
  type ContinueChat,
  type ContinuePorts,
  type ContinueRecord,
} from '../../../src/core/continue-sessions.ts';
import { TRIAL_MS } from '../../../src/core/death-count.ts';
import type { InterruptedEntry, Interruption } from '../../../src/core/interrupted.ts';

/** Every promise callback that is ready, and those they made ready. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const cut = (id: string, over: Partial<InterruptedEntry> = {}): InterruptedEntry => ({
  id,
  at: Date.now(),
  work: ['turn'],
  ...over,
});

const left = (over: Partial<Interruption>): Interruption => ({
  ended: 'died',
  open: null,
  complete: true,
  go: [],
  oneByOne: new Set(),
  offer: [],
  skipped: [],
  lost: [],
  awaited: [],
  autoHolders: [],
  notices: {},
  ...over,
});

const record = (id: string, over: Partial<ContinueRecord> = {}): ContinueRecord => ({
  id,
  title: `Title ${id}`,
  moved: false,
  ...over,
});

function world(records: readonly ContinueRecord[], over: Partial<ContinuePorts> = {}) {
  const calls: string[] = [];
  const sent = new Map<string, string>();
  const running = new Set<string>();
  const chats = new Set<string>();
  const notices = new Map<string, string>();
  const gates = new Map<string, () => void>();
  const ports: ContinuePorts = {
    version: 'v2',
    journal: {
      carry: (entries) => void calls.push(`carry ${entries.map(({ id }) => id).join()}`),
      drop: (id) => void calls.push(`drop ${id}`),
      continuing: (id) => void calls.push(`continuing ${id}`),
      settled: (id) => void calls.push(`settled ${id}`),
      stand: (entry, why) => void calls.push(`stand ${entry.id} ${why}`),
      keepLost: (lost) => void calls.push(`lost ${lost.map(({ id }) => id).join()}`),
    },
    records: () => records,
    room: () => true,
    begin: (id, text, auto) => {
      calls.push(`begin ${id}${auto ? ' auto' : ''}`);
      sent.set(id, text);
      return new Promise((done) =>
        gates.set(id, () => {
          running.add(id);
          chats.add(id);
          done();
        }),
      );
    },
    running: (id) => running.has(id),
    setMode: (id, mode) => void calls.push(`${mode} ${id}`),
    open: (id) => chats.has(id),
    cancel: (id) => {
      running.delete(id);
      calls.push(`cancel ${id}`);
    },
    note: (id, text) => void calls.push(`note ${id}: ${text}`),
    takeNotices: (id) => {
      const text = notices.get(id) ?? null;
      notices.delete(id);
      return text;
    },
    missingFolder: () => null,
    notContinued: (id, facts) =>
      void calls.push(`told of ${id}${facts.asked ? ' asked' : ''}${facts.folder ? ` ${facts.folder}` : ''}`),
    autoAfterRestart: () => false,
    onChange: () => {},
    log: () => {},
    ...over,
  };
  const up = async (id: string) => {
    gates.get(id)?.();
    await settle();
  };
  return { it: new ContinueSessions(ports), calls, sent, running, chats, notices, up };
}

const begun = (calls: readonly string[]) => calls.filter((call) => call.startsWith('begin'));

export default async () => {
  await describe('continue: the line', async () => {
    await it('starts two at a time, in order, and each session once', async () => {
      const w = world(['a', 'b', 'c', 'd'].map((id) => record(id)));
      w.it.take(left({ go: ['a', 'b', 'c', 'd'].map((id) => cut(id)) }));
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin a', 'begin b']);
      expect([...w.it.marks().keys()]).toStrictEqual(['a', 'b', 'c', 'd']);
      // Their chats are idle until the mode is confirmed; the window keeps them meanwhile.
      expect(['a', 'b', 'c'].map((id) => w.it.beginning(id))).toStrictEqual([true, true, false]);
      await w.up('b');
      expect(begun(w.calls)).toStrictEqual(['begin a', 'begin b', 'begin c']);
      expect(w.it.view.progress?.started).toBe(1);
      for (const id of ['a', 'c', 'd']) await w.up(id);
      expect(begun(w.calls).length).toBe(4);
      expect(w.it.marks().size).toBe(0);
      expect(w.calls.indexOf('continuing a') < w.calls.indexOf('begin a')).toBe(true);
    });

    await it('leaves one alone that moved to another device while it waited', async () => {
      const records = ['a', 'b', 'c'].map((id) => record(id));
      const w = world(records);
      w.it.take(left({ go: ['a', 'b', 'c'].map((id) => cut(id)) }));
      await settle();
      records[2] = record('c', { moved: true });
      await w.up('a');
      expect(begun(w.calls)).toStrictEqual(['begin a', 'begin b']);
      expect(w.calls).toContain('drop c');
      expect(w.it.marks().has('c')).toBe(false);
    });

    await it('waits for memory instead of failing, and looks again', async () => {
      let room = false;
      const looks: (() => void)[] = [];
      const started: string[] = [];
      const queue = new ContinuationQueue({
        room: () => room,
        start: async (id) => void started.push(id),
        later: (run) => void looks.push(run),
      });
      queue.add(['a', 'b']);
      await settle();
      expect(started.length).toBe(0);
      expect(queue.shortOfMemory).toBe(true);
      expect(looks.length).toBe(1);
      room = true;
      looks[0]!();
      await settle();
      expect(started).toStrictEqual(['a', 'b']);
      expect(queue.left).toBe(0);
    });

    await it('one that cannot go on says so, is marked, its parent is told, and the rest goes on', async () => {
      const w = world([record('bad'), record('good')]);
      const ports = w.it;
      const failing = world([record('bad'), record('good')], {
        begin: async (id) => {
          if (id === 'bad') throw new Error('its agent did not start');
          w.calls.push(`begin ${id}`);
        },
      });
      expect(ports.view.progress).toBe(null);
      failing.it.take(left({ go: [cut('bad'), cut('good')] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin good']);
      expect(
        failing.calls.some((call) => call.startsWith('note bad') && call.includes('did not start')),
      ).toBe(true);
      expect(failing.calls).toContain('told of bad');
      expect(failing.it.marks().get('bad')).toBe('stuck');
      failing.it.seen('bad');
      expect(failing.it.marks().size).toBe(0);
    });

    await it('leaves alone what moved away, is unknown, or where the person went on already', async () => {
      const w = world([record('moved', { moved: true }), record('mine')]);
      w.running.add('mine');
      w.it.take(left({ go: [cut('moved'), cut('unknown'), cut('mine')] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual([]);
      expect(w.calls).toContain('drop mine');
    });

    await it('says why a session Lotsman keeps dying with stands still', async () => {
      const w = world([record('a')]);
      w.it.take(left({ skipped: [{ entry: cut('a'), why: 'crash' }] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual([]);
      expect(w.calls.some((call) => call.startsWith('note a') && call.includes('more than once'))).toBe(true);
      expect(w.it.marks().get('a')).toBe('stuck');
    });

    await it('suspects go last and one at a time, the next one once that one is off trial', async () => {
      const looks: (() => void)[] = [];
      let now = 0;
      const w = world(
        ['a', 'b', 'c', 'd'].map((id) => record(id)),
        {
          later: (run) => void looks.push(run),
          now: () => now,
        },
      );
      const look = async () => {
        for (const run of looks.splice(0)) run();
        await settle();
      };
      w.it.take(left({ go: ['a', 'b', 'c', 'd'].map((id) => cut(id)), oneByOne: new Set(['a', 'b', 'c']) }));
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin d']);
      await w.up('d');
      expect(begun(w.calls)).toStrictEqual(['begin d', 'begin a']);
      await w.up('a');
      await look();
      expect(begun(w.calls).length).toBe(2);
      expect(w.it.view.progress?.oneAtATime).toBe(true);
      now = TRIAL_MS;
      await look();
      expect(begun(w.calls).at(-1)).toBe('begin b');
      await w.up('b');
      await look();
      expect(begun(w.calls).at(-1)).toBe('begin b');
      // Its turn is over, so it cannot be the one any more.
      w.running.delete('b');
      await look();
      expect(begun(w.calls).at(-1)).toBe('begin c');
      expect(w.it.view.progress?.oneAtATime).toBe(false);
    });
  });

  await describe('continue: sessions that stand still', async () => {
    const standing = () => [
      { entry: cut('a', { asked: 'Bash', deaths: 2 }), why: 'crash' as const },
      { entry: cut('b'), why: 'old' as const },
    ];

    await it('are one notice, on record until the person dealt with it', async () => {
      const w = world([record('a'), record('b'), record('c')], {
        begin: () => Promise.reject(new Error('its agent did not start')),
      });
      w.it.take(left({ skipped: standing(), go: [cut('c')] }));
      await settle();
      const { standing: view } = w.it.view;
      expect(view?.titles).toStrictEqual(['Title a', 'Title b', 'Title c']);
      expect([view?.why, view?.canGoOn, view?.first]).toStrictEqual([null, true, 'a']);
      for (const call of ['stand a crash', 'stand b old', 'stand c failed']) expect(w.calls).toContain(call);
      // Looking at one is not dealing with it.
      w.it.seen('a');
      expect(w.it.view.standing?.titles.length).toBe(3);
      w.it.dismissStanding();
      expect(w.it.view.standing).toBe(null);
      for (const id of ['a', 'b', 'c']) expect(w.calls).toContain(`drop ${id}`);
    });

    await it('go on at the tap, each with what it had asked, in Manual', async () => {
      const w = world([record('a'), record('b')]);
      w.it.take(left({ skipped: standing() }));
      await settle();
      w.it.goOnStanding();
      await settle();
      expect(w.it.view.standing).toBe(null);
      expect(w.it.view.lost.length).toBe(0);
      expect(w.calls).toContain('carry a,b');
      // The suspect waits for the other one.
      expect(begun(w.calls)).toStrictEqual(['begin b']);
      await w.up('b');
      expect(begun(w.calls)).toStrictEqual(['begin b', 'begin a']);
      expect(w.sent.get('a')).toContain('Bash');
    });

    await it('no notice wakes one Lotsman kept dying with, not even once the notice is dismissed', async () => {
      const w = world([record('a'), record('b')]);
      w.it.take(left({ skipped: standing() }));
      await settle();
      expect(['a', 'b'].map((id) => w.it.leavesNotices(id))).toStrictEqual([true, false]);
      w.it.dismissStanding();
      expect(w.it.leavesNotices('a')).toBe(true);
      // The person wrote to it, so it works like any other again.
      w.running.add('a');
      w.it.observe();
      expect(w.it.leavesNotices('a')).toBe(false);
    });

    await it('one an earlier start found is shown again, and nobody is told a second time', async () => {
      const w = world([record('a')]);
      w.it.take(left({ skipped: [{ entry: cut('a'), why: 'crash', known: true }] }));
      await settle();
      expect(w.it.view.standing?.why).toBe('crash');
      expect(w.calls.some((call) => /^(note|told)/.test(call))).toBe(false);
    });

    await it('one that works again for the person leaves the notice', async () => {
      const w = world([record('a'), record('b')]);
      w.it.take(left({ skipped: standing() }));
      w.running.add('a');
      w.it.observe();
      expect(w.it.view.standing?.titles).toStrictEqual(['Title b']);
    });

    await it('one without its folder stays in it, and alone there offers nothing to go on with', async () => {
      const w = world([record('a'), record('b')], {
        missingFolder: (id) => (id === 'a' ? '~/work/tree' : null),
      });
      w.it.take(left({ skipped: standing() }));
      w.it.goOnStanding();
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin b']);
      expect(w.it.view.standing?.titles).toStrictEqual(['Title a']);
      expect(w.it.view.standing?.canGoOn).toBe(false);
    });

    await it('what the person declined or stopped is none of them', async () => {
      const w = world([record('a')]);
      w.it.take(left({ ended: 'quit', offer: [cut('a')] }));
      w.it.declineOffer();
      expect(w.it.view.standing).toBe(null);
    });

    await it('a start that fails keeps the notices that went with it for the next try', async () => {
      let fails = true;
      const w = world([record('a')], {
        begin: async (id, text) => {
          if (fails) throw new Error('no');
          w.sent.set(id, text);
        },
      });
      w.notices.set('a', 'c is done');
      w.it.take(left({ go: [cut('a')] }));
      await settle();
      fails = false;
      w.it.goOnStanding();
      await settle();
      expect(w.sent.get('a')).toContain('c is done');
    });

    await it('an instance that was replaced touches nothing any more', async () => {
      const w = world(['a', 'b', 'c'].map((id) => record(id)));
      w.it.take(left({ go: ['a', 'b', 'c'].map((id) => cut(id)) }));
      await settle();
      w.it.close();
      const before = w.calls.length;
      await w.up('a');
      await w.up('b');
      expect(w.calls.length).toBe(before);
    });
  });

  await describe('continue: a question the person had not answered', async () => {
    const asked = (id: string, over: Partial<InterruptedEntry> = {}) =>
      cut(id, { asked: 'EnterWorktree', ...over });

    await it('is shown outside the chat when the session cannot go on, with which, what and why', async () => {
      const w = world([record('a')], {
        begin: () => Promise.reject(new Error('its agent did not start')),
      });
      w.it.take(left({ go: [asked('a')] }));
      await settle();
      const [lost, ...more] = w.it.view.lost;
      expect(more.length).toBe(0);
      expect([lost?.id, lost?.title, lost?.asked]).toStrictEqual(['a', 'Title a', 'EnterWorktree']);
      expect(lost?.why).toContain('did not start');
      expect(w.calls).toContain('lost a');
      expect(w.calls).toContain('told of a asked');
      expect(w.calls.some((call) => call.startsWith('note a') && call.includes('EnterWorktree'))).toBe(true);
    });

    await it('one that asked nothing leaves no card', async () => {
      const w = world([record('a')], { begin: () => Promise.reject(new Error('no')) });
      w.it.take(left({ go: [cut('a')] }));
      await settle();
      expect(w.it.view.lost.length).toBe(0);
      expect(w.calls).toContain('told of a');
    });

    await it('is shown when it is not continued: too old, cut off twice, declined, stopped', async () => {
      const w = world([record('old'), record('twice'), record('no')]);
      w.it.take(
        left({
          ended: 'quit',
          offer: [asked('no')],
          skipped: [
            { entry: asked('old', { asked: 'Bash' }), why: 'old' },
            { entry: asked('twice', { asked: 'Bash' }), why: 'crash' },
          ],
        }),
      );
      await settle();
      expect(w.it.view.lost.map(({ id }) => id)).toStrictEqual(['old', 'twice']);
      w.it.declineOffer();
      expect(w.it.view.lost.map(({ id }) => id)).toStrictEqual(['old', 'twice', 'no']);
      const all = ['a', 'b', 'c'];
      const line = world(all.map((id) => record(id)));
      line.it.take(left({ go: all.map((id) => asked(id)) }));
      await settle();
      line.it.stopAll();
      expect(line.it.view.lost.map(({ id }) => id)).toStrictEqual(['c']);
    });

    await it('stays until the chat was opened or the card dismissed', async () => {
      const w = world([record('a'), record('b')], { begin: () => Promise.reject(new Error('no')) });
      w.it.take(left({ go: [asked('a'), asked('b')] }));
      await settle();
      w.it.dismiss();
      expect(w.it.view.lost.length).toBe(2);
      w.it.seen('a');
      expect(w.it.view.lost.map(({ id }) => id)).toStrictEqual(['b']);
      w.it.dismissLost('b');
      expect(w.it.view.lost.length).toBe(0);
      expect(w.calls.filter((call) => call.startsWith('lost ')).pop()).toBe('lost ');
    });

    await it('one an earlier start could not go on with is shown again, unless its session is gone', async () => {
      const w = world([record('a'), record('away', { moved: true })]);
      const lost = (id: string) => ({ id, asked: 'Bash', why: 'Its folder is gone.', at: 1 });
      w.it.take(left({ lost: [lost('a'), lost('away'), lost('deleted')] }));
      expect(w.it.view.lost.map(({ id, why }) => `${id}: ${why}`)).toStrictEqual(['a: Its folder is gone.']);
      expect(begun(w.calls)).toStrictEqual([]);
      w.running.add('a');
      w.it.observe();
      expect(w.it.view.lost.length).toBe(0);
    });

    await it('the agent is told that it was not answered, is no yes, and may be asked again', async () => {
      const w = world([record('a'), record('b')]);
      w.it.take(left({ go: [asked('a'), cut('b')] }));
      await settle();
      const text = w.sent.get('a')!;
      expect(text).toContain('EnterWorktree');
      expect(text).toContain('was not answered');
      expect(text).toContain('not a yes');
      expect(text).toContain('ask again');
      expect(w.sent.get('b')!.includes('not answered')).toBe(false);
      await w.up('a');
      expect(w.it.view.lost.length).toBe(0);
    });
  });

  await describe('continue: a folder that is gone', async () => {
    const gone = { missingFolder: (id: string) => (id === 'a' ? '~/work/tree' : null) };

    await it('is found before the agent starts and before the attempt is on record', async () => {
      const w = world([record('a'), record('b')], gone);
      w.it.take(left({ go: [cut('a', { asked: 'EnterWorktree' }), cut('b')] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin b']);
      expect(w.calls.includes('continuing a')).toBe(false);
      expect(w.calls).toContain('drop a');
      expect(w.calls.filter((call) => call.startsWith('note a')).length).toBe(1);
      expect(w.it.view.lost[0]?.why).toContain('~/work/tree');
      expect(w.calls).toContain('told of a asked ~/work/tree');
      expect(w.it.marks().get('a')).toBe('stuck');
    });

    await it('its parent is not told that it goes on', async () => {
      const w = world([record('p'), record('a', { parent: 'p' }), record('b', { parent: 'p' })], gone);
      w.it.take(left({ go: [cut('p'), cut('a'), cut('b')] }));
      await settle();
      expect(w.sent.get('p')).toContain('Title b');
      expect(w.sent.get('p')!.includes('Title a')).toBe(false);
      expect(w.calls.indexOf('told of a ~/work/tree') < w.calls.indexOf('begin p')).toBe(true);
      expect(w.it.view.progress?.total).toBe(2);
    });

    await it('keeps the notices that wait for the session', async () => {
      const w = world([record('a')], gone);
      w.notices.set('a', 'Synthetic notice.');
      w.it.take(left({ go: [cut('a')] }));
      await settle();
      expect(w.notices.get('a')).toBe('Synthetic notice.');
    });

    await it('goes on where it was cut off once the person gave the folder back, in Manual and once', async () => {
      const w = world([record('a')], { ...gone, autoAfterRestart: () => true });
      w.notices.set('a', 'Synthetic notice.');
      w.it.take(left({ go: [cut('a', { asked: 'EnterWorktree', ranAuto: true })] }));
      await settle();
      expect(w.it.view.lost[0]?.folder).toBe(true);
      // That card has the way on, so the notice does not name it as well.
      expect(w.it.view.standing).toBe(null);
      // The tap opens the chat first.
      w.it.seen('a');
      expect(w.it.folderBack('a')).toBe(true);
      expect(begun(w.calls)).toStrictEqual(['begin a']);
      for (const part of ['EnterWorktree', 'not a yes', 'Synthetic notice.'])
        expect(w.sent.get('a')).toContain(part);
      await w.up('a');
      expect(w.calls.includes('auto a')).toBe(false);
      expect([w.it.marks().size, w.it.view.lost.length]).toStrictEqual([0, 0]);
      expect(w.it.folderBack('a')).toBe(false);
    });

    await it('a question from an earlier start still says what was asked', async () => {
      const w = world([record('a'), record('b')], gone);
      const lost = { asked: 'Bash', why: 'Gone.', at: 1 };
      w.it.take(
        left({
          lost: [
            { id: 'a', folder: true, ...lost },
            { id: 'b', ...lost },
          ],
        }),
      );
      w.it.seen('a');
      w.it.seen('b');
      expect([w.it.folderBack('a'), w.it.folderBack('b')]).toStrictEqual([true, false]);
      expect(w.sent.get('a')).toContain('Bash');
    });

    await it('a message that would have woken it goes along then', async () => {
      const w = world([record('p'), record('a', { parent: 'p' })], {
        missingFolder: (id) => (id === 'p' ? '~/work/tree' : null),
      });
      w.it.take(left({ go: [cut('a')] }));
      await settle();
      expect(w.it.wake('p', 'Session a: finished.')).toBe(true);
      await settle();
      expect(w.it.folderBack('p')).toBe(true);
      expect(w.sent.get('p')).toBe('Session a: finished.');
    });

    await it('where nothing was cut off, or the person went on, there is nothing to go on with', async () => {
      const w = world([record('a'), record('b')], gone);
      expect(w.it.folderBack('b')).toBe(false);
      w.it.take(left({ go: [cut('a')] }));
      await settle();
      w.running.add('a');
      w.it.observe();
      expect(w.it.folderBack('a')).toBe(false);
    });

    await it('wakes nobody for a message either', async () => {
      const w = world([record('a')], gone);
      w.it.take(left({ skipped: [{ entry: cut('a'), why: 'old' }] }));
      expect(w.it.wake('a', 'Synthetic message.')).toBe(true);
      await settle();
      expect(begun(w.calls)).toStrictEqual([]);
      expect(w.calls.some((call) => call.startsWith('note a') && call.includes('~/work/tree'))).toBe(true);
    });
  });

  await describe('continue: what the agent is told', async () => {
    await it('what happened, and to look before repeating', () => {
      const text = continuationText({ version: 'v2', ended: 'died', work: ['turn'] });
      expect(text).toContain('v2');
      expect(text).toContain('did not finish');
      expect(text).toContain('Check the current state');
      const tasks = continuationText({ version: 'v2', ended: 'restart', work: ['tasks'] });
      expect(tasks).toContain('was restarted');
      expect(tasks).toContain('background work');
    });

    await it('a parent learns which children go on, a child that its parent does', async () => {
      const w = world([record('p'), record('c', { parent: 'p' }), record('other', { parent: 'p' })]);
      w.it.take(left({ go: [cut('p'), cut('c')] }));
      await settle();
      expect(w.sent.get('p')).toContain('"Title c" (c)');
      expect(w.sent.get('p')!.includes('Title other')).toBe(false);
      expect(w.sent.get('c')).toContain('"Title p"');
    });

    await it('messages and notices that waited are delivered, alone when nothing else was cut off', async () => {
      const w = world([record('a'), record('idle')]);
      const waiting = left({
        go: [cut('a', { work: ['messages'], messages: '[From session "x" on this device]\nhello' })],
        notices: { idle: ['Session y: finished.'] },
      });
      w.it.take(waiting, () => w.notices.set('idle', 'Session y: finished.'));
      await settle();
      expect(w.sent.get('a')).toBe('[From session "x" on this device]\nhello');
      expect(w.sent.get('idle')).toBe('Session y: finished.');
    });

    await it("what is delivered leaves the person's entry, their own words stay", () => {
      expect(withoutMessages('msg\n\nmine', 'msg')).toBe('mine');
      expect(withoutMessages('mine', 'msg')).toBe('mine');
      expect(withoutMessages('msg', 'msg')).toBe('');
    });
  });

  await describe('continue: Auto is asked once, never assumed', async () => {
    const both = left({ go: [cut('a', { ranAuto: true }), cut('b'), cut('c', { ranAuto: true })] });
    const records = ['a', 'b', 'c'].map((id) => record(id));

    await it('everything starts in Manual while the question is open', async () => {
      const w = world(records);
      w.it.take(both);
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin a', 'begin b']);
      expect(w.it.view.auto).toStrictEqual(['Title a', 'Title c']);
    });

    await it('a yes covers the named sessions only, started or not', async () => {
      const w = world(records);
      w.it.take(both);
      await settle();
      await w.up('b');
      w.it.answerAuto(true);
      await w.up('a');
      await w.up('c');
      expect(w.calls.filter((call) => call.startsWith('auto')).sort()).toStrictEqual(['auto a', 'auto c']);
      expect(w.it.view.auto).toBe(null);
    });

    await it('a parent at rest is asked about too, and a notice wakes it in Manual until the yes', async () => {
      const w = world([record('p'), record('q'), record('c', { parent: 'p' }), record('d', { parent: 'q' })]);
      w.it.take(left({ go: [cut('c')], awaited: ['d'], autoHolders: ['p', 'q'] }));
      await settle();
      expect(w.it.view.auto).toStrictEqual(['Title q', 'Title p']);
      expect(w.calls.filter((call) => call.startsWith('manual'))).toStrictEqual(['manual q', 'manual p']);
      expect(w.it.wake('p', 'c is done')).toBe(true);
      expect(w.it.holds('p')).toBe(true);
      expect(w.sent.get('p')).toBe('c is done');
      w.it.answerAuto(true);
      await w.up('p');
      expect(w.it.wake('q', 'd is done')).toBe(true);
      expect(begun(w.calls)).toStrictEqual(['begin c', 'begin p', 'begin q auto']);
      expect(w.calls.includes('auto p')).toBe(true);
      expect(w.it.wake('p', 'again')).toBe(false);
      expect(w.it.wake('c', 'not one of them')).toBe(false);
    });

    await it('a parent where the person went on is theirs again', async () => {
      const w = world([record('p'), record('c', { parent: 'p' })]);
      w.it.take(left({ go: [cut('c')], autoHolders: ['p'] }));
      w.running.add('p');
      w.it.observe();
      expect(w.it.view.auto).toBeNull();
      expect(w.it.wake('p', 'c is done')).toBe(false);
    });

    await it('a message from an agent does not start a waiting session, nor any of them in the default', async () => {
      const w = world(['a', 'b', 'c', 'old', 'other'].map((id) => record(id)));
      w.it.take(
        left({ go: ['a', 'b', 'c'].map((id) => cut(id)), skipped: [{ entry: cut('old'), why: 'old' }] }),
      );
      await settle();
      // In the line: the window keeps the message with its notices.
      expect(w.it.holds('c')).toBe(true);
      expect(w.it.wake('c', 'a word')).toBe(false);
      // Not continued by itself, but a message wakes it, in Manual.
      expect(w.it.wake('old', 'a word')).toBe(true);
      // Never touched by this start: as ever.
      expect(w.it.wake('other', 'a word')).toBe(false);
      expect(begun(w.calls)).toStrictEqual(['begin a', 'begin b', 'begin old']);
    });

    await it('one whose chat was retired comes back in Manual until a yes', async () => {
      const w = world([record('a')]);
      w.it.take(left({ go: [cut('a', { ranAuto: true })] }));
      await settle();
      await w.up('a');
      expect(w.it.wake('a', 'to the open chat')).toBe(false);
      expect(w.it.staysManual('a')).toBe(true);
      w.running.delete('a');
      w.chats.delete('a');
      expect(w.it.wake('a', 'its child is done')).toBe(true);
      await w.up('a');
      expect(begun(w.calls)).toStrictEqual(['begin a', 'begin a']);
      w.it.answerAuto(true);
      w.chats.delete('a');
      expect(w.it.staysManual('a')).toBe(false);
      expect(w.it.wake('a', 'after the yes')).toBe(false);
    });

    await it('a no leaves them in Manual', async () => {
      const w = world(records);
      w.it.take(both);
      w.it.answerAuto(false);
      for (const id of ['a', 'b', 'c']) await (settle(), w.up(id));
      expect(w.calls.some((call) => call.includes('auto'))).toBe(false);
    });
  });

  await describe('continue: the person chose Auto after every restart', async () => {
    const on = { autoAfterRestart: () => true };
    const autos = (calls: readonly string[]) => calls.filter((call) => /^auto |^begin .* auto$/.test(call));

    await it('exactly the sessions that ran in Auto go on in it, without a question', async () => {
      const w = world(
        ['a', 'b', 'c'].map((id) => record(id)),
        on,
      );
      w.it.take(left({ go: [cut('a', { ranAuto: true }), cut('b'), cut('c', { ranAuto: true })] }));
      await settle();
      for (const id of ['a', 'b', 'c']) await w.up(id);
      expect(begun(w.calls)).toStrictEqual(['begin a auto', 'begin b', 'begin c auto']);
      expect(w.it.view.auto).toBe(null);
      expect(w.it.view.progress!.auto).toStrictEqual(['Title a', 'Title c']);
      expect(w.it.staysManual('b')).toBe(true);
      expect(w.calls.includes('auto b')).toBe(false);
    });

    await it('a supervised session never does, whatever the record says', async () => {
      for (const over of [on, {}]) {
        const w = world([record('a', { supervised: true })], over);
        w.it.take(left({ go: [cut('a', { ranAuto: true })] }));
        await settle();
        await w.up('a');
        expect(autos(w.calls)).toStrictEqual([]);
        expect(w.it.view.auto).toBe(null);
      }
    });

    await it('a parent at rest is woken in Auto when it ran in it, another one in Manual', async () => {
      const w = world(
        [record('p'), record('q'), record('c', { parent: 'p' }), record('d', { parent: 'q' })],
        on,
      );
      w.it.take(left({ go: [cut('c')], awaited: ['d'], autoHolders: ['p'] }));
      await settle();
      expect(w.it.view.auto).toBe(null);
      expect(w.it.restsInAuto('p')).toBe(true);
      expect(w.it.restsInAuto('q')).toBe(false);
      expect(w.it.wake('p', 'c is done')).toBe(true);
      expect(w.it.wake('q', 'd is done')).toBe(true);
      expect(begun(w.calls)).toStrictEqual(['begin c', 'begin p auto', 'begin q']);
    });

    await it('someone with nothing but notices to read goes on in Auto when it ran in it', async () => {
      const w = world([record('p')], on);
      w.notices.set('p', 'c is done');
      w.it.take(left({ notices: { p: ['c is done'] }, autoHolders: ['p'] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin p auto']);
    });

    await it('one that is not continued by itself is not put into Auto by a message', async () => {
      const w = world([record('twice')], on);
      w.it.take(left({ skipped: [{ entry: cut('twice'), why: 'crash' }] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual([]);
      expect(w.it.wake('twice', 'a word')).toBe(true);
      expect(begun(w.calls)).toStrictEqual(['begin twice']);
    });

    await it('after a quit the tap is still needed, and says what it does', async () => {
      const w = world([record('a'), record('b')], on);
      w.it.take(left({ ended: 'quit', offer: [cut('a', { ranAuto: true }), cut('b')] }));
      await settle();
      expect(begun(w.calls)).toStrictEqual([]);
      expect(w.it.view.offeredAuto).toBe(true);
      w.it.acceptOffer();
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin a auto', 'begin b']);
    });

    await it('one the person did not want to go on is woken in Manual', async () => {
      const w = world([record('a'), record('b'), record('c')], on);
      w.it.take(left({ go: ['a', 'b', 'c'].map((id) => cut(id, { ranAuto: true })) }));
      await settle();
      w.it.stopAll();
      expect(w.it.wake('c', 'a word')).toBe(true);
      expect(begun(w.calls)).toStrictEqual(['begin a auto', 'begin b auto', 'begin c']);
    });

    await it('Manual chosen by the person in the chat ends it, for a parent at rest too', async () => {
      const w = world([record('p'), record('a'), record('b'), record('c', { parent: 'p' })], on);
      const ran = ['a', 'b', 'c'].map((id) => cut(id, { ranAuto: true }));
      w.it.take(left({ go: ran, autoHolders: ['p'] }));
      await settle();
      for (const id of ['p', 'a', 'c']) w.it.choseManual(id);
      await w.up('a');
      await w.up('b');
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin a auto', 'begin b auto', 'begin c']);
      // `a` was put into Manual while its agent came up, and is not taken back.
      expect(w.calls.includes('auto a')).toBe(false);
      expect(w.it.restsInAuto('p')).toBe(false);
      expect(w.it.wake('p', 'b is done')).toBe(true);
      expect(begun(w.calls).at(-1)).toBe('begin p');
    });

    await it('one that could not go on is woken in Manual later', async () => {
      const tried: boolean[] = [];
      const begin = (_id: string, _text: string, auto: boolean) => {
        tried.push(auto);
        return Promise.reject(new Error('no agent'));
      };
      const w = world([record('a')], { ...on, begin });
      w.it.take(left({ go: [cut('a', { ranAuto: true })] }));
      await settle();
      expect(w.it.wake('a', 'a word')).toBe(true);
      expect(tried).toStrictEqual([true, false]);
    });

    await it('the choice is read when they go on, not once at the start', async () => {
      let chosen = false;
      const w = world([record('a')], { autoAfterRestart: () => chosen });
      w.it.take(left({ ended: 'quit', offer: [cut('a', { ranAuto: true })] }));
      expect(w.it.view.offeredAuto).toBe(false);
      chosen = true;
      w.it.acceptOffer();
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin a auto']);
    });
  });

  await describe('continue: after a quit, and stopping', async () => {
    await it('offers all in one tap and starts nothing before it', async () => {
      const w = world([record('a'), record('b')]);
      w.it.take(left({ ended: 'quit', offer: [cut('a'), cut('b')] }));
      await settle();
      expect(w.it.view.offered).toBe(2);
      expect(w.it.holds('a')).toBe(true);
      expect(begun(w.calls)).toStrictEqual([]);
      w.it.acceptOffer();
      await settle();
      expect(begun(w.calls).length).toBe(2);
      expect(w.it.view.offered).toBe(0);
    });

    await it('a no drops them, and their notices do not wake them', async () => {
      const w = world([record('a')]);
      w.notices.set('a', 'Session y: finished.');
      w.it.take(left({ ended: 'quit', offer: [cut('a')] }));
      w.it.declineOffer();
      expect(w.calls).toContain('drop a');
      expect(w.notices.size).toBe(0);
      expect(w.it.holds('a')).toBe(false);
    });

    await it('a deleted session leaves the line and the cards', async () => {
      const w = world([record('a'), record('b')]);
      w.it.take(left({ ended: 'quit', offer: [cut('a'), cut('b')] }));
      w.it.deleted(new Set(['a']));
      expect(w.it.view.offered).toBe(1);
      expect(w.it.holds('a')).toBe(false);
      expect(w.calls).toContain('drop a');
      w.it.acceptOffer();
      await settle();
      expect(begun(w.calls)).toStrictEqual(['begin b']);
    });

    await it('Stop All says first how many it ends', async () => {
      expect(stopAllConfirmation(1).heading).toBe('Stop 1 Session?');
      const { heading, confirm, cancel } = stopAllConfirmation(7);
      expect([heading, confirm, cancel]).toStrictEqual(['Stop 7 Sessions?', 'Stop All', 'Cancel']);
    });

    await it('Stop All ends what was started and starts nothing more', async () => {
      const w = world(['a', 'b', 'c'].map((id) => record(id)));
      w.it.take(left({ go: ['a', 'b', 'c'].map((id) => cut(id)) }));
      await settle();
      await w.up('a');
      w.it.stopAll();
      // Its agent was still coming up when the person stopped everything.
      await w.up('b');
      await w.up('c');
      expect(w.calls).toContain('cancel a');
      expect(w.calls).toContain('cancel b');
      expect(w.running.size).toBe(0);
      expect(w.it.view.progress).toBe(null);
    });
  });

  await describe('continue: starting one chat', async () => {
    const fake = (over: Partial<Record<keyof ContinueChat, unknown>> = {}) => {
      const log: string[] = [];
      const chat = {
        permissionMode: 'auto',
        snapshot: { attachment: { status: 'attached' } },
        turnRunning: false,
        streamed: 0,
        sendReason: undefined,
        async setSessionMode(mode: 'manual' | 'auto') {
          log.push(mode);
          chat.permissionMode = mode;
        },
        send(text: string) {
          log.push(`${chat.permissionMode}: ${text}`);
          chat.streamed = 1;
          return 'sent';
        },
        ...over,
      };
      return { chat: chat as ContinueChat, log };
    };
    const now = () => Promise.resolve();

    await it('in Manual although the chat opened in Auto', async () => {
      const { chat, log } = fake();
      await beginIn(chat, 'go on', false, now);
      expect(log).toStrictEqual(['manual', 'manual: go on']);
    });

    await it('sends nothing when the mode did not take', async () => {
      const { chat, log } = fake({ setSessionMode: async () => {} });
      let error = '';
      await beginIn(chat, 'go on', false, now).catch((reason: Error) => (error = reason.message));
      expect(error).toContain('permission mode');
      expect(log.length).toBe(0);
    });

    await it('sends nothing when the host refuses the mode, although the chat reads Manual', async () => {
      const { chat, log } = fake({
        permissionMode: 'manual',
        setSessionMode: () => Promise.reject(new Error('unknown command')),
      });
      let error = '';
      await beginIn(chat, 'go on', false, now).catch((reason: Error) => (error = reason.message));
      expect(error).toContain('permission mode');
      expect(log.length).toBe(0);
    });

    await it('sends nothing before the host has answered', async () => {
      const { chat, log } = fake({ permissionMode: 'manual', setSessionMode: () => new Promise(() => {}) });
      let error = '';
      await beginIn(chat, 'go on', false, now).catch((reason: Error) => (error = reason.message));
      expect(error).toContain('permission mode');
      expect(log.length).toBe(0);
    });

    await it('an agent that does not start is an error with its reason', async () => {
      const { chat } = fake({ snapshot: { attachment: { status: 'failed', message: 'not logged in' } } });
      let error = '';
      await beginIn(chat, 'go on', false, now).catch((reason: Error) => (error = reason.message));
      expect(error).toBe('not logged in');
    });
  });
};
