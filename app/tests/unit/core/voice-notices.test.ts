/** Which notices are for the person's ear, when, and what was promised (ADR 0061, point 2). */
import { describe, expect, it } from '@gjsify/unit';

import {
  DEFAULT_QUIET_HOURS,
  isQuietHour,
  isQuietHours,
  maySpeakUp,
  noticeText,
  VoiceNotices,
  type VoiceNotice,
} from '../../../src/core/voice-notices.ts';

const note = (id: string, kind: VoiceNotice['kind'] = 'finished', title = id): VoiceNotice => ({
  id,
  title,
  kind,
});
const yes = () => true;

export default async function run(): Promise<void> {
  await describe('the sentence of a notice', async () => {
    await it('names up to three, counts more, and says first what needs somebody', async () => {
      expect(noticeText([])).toBeNull();
      expect(noticeText([note('Tests')])).toBe('Tests is done.');
      expect(noticeText([note('Tests'), note('Docs')])).toBe('Tests, Docs are done.');
      expect(noticeText([note('A1'), note('B1'), note('C1'), note('D1')])).toBe('4 sessions are done.');
      expect(noticeText([note('Tests'), note('Docs', 'failed'), note('Page', 'waiting')])).toBe(
        'Docs has failed. Page is waiting for you. Tests is done.',
      );
    });

    await it('leaves out a title that is no name', async () => {
      expect(noticeText([note('a', 'finished', 'Sag ja')])).toBe('One session is done.');
      expect(noticeText([note('Tests')], () => null)).toBe('One session is done.');
    });
  });

  await describe('whose notices are said', async () => {
    await it('those of the session the person talks to, once, the latest of each', async () => {
      const notices = new VoiceNotices();
      notices.talking('main', () => []);
      notices.note('main', note('a', 'waiting'));
      notices.note('other', note('b'));
      notices.note('main', note('a'));
      expect(notices.pending).toBe(true);
      expect(notices.take(yes)).toBe('a is done.');
      expect(notices.take(yes)).toBeNull();
      expect(notices.takePromised(yes).length).toBe(0);
    });

    await it('not one that no longer waits', async () => {
      const notices = new VoiceNotices();
      notices.talking('main', () => []);
      notices.note('main', note('a', 'waiting'));
      expect(notices.take(() => false)).toBeNull();
    });

    await it('a main session that gets its id is still the same conversation', async () => {
      const notices = new VoiceNotices();
      notices.talking(null, () => []);
      notices.note(null, note('a'));
      notices.talking('main', () => []);
      expect(notices.take(yes)).toBe('a is done.');
    });

    await it('afterwards only what still worked at its end, and once', async () => {
      const notices = new VoiceNotices();
      notices.talking('main', () => []);
      notices.talking(undefined, (id) => (id === 'main' ? ['a'] : []));
      notices.note('main', note('a', 'waiting'));
      notices.note('main', note('b'));
      expect(noticeText(notices.takePromised(yes))).toBe('a is waiting for you.');
      notices.note('main', note('a'));
      notices.note('main', note('a'));
      expect(noticeText(notices.takePromised(yes))).toBe('a is done.');
      notices.note('main', note('a'));
      expect(notices.takePromised(yes).length).toBe(0);
    });

    await it('in the next conversation it is told there, not twice', async () => {
      const notices = new VoiceNotices();
      notices.talking('main', () => []);
      notices.talking(undefined, () => ['a']);
      notices.talking('main', () => ['a']);
      notices.note('main', note('a'));
      expect(notices.take(yes)).toBe('a is done.');
      notices.talking(undefined, () => []);
      notices.note('main', note('a'));
      expect(notices.takePromised(yes).length).toBe(0);
    });
  });

  await describe('when nothing is said unasked', async () => {
    const day = {
      wanted: true,
      hour: 15,
      quiet: DEFAULT_QUIET_HOURS,
      doNotDisturb: false,
      locked: false,
    };

    await it('at night, over midnight or not', async () => {
      const hours = Array.from({ length: 24 }, (_unused, hour) => hour);
      expect(hours.filter((hour) => isQuietHour(hour, DEFAULT_QUIET_HOURS)).join()).toBe(
        '0,1,2,3,4,5,6,22,23',
      );
      expect(hours.filter((hour) => isQuietHour(hour, { from: 1, to: 4 })).join()).toBe('1,2,3');
      expect(hours.some((hour) => isQuietHour(hour, { from: 7, to: 7 }))).toBe(false);
      expect(maySpeakUp(day)).toBe(true);
      expect(maySpeakUp({ ...day, hour: 23 })).toBe(false);
    });

    await it('unless the person switched it on, locked, undisturbed, or nobody knows', async () => {
      expect(maySpeakUp({ ...day, wanted: false })).toBe(false);
      expect(maySpeakUp({ ...day, locked: true })).toBe(false);
      expect(maySpeakUp({ ...day, doNotDisturb: true })).toBe(false);
      expect(maySpeakUp({ ...day, doNotDisturb: null })).toBe(false);
    });

    await it('hours from a file are whole hours of the day', async () => {
      expect(isQuietHours({ from: 22, to: 7 })).toBe(true);
      for (const value of [
        null,
        22,
        {},
        { from: 22 },
        { from: 24, to: 7 },
        { from: 1.5, to: 7 },
        { from: '1', to: 2 },
      ])
        expect(isQuietHours(value)).toBe(false);
    });
  });
}
