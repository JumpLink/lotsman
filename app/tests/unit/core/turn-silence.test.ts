import { describe, expect, it } from '@gjsify/unit';

import type { TranscriptEntry } from '@lotsman/session';
import { SILENCE_MS, TurnSilence, silenceNote } from '@lotsman/core';

const minute = 60_000;
const START = 1_000_000_000_000;
const iso = (ms: number): string => new Date(ms).toISOString();

function clock(): { now: () => number; pass: (ms: number) => void } {
  let t = START;
  return { now: () => t, pass: (ms) => void (t += ms) };
}

const prompt = (at: number): TranscriptEntry => ({ kind: 'user', text: 'go', at: iso(at), prompt: true });
const tool = (id: string, status: string, at: number): TranscriptEntry => ({
  kind: 'tool',
  text: 'npm run build',
  at: iso(at),
  toolCallId: id,
  tool: { status },
});

export default async () => {
  await describe('TurnSilence', async () => {
    await it('says nothing before the threshold, and the minutes once a thinking turn has been silent', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.heard([prompt(time.now())]);
      time.pass(SILENCE_MS - 1);
      expect(silence.silentMinutes('thinking')).toBe(null);
      time.pass(1);
      expect(silence.silentMinutes('thinking')).toBe(SILENCE_MS / minute);
      time.pass(3 * minute);
      expect(silence.silentMinutes('thinking')).toBe(SILENCE_MS / minute + 3);
    });

    await it('every line from the agent starts the count again', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      time.pass(SILENCE_MS + minute);
      silence.heard([{ kind: 'agent', text: 'still here', at: iso(time.now()) }]);
      expect(silence.silentMinutes('thinking')).toBe(null);
    });

    await it('a tool that is still running is not silence: a long build says nothing for minutes', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.heard([tool('t1', 'in_progress', time.now())]);
      time.pass(10 * minute);
      expect(silence.silentMinutes('thinking')).toBe(null);
      silence.heard([tool('t1', 'completed', time.now())]);
      time.pass(SILENCE_MS);
      expect(silence.silentMinutes('thinking')).toBe(SILENCE_MS / minute);
    });

    await it('a turn waiting for the person, or no turn at all, is never silence', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      time.pass(SILENCE_MS * 3);
      expect(silence.silentMinutes('waiting-for-you')).toBe(null);
      expect(silence.silentMinutes('idle')).toBe(null);
    });

    await it("a new prompt forgets the last turn's tools", async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.heard([tool('t1', 'pending', time.now())]);
      silence.heard([prompt(time.now())]);
      time.pass(SILENCE_MS);
      expect(silence.silentMinutes('thinking')).toBe(SILENCE_MS / minute);
    });

    await it('an answered question restarts the count and keeps the tool it approved', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.heard([tool('t1', 'pending', time.now())]);
      time.pass(10 * minute);
      silence.resumed();
      time.pass(SILENCE_MS);
      expect(silence.silentMinutes('thinking')).toBe(null);
    });

    await it('an opened session starts from its history: the time of its last line, the tools of its last turn', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      // A turn that went quiet five minutes ago, before this chat attached.
      silence.seed([
        tool('old', 'in_progress', START - 60 * minute),
        prompt(START - 10 * minute),
        { kind: 'agent', text: 'working on it', at: iso(START - 5 * minute) },
      ]);
      expect(silence.silentMinutes('thinking')).toBe(5);
      // A build still running when it attached is not silence.
      silence.seed([prompt(START - 10 * minute), tool('build', 'in_progress', START - 9 * minute)]);
      expect(silence.silentMinutes('thinking')).toBe(null);
      // A last line with no readable time counts from now.
      silence.seed([{ kind: 'agent', text: 'x', at: 'not-a-time' }]);
      expect(silence.silentMinutes('thinking')).toBe(null);
    });

    await it('the note names the minutes and the way out', async () => {
      expect(silenceNote(2)).toContain('2');
      expect(silenceNote(2)).toContain('Stop');
    });
  });
};
