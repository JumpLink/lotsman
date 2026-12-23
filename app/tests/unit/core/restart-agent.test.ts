/** "Restart Agent" in a row's menu (issue #433): what would be lost, and the words that say so. */
import { describe, expect, it } from '@gjsify/unit';

import type { LiveEntry } from '@lotsman/core';

import {
  restartAgent,
  restartConfirmation,
  restartLoss,
  restartOutcome,
  restartProblem,
  type RestartLoss,
} from '../../../src/core/restart-agent.ts';

const entry = (more: Partial<LiveEntry> = {}): LiveEntry => ({
  id: 'ses_fixture_restart',
  status: 'idle',
  viewers: 1,
  cards: [],
  agent: true,
  ...more,
});

export default async function run(): Promise<void> {
  await describe('restart agent', async () => {
    await it('an idle agent loses nothing, so nobody is asked', async () => {
      expect(restartLoss(entry())).toBe(null);
      expect(restartLoss(undefined)).toBe(null);
    });

    await it('a running turn and an open question lose the answer', async () => {
      expect(restartLoss(entry({ status: 'running' }))).toStrictEqual({ answer: true, tasks: [] });
      expect(restartLoss(entry({ status: 'waiting' }))).toStrictEqual({ answer: true, tasks: [] });
    });

    await it('background work is lost without a turn as well', async () => {
      expect(restartLoss(entry({ tasks: ['run the suite'] }))).toStrictEqual({
        answer: false,
        tasks: ['run the suite'],
      });
    });

    await it('says what is lost in the words of the other dialogs, and what stays', async () => {
      const both = restartConfirmation({ answer: true, tasks: ['a', 'b', 'c', 'd'] });
      expect(both.heading).toBe('Restart the Agent?');
      expect(both.body).toBe(
        'The running answer is stopped. This stops what it runs in the background: “a”, “b”, “c”, and more. ' +
          'The conversation stays.',
      );
      expect(both.confirm).toBe('Restart Agent');
      expect(restartConfirmation({ answer: true, tasks: [] }).body).toBe(
        'The running answer is stopped. The conversation stays.',
      );
    });

    await it('says that there is work even when nobody can name it', async () => {
      expect(restartConfirmation({ answer: false, tasks: [] }).body).toBe(
        'What the agent is doing now is stopped. The conversation stays.',
      );
    });

    /** A host that answers `outcomes` in turn, and what it was asked. */
    const hostOf = (looks: (readonly LiveEntry[])[], outcomes: unknown[]) => {
      const calls: boolean[] = [];
      const asked: RestartLoss[] = [];
      const host = {
        live: async () => (looks.length > 1 ? looks.shift()! : looks[0]!),
        restart: async (_id: string, stop: boolean) => {
          calls.push(stop);
          const next = outcomes.shift();
          if (next instanceof Error) throw next;
          return next;
        },
      };
      const ask = (yes: boolean) => async (loss: RestartLoss) => {
        asked.push(loss);
        return yes;
      };
      return { host, calls, asked, ask };
    };

    await it('restarts an idle agent at once', async () => {
      const h = hostOf([[entry()]], ['restarted']);
      expect(await restartAgent(h.host, 'ses_fixture_restart', h.ask(true))).toBe('restarted');
      expect(h.calls).toStrictEqual([false]);
      expect(h.asked.length).toBe(0);
    });

    await it('asks before it stops work, and a no leaves the agent alone', async () => {
      const no = hostOf([[entry({ status: 'running' })]], []);
      expect(await restartAgent(no.host, 'ses_fixture_restart', no.ask(false))).toBe('declined');
      expect(no.calls.length).toBe(0);
      const yes = hostOf([[entry({ status: 'running' })]], ['restarted']);
      expect(await restartAgent(yes.host, 'ses_fixture_restart', yes.ask(true))).toBe('restarted');
      expect(yes.calls).toStrictEqual([true]);
    });

    await it('asks about work that began after the look', async () => {
      const h = hostOf([[entry()], [entry({ tasks: ['run the suite'] })]], ['busy', 'restarted']);
      expect(await restartAgent(h.host, 'ses_fixture_restart', h.ask(true))).toBe('restarted');
      expect(h.calls).toStrictEqual([false, true]);
      expect(h.asked).toStrictEqual([{ answer: false, tasks: ['run the suite'] }]);
    });

    await it('a host that refuses, is gone or answers nonsense is a sentence, never a restart', async () => {
      const h = hostOf([[entry()]], [new Error('this device may not drive sessions here')]);
      expect(await restartAgent(h.host, 'ses_fixture_restart', h.ask(true))).toBe('unreachable');
      expect(restartOutcome({ ok: true })).toBe('unreachable');
      expect(restartProblem('unreachable')).not.toBe(null);
      expect(restartProblem('failed')).not.toBe(null);
      expect(restartProblem('restarted')).toBe(null);
      expect(restartProblem('none')).toBe(null);
    });
  });
}
