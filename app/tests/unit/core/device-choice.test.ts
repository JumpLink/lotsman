import { describe, expect, it } from '@gjsify/unit';

import { deviceChoices } from '../../../src/core/device-choice.ts';

export default async () => {
  await describe('device choice', async () => {
    const devices = [
      { id: 'dev-a', name: 'Laptop', online: true },
      { id: 'dev-b', name: 'Phone', online: false },
      { id: 'dev-c', name: 'Server', online: true },
    ];
    const info = (id: string) =>
      id === 'dev-a'
        ? { os: 'linux', form: 'phone' as const, agents: [{ label: 'opencode' }, { label: 'pi' }] }
        : id === 'dev-c'
          ? { os: 'darwin', agents: [] }
          : null;

    await it('puts this device first and default', async () => {
      const choices = deviceChoices('desk', devices, info);
      expect(choices[0]).toStrictEqual({ id: null, title: 'This device', detail: 'desk' });
    });

    await it('offers online devices only, with what they are and their agents', async () => {
      const choices = deviceChoices('desk', devices, info);
      expect(choices.map((choice) => choice.id)).toStrictEqual([null, 'dev-a', 'dev-c']);
      expect(choices[1]?.detail).toBe('Linux phone · opencode, pi');
      expect(choices[2]?.detail).toBe('macOS computer · no agent');
    });

    await it('a device whose host did not answer yet has no detail', async () => {
      expect(deviceChoices('desk', devices, () => undefined)[1]?.detail).toBe('');
    });
  });
};
