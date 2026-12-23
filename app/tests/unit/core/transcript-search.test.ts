/** The search through this device's messages, between frames (ADR 0055). */
import { describe, expect, it } from '@gjsify/unit';

import { newSession, type SessionRecord } from '@lotsman/session';

import { TranscriptSearch } from '../../../src/core/transcript-search.ts';

const AT = '2026-09-30T12:00:00.000Z';
const said = (id: string, text: string): SessionRecord => ({
  ...newSession({ id, agent: 'alpha', cwd: '/synthetic', title: id, at: AT }),
  turns: [{ kind: 'agent', text, at: AT, sessionId: id }],
});

function world(records: readonly SessionRecord[]) {
  let step: (() => boolean) | null = null;
  let clock = 0;
  const loaded: string[] = [];
  const told: string[] = [];
  const it = new TranscriptSearch({
    load: (id) => {
      loaded.push(id);
      clock += 200;
      if (id === 'broken') throw new Error('not readable');
      return records.find((record) => record.id === id);
    },
    idle: (run) => {
      step = run;
      return () => (step = null);
    },
    onFound: (query, found, done) => told.push(`${query}: ${[...found.keys()].join()}${done ? '.' : ''}`),
    now: () => clock,
  });
  const turn = (): boolean => {
    if (step === null) return false;
    if (!step()) step = null;
    return true;
  };
  return { it, loaded, told, turn };
}

export default async () => {
  await describe('transcript search', async () => {
    await it('reads a few at a time and hands results on as they come', async () => {
      const w = world([said('a', 'the needle'), said('b', 'hay'), said('c', 'a needle too')]);
      w.it.start('Needle', ['a', 'broken', 'b', 'c']);
      expect(w.loaded.length).toBe(0);
      w.turn();
      expect(w.loaded).toStrictEqual(['a']);
      while (w.turn());
      expect(w.told).toStrictEqual(['Needle: a', 'Needle: a,c.']);
    });

    await it('drops the search before when another one starts, and reads nothing for a single letter', async () => {
      const w = world([said('a', 'the needle')]);
      w.it.start('needle', ['a']);
      w.it.start('n', ['a']);
      expect(w.turn()).toBe(false);
      w.it.start('needle', ['a']);
      w.it.stop();
      expect(w.turn()).toBe(false);
      expect(w.told).toStrictEqual([]);
    });
  });
};
