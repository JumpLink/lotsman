import type { HostInfo } from '@lotsman/core';
import { describe, expect, it } from '@gjsify/unit';

import { DeviceInfos, INFO_RETRY_MAX_MS, INFO_RETRY_MS } from '../../../src/core/device-infos.ts';

const INFO: HostInfo = {
  os: 'linux',
  arch: 'x64',
  home: '/home/me',
  agents: [{ id: 'claude', label: 'Claude' }],
};

function rig(answers: (HostInfo | null | Error)[]) {
  const clock = { now: 1_000 };
  let calls = 0;
  const infos = new DeviceInfos(() => {
    calls += 1;
    const answer = answers.shift() ?? null;
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  const ask = () => infos.ask('dev', () => clock.now).catch(() => 'failed' as const);
  return { clock, infos, ask, calls: () => calls };
}

export default async () => {
  await describe('what a paired device says about itself', async () => {
    await it('asks again after a failed call, and has the agents then', async () => {
      const { clock, infos, ask } = rig([new Error('the session host went away'), INFO]);
      expect(infos.due('dev', clock.now)).toBe(true);
      expect(await ask()).toBe('failed');
      expect(infos.get('dev')).toBe(null);
      expect(infos.due('dev', clock.now)).toBe(false);
      clock.now += INFO_RETRY_MS;
      expect(infos.due('dev', clock.now)).toBe(true);
      await ask();
      expect(infos.get('dev')).toStrictEqual(INFO);
      clock.now += INFO_RETRY_MAX_MS;
      expect(infos.due('dev', clock.now)).toBe(false);
    });

    await it('waits longer after each empty answer, but never more than the longest pause', async () => {
      const { clock, infos, ask } = rig([]);
      for (const pause of [5, 10, 20, 40, 60, 60]) {
        await ask();
        clock.now += pause * 1000 - 1;
        expect(infos.due('dev', clock.now)).toBe(false);
        clock.now += 1;
        expect(infos.due('dev', clock.now)).toBe(true);
      }
    });

    await it('makes one call for all who ask at the same time', async () => {
      const { clock, infos, ask, calls } = rig([INFO]);
      const both = [ask(), ask()];
      expect(infos.due('dev', clock.now)).toBe(false);
      expect(await Promise.all(both)).toStrictEqual([INFO, INFO]);
      expect(calls()).toBe(1);
    });

    await it('keeps what it knows when a later call fails', async () => {
      const { infos, ask } = rig([INFO, new Error('gone')]);
      await ask();
      expect(await ask()).toBe('failed');
      expect(infos.get('dev')).toStrictEqual(INFO);
    });

    await it('forgets a device that went offline, also when its answer comes late', async () => {
      const { clock, infos, ask } = rig([INFO]);
      const late = ask();
      infos.drop('dev');
      await late;
      expect(infos.get('dev')).toBe(undefined);
      expect(infos.due('dev', clock.now)).toBe(true);
    });
  });
};
