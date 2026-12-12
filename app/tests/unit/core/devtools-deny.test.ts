import { describe, expect, it } from '@gjsify/unit';

import { devtoolsDenyValue, ownDevtoolsBusName } from '@lotsman/core';

const APP = 'org.example.Host';

export default async () => {
  await describe('devtools deny — a window keeps its agents off its own devtools plane', async () => {
    await it('lists the app id when no instance label is set', async () => {
      expect(devtoolsDenyValue({}, APP)).toBe(APP);
    });

    await it('lists the instance-resolved name, so the default instance stays reachable', async () => {
      const value = devtoolsDenyValue({ GJSIFY_DEVTOOLS_INSTANCE: 'stable' }, APP);
      expect(value).toBe(`${APP}.stable`);
      expect(value.split(',').includes(APP)).toBe(false);
    });

    await it('treats the label "default" as no label', async () => {
      expect(ownDevtoolsBusName({ GJSIFY_DEVTOOLS_INSTANCE: 'default' }, APP)).toBe(APP);
    });

    await it('keeps names another host already denied and does not list its own twice', async () => {
      expect(devtoolsDenyValue({ GJSIFY_DEVTOOLS_DENY: 'org.example.Other' }, APP)).toBe(
        `org.example.Other,${APP}`,
      );
      expect(devtoolsDenyValue({ GJSIFY_DEVTOOLS_DENY: `${APP} org.example.Other` }, APP)).toBe(
        `${APP},org.example.Other`,
      );
    });
  });
};
