import { describe, expect, it } from '@gjsify/unit';

import type { TranscriptEntry } from '@lotsman/session';

import {
  CUT_OFF,
  TranscriptProjection,
  createThrottle,
  toTranscriptItems,
  type ThrottleSchedule,
} from '@lotsman/core';

const AT = '2026-09-30T10:00:00.000Z';

/** Synthetic lines only — the privacy rule keeps real transcripts out of tests. */
const line = (
  kind: TranscriptEntry['kind'],
  text: string,
  extra: Partial<TranscriptEntry> = {},
): TranscriptEntry => ({
  kind,
  text,
  at: AT,
  ...extra,
});

const tool = (id: string, text: string, status: 'pending' | 'completed'): TranscriptEntry =>
  line('tool', text, { toolCallId: id, sessionId: 's1', tool: { title: text, status } });

/** A transcript that exercises every branch: merged runs, prompts, tool folds, usage, blanks. */
const SAMPLE: TranscriptEntry[] = [
  line('user', 'hello', { prompt: true }),
  line('agent', 'first '),
  line('agent', 'answer'),
  tool('c1', 'Read a.ts', 'pending'),
  line('thought', 'hmm'),
  line('thought', 'more'),
  tool('c2', 'Read b.ts', 'pending'),
  tool('c1', 'Read a.ts', 'completed'),
  line('system', 'usage: 1'),
  line('system', 'usage: 2'),
  line('agent', '   '),
  line('agent', 'done'),
  line('user', 'again', { prompt: true }),
  line('user', 'queued', { prompt: true }),
  tool('c2', 'Read b.ts', 'completed'),
  line('host', 'note', { host: { type: 'x', icon: '' } }),
  line('host', 'note 2', { host: { type: 'x', icon: '' } }),
];

export default async () => {
  await describe('TranscriptProjection', async () => {
    const statusOf = (projection: TranscriptProjection, index: number) => {
      const item = projection.items[index];
      return item?.kind === 'tool' ? item.call?.status : undefined;
    };

    await it('a call that never ended is cut off once the next turn begins, and only then', async () => {
      const projection = new TranscriptProjection();
      projection.push([
        line('user', 'go', { prompt: true }),
        tool('a', 'build', 'completed'),
        tool('b', 'wait', 'pending'),
      ]);
      projection.push([line('user', 'and hurry', { prompt: true, steered: true })]);
      expect(statusOf(projection, 2)).toBe('pending');
      expect(projection.push([line('user', 'go on', { prompt: true })])).toStrictEqual([2, 4]);
      expect(statusOf(projection, 1)).toBe('completed');
      expect(statusOf(projection, 2)).toBe(CUT_OFF);
      // What the agent says after all counts.
      projection.push([tool('b', 'wait', 'completed')]);
      expect(statusOf(projection, 2)).toBe('completed');
    });

    await it('a turn that failed cuts its calls off too', async () => {
      const projection = new TranscriptProjection();
      projection.push([tool('a', 'wait', 'pending')]);
      projection.push([line('system', 'the agent exited', { failure: { kind: 'error' } })]);
      expect(statusOf(projection, 0)).toBe(CUT_OFF);
    });

    await it('equals toTranscriptItems on every prefix, pushed one line at a time', async () => {
      const projection = new TranscriptProjection();
      SAMPLE.forEach((entry, index) => {
        projection.push([entry]);
        expect(JSON.stringify(projection.items)).toBe(
          JSON.stringify(toTranscriptItems(SAMPLE.slice(0, index + 1))),
        );
      });
    });

    await it('equals toTranscriptItems when pushed in uneven batches', async () => {
      const projection = new TranscriptProjection();
      projection.push(SAMPLE.slice(0, 3));
      projection.push(SAMPLE.slice(3, 9));
      projection.push(SAMPLE.slice(9));
      expect(JSON.stringify(projection.items)).toBe(JSON.stringify(toTranscriptItems(SAMPLE)));
    });

    await it('reports the streaming bubble as changed, not added', async () => {
      const projection = new TranscriptProjection();
      expect(projection.push([line('user', 'hi', { prompt: true }), line('agent', 'a')])).toStrictEqual([
        0, 1,
      ]);
      expect(projection.push([line('agent', 'b')])).toStrictEqual([1]);
      expect(projection.items.length).toBe(2);
    });

    await it('a tool update names the row of its call, not the last row', async () => {
      const projection = new TranscriptProjection();
      projection.push([tool('c1', 'Read a.ts', 'pending'), line('agent', 'reading')]);
      expect(projection.push([tool('c1', 'Read a.ts', 'completed')])).toStrictEqual([0]);
      const first = projection.items[0];
      expect(first?.kind === 'tool' ? first.call?.status : null).toBe('completed');
    });

    await it('a progress beat after the result leaves the row done', async () => {
      const projection = new TranscriptProjection();
      projection.push([tool('c1', 'Terminal', 'pending'), tool('c1', 'Terminal', 'completed')]);
      projection.push([
        line('tool', 'beat', { toolCallId: 'c1', sessionId: 's1', tool: { status: 'in_progress' } }),
      ]);
      const first = projection.items[0];
      expect(first?.kind === 'tool' ? first.call?.status : null).toBe('completed');
    });

    await it('an answer after a usage line in a later batch is a new row', async () => {
      const projection = new TranscriptProjection();
      projection.push([line('agent', 'First.')]);
      projection.push([line('system', 'usage: reported')]);
      expect(projection.push([line('agent', 'Second.')])).toStrictEqual([1]);
      expect(projection.items.length).toBe(2);
    });

    await it('a blank, usage or title line changes nothing', async () => {
      const projection = new TranscriptProjection();
      projection.push([line('agent', 'a')]);
      expect(
        projection.push([
          line('agent', '  '),
          line('system', 'usage: reported'),
          line('system', 'usage: context 10/100, 0.01 USD'),
          line('system', 'title: T', { agentTitle: 'T' }),
        ]),
      ).toStrictEqual([]);
    });
  });

  await describe('createThrottle', async () => {
    const manual = () => {
      let pending: (() => void) | null = null;
      let armed = 0;
      const schedule: ThrottleSchedule = (run) => {
        armed++;
        pending = run;
        return () => {
          pending = null;
        };
      };
      return {
        schedule,
        fire: () => {
          const run = pending;
          pending = null;
          run?.();
        },
        armed: () => armed,
      };
    };

    await it('runs once for a burst of requests, after the interval', async () => {
      const clock = manual();
      let runs = 0;
      const throttle = createThrottle(() => runs++, clock.schedule);
      for (let i = 0; i < 30; i++) throttle.request();
      expect(runs).toBe(0);
      expect(clock.armed()).toBe(1);
      clock.fire();
      expect(runs).toBe(1);
      throttle.request();
      expect(clock.armed()).toBe(2);
    });

    await it('flush runs a pending request now and disarms it; with nothing pending it does nothing', async () => {
      const clock = manual();
      let runs = 0;
      const throttle = createThrottle(() => runs++, clock.schedule);
      throttle.flush();
      expect(runs).toBe(0);
      throttle.request();
      throttle.flush();
      expect(runs).toBe(1);
      expect(throttle.pending).toBe(false);
      clock.fire();
      expect(runs).toBe(1);
    });

    await it('cancel drops the pending run', async () => {
      const clock = manual();
      let runs = 0;
      const throttle = createThrottle(() => runs++, clock.schedule);
      throttle.request();
      throttle.cancel();
      clock.fire();
      expect(runs).toBe(0);
    });
  });
};
