import { describe, expect, it } from '@gjsify/unit';

import type { TakeOverResult, TakeOverTarget } from '@lotsman/core';

import { remoteSource, type OwnNode } from '../../../src/core/remote-source.ts';

const request = { sessionId: 'ses_a', agent: 'pi', fromName: 'Phone', toName: 'Desk', round: true };
const target = {} as TakeOverTarget;

/** A node whose take-overs wait until the test lets them finish. */
function heldNode(): { node: OwnNode; calls: () => number; finish: (result: TakeOverResult) => void } {
  let calls = 0;
  const pending: ((result: TakeOverResult) => void)[] = [];
  const node: OwnNode = {
    state: () => 'own',
    peers: () => [],
    fetcher: {
      listSessions: async () => [],
      readSession: async () => ({ entries: [], next: 0 }) as never,
    },
    takeOver: () => {
      calls++;
      return new Promise<TakeOverResult>((resolve) => pending.push(resolve));
    },
  };
  return { node, calls: () => calls, finish: (result) => pending.shift()?.(result) };
}

export default async () => {
  await describe('remoteSource — take-over', async () => {
    await it('a second take-over of the same session while the first runs starts nothing', async () => {
      const held = heldNode();
      const source = remoteSource(held.node, () => null);
      const first = source.takeOver('dev_phone', request, target);
      const second = await source.takeOver('dev_phone', request, target);
      expect(second.state).toBe('busy');
      expect(held.calls()).toBe(1);
      held.finish({ state: 'moved' });
      expect((await first).state).toBe('moved');
    });

    await it('once it is over, the same session can be taken over again; another session at once', async () => {
      const held = heldNode();
      const source = remoteSource(held.node, () => null);
      const first = source.takeOver('dev_phone', request, target);
      const other = source.takeOver('dev_phone', { ...request, sessionId: 'ses_b' }, target);
      expect(held.calls()).toBe(2);
      held.finish({ state: 'declined' });
      held.finish({ state: 'declined' });
      await first;
      await other;
      const again = source.takeOver('dev_phone', request, target);
      expect(held.calls()).toBe(3);
      held.finish({ state: 'moved' });
      expect((await again).state).toBe('moved');
    });

    await it('a take-over that throws lets the session be taken over again', async () => {
      let calls = 0;
      const node: OwnNode = {
        ...heldNode().node,
        takeOver: async () => {
          calls++;
          throw new Error('link lost');
        },
      };
      const source = remoteSource(node, () => null);
      await source.takeOver('dev_phone', request, target).catch(() => undefined);
      await source.takeOver('dev_phone', request, target).catch(() => undefined);
      expect(calls).toBe(2);
    });
  });
};
