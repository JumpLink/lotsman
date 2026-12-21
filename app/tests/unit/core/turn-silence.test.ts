import { describe, expect, it } from '@gjsify/unit';

import { SILENCE_MS, TurnSilence, silenceNote } from '@lotsman/core';

const AT = '2026-12-21T20:00:00.000Z';
const minute = 60_000;

function clock(): { now: () => number; pass: (ms: number) => void } {
  let t = 1_000_000;
  return { now: () => t, pass: (ms) => void (t += ms) };
}

export default async () => {
  await describe('TurnSilence', async () => {
    await it('says nothing before the threshold, and the minutes once a thinking turn has been silent', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.turnStarted();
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
      silence.turnStarted();
      time.pass(SILENCE_MS + minute);
      silence.heard([{ kind: 'agent', text: 'still here', at: AT }]);
      expect(silence.silentMinutes('thinking')).toBe(null);
    });

    await it('a tool that is still running is not silence: a long build says nothing for minutes', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.turnStarted();
      silence.heard([
        { kind: 'tool', text: 'npm run build', at: AT, toolCallId: 't1', tool: { status: 'in_progress' } },
      ]);
      time.pass(10 * minute);
      expect(silence.silentMinutes('thinking')).toBe(null);
      silence.heard([
        { kind: 'tool', text: 'npm run build', at: AT, toolCallId: 't1', tool: { status: 'completed' } },
      ]);
      time.pass(SILENCE_MS);
      expect(silence.silentMinutes('thinking')).toBe(SILENCE_MS / minute);
    });

    await it('a turn waiting for the person, or no turn at all, is never silence', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.turnStarted();
      time.pass(SILENCE_MS * 3);
      expect(silence.silentMinutes('waiting-for-you')).toBe(null);
      expect(silence.silentMinutes('idle')).toBe(null);
    });

    await it('a new turn forgets the tools of the last one', async () => {
      const time = clock();
      const silence = new TurnSilence(time.now);
      silence.turnStarted();
      silence.heard([{ kind: 'tool', text: 'x', at: AT, toolCallId: 't1', tool: { status: 'pending' } }]);
      silence.turnStarted();
      time.pass(SILENCE_MS);
      expect(silence.silentMinutes('thinking')).toBe(SILENCE_MS / minute);
    });

    await it('the note names the minutes and the way out', async () => {
      expect(silenceNote(2)).toContain('2');
      expect(silenceNote(2)).toContain('Stop');
    });
  });
};
