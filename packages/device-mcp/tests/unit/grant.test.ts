import { describe, expect, it } from '@gjsify/unit';

import { CAPABILITIES, GrantError, parseGrants } from '../../src/grant.ts';

export default async () => {
  await describe('grant', async () => {
    await it('is empty without a value', async () => {
      expect(parseGrants([]).size).toBe(0);
    });

    await it('reads a comma list and skips blanks', async () => {
      const granted = parseGrants(['torch, volume', ',alarms,']);
      expect([...granted].sort().join(',')).toBe('alarms,torch,volume');
    });

    await it('rejects a wildcard and an unknown name', async () => {
      for (const bad of ['*', 'all', 'flashlight']) {
        let error: unknown;
        try {
          parseGrants([bad]);
        } catch (caught) {
          error = caught;
        }
        expect(error instanceof GrantError).toBe(true);
      }
    });

    await it('knows every capability a tool needs', async () => {
      expect(CAPABILITIES.length).toBe(11);
    });
  });
};
