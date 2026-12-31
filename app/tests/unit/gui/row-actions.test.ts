/**
 * `frontends/gui/row-actions.ts` — which actions a session row offers, and which swipe side holds
 * which. Pure, so it runs on both runtimes without a display.
 */
import { describe, expect, it } from '@gjsify/unit';

import { endAgentConfirmation } from '../../../src/core/end-agent.ts';
import {
  archivedRowActionsOf,
  remoteRowActionsOf,
  rowActionsOf,
  swipeSidesOf,
} from '../../../src/frontends/gui/row-actions.ts';

const all = { rename: true, reset: false, subSession: false, moveTo: false, handOver: true, subscribe: true };

export default async function run(): Promise<void> {
  await describe('row actions', async () => {
    await it('offers only rename while no main session is pinned', async () => {
      expect(rowActionsOf(all, false, null).join()).toBe('rename');
      expect(rowActionsOf(all, false, 'subscribed').join()).toBe('rename');
    });

    await it('offers hand over and subscribe on a row the main session has no interest in', async () => {
      expect(rowActionsOf(all, true, null).join()).toBe('rename,hand-over,subscribe');
    });

    await it('offers neither on the main row or a held one', async () => {
      expect(rowActionsOf(all, true, 'main').join()).toBe('rename');
      expect(rowActionsOf(all, true, 'held').join()).toBe('rename');
    });

    await it('keeps hand over but not subscribe on a subscribed row', async () => {
      expect(rowActionsOf(all, true, 'subscribed').join()).toBe('rename,hand-over');
    });

    await it('offers start over on every row, the main one included, right after rename', async () => {
      const withReset = { ...all, reset: true };
      expect(rowActionsOf(withReset, false, null).join()).toBe('rename,reset');
      expect(rowActionsOf(withReset, true, 'main').join()).toBe('rename,reset');
      expect(rowActionsOf(withReset, true, null).join()).toBe('rename,reset,hand-over,subscribe');
    });

    await it('offers a new sub-session on every row, after start over (#319)', async () => {
      const withSub = { ...all, reset: true, subSession: true };
      expect(rowActionsOf(withSub, false, null).join()).toBe('rename,reset,sub-session');
      expect(rowActionsOf(withSub, true, 'main').join()).toBe('rename,reset,sub-session');
      expect(swipeSidesOf(rowActionsOf(withSub, true, 'main')).start).toBe(null);
    });

    await it('offers to end an agent last, on the main row too, and never by a swipe', async () => {
      const withEnd = { ...all, endAgent: true };
      expect(rowActionsOf(withEnd, true, null).join()).toBe('rename,hand-over,subscribe,end-agent');
      expect(rowActionsOf(withEnd, true, 'main').join()).toBe('rename,end-agent');
      const sides = swipeSidesOf(rowActionsOf(withEnd, true, null));
      expect(`${sides.start} ${sides.end}`).toBe('hand-over rename');
    });

    await it('offers to restart a running agent before ending it, on the main row too, never by a swipe', async () => {
      const running = { ...all, restartAgent: true, endAgent: true };
      expect(rowActionsOf(running, true, null).join()).toBe(
        'rename,hand-over,subscribe,restart-agent,end-agent',
      );
      expect(rowActionsOf(running, true, 'main').join()).toBe('rename,restart-agent,end-agent');
      const sides = swipeSidesOf(['restart-agent']);
      expect(`${sides.start} ${sides.end}`).toBe('null null');
    });

    await it('offers to copy the id on every row, before what ends or restarts an agent, never by a swipe', async () => {
      const withId = { ...all, copyId: true, restartAgent: true, endAgent: true };
      expect(rowActionsOf(withId, true, 'main').join()).toBe('rename,copy-id,restart-agent,end-agent');
      expect(rowActionsOf({ ...all, copyId: true }, true, null).join()).toBe(
        'rename,hand-over,subscribe,copy-id',
      );
      const sides = swipeSidesOf(['copy-id']);
      expect(`${sides.start} ${sides.end}`).toBe('null null');
    });

    await it('offers to archive and delete last, by a swipe to archive only (ADR 0055)', async () => {
      const withShelf = { ...all, endAgent: true, shelf: true };
      const actions = rowActionsOf(withShelf, true, null);
      expect(actions.join()).toBe('rename,hand-over,subscribe,end-agent,archive,delete');
      const sides = swipeSidesOf(actions);
      expect(`${sides.start} ${sides.end}`).toBe('hand-over archive');
      expect(swipeSidesOf(['delete']).end).toBe(null);
    });

    await it('does not put the main session away', async () => {
      const actions = rowActionsOf({ ...all, shelf: true }, true, 'main');
      expect(actions.join()).toBe('rename,delete');
      expect(swipeSidesOf(actions).end).toBe('rename');
    });

    await it('offers a favourite mark after the name, never on the main session or by a swipe (ADR 0067)', async () => {
      const row = { ...all, shelf: true, favourite: 'favourite' as const };
      expect(rowActionsOf(row, true, 'held').join()).toBe('rename,favourite,archive,delete');
      expect(rowActionsOf(row, true, 'main').join()).toBe('rename,delete');
      const sides = swipeSidesOf(rowActionsOf({ ...row, favourite: 'unfavourite' }, true, 'held'));
      expect(`${sides.start} ${sides.end}`).toBe('null archive');
      const there = { online: true, moved: false, copyId: true, favourite: 'unfavourite' as const };
      expect(remoteRowActionsOf(false, there).join()).toBe('unfavourite,copy-id');
      for (const no of [{ online: false }, { moved: true }, { archived: true }])
        expect(remoteRowActionsOf(false, { ...there, ...no }).join()).toBe('copy-id');
    });

    await it('offers a row in the archive its way back', async () => {
      const actions = archivedRowActionsOf({ rename: true, copyId: true, shelf: true });
      expect(actions.join()).toBe('rename,copy-id,unarchive,delete');
      expect(swipeSidesOf(actions).end).toBe('unarchive');
    });

    await it('names what ending an agent stops, three at most', async () => {
      const { body, confirm } = endAgentConfirmation(['a', 'b', 'c', 'd']);
      expect(body).toBe(
        'This stops what it runs in the background: “a”, “b”, “c”, and more. The conversation stays. ' +
          'Your next message starts the agent again.',
      );
      expect(confirm).toBe('End Agent');
    });

    await it('offers to move a session after the sub-session, on the main row too, and never by a swipe', async () => {
      const withMove = { ...all, subSession: true, moveTo: true };
      expect(rowActionsOf(withMove, true, null).join()).toBe(
        'rename,sub-session,move-to,hand-over,subscribe',
      );
      expect(rowActionsOf(withMove, true, 'main').join()).toBe('rename,sub-session,move-to');
      const sides = swipeSidesOf(['move-to']);
      expect(sides.start).toBe(null);
      expect(sides.end).toBe(null);
    });

    await it('never offers an action without a handler', async () => {
      const none = {
        rename: false,
        reset: false,
        subSession: false,
        moveTo: false,
        handOver: false,
        subscribe: false,
      };
      expect(rowActionsOf(none, true, null).length).toBe(0);
      expect(rowActionsOf({ ...none, subscribe: true }, true, null).join()).toBe('subscribe');
    });
  });

  await describe('swipe sides', async () => {
    await it('puts rename at the end and hand over at the start', async () => {
      const sides = swipeSidesOf(['rename', 'hand-over', 'subscribe']);
      expect(sides.end).toBe('rename');
      expect(sides.start).toBe('hand-over');
    });

    await it('falls back to subscribe at the start without hand over', async () => {
      expect(swipeSidesOf(['subscribe']).start).toBe('subscribe');
      expect(swipeSidesOf(['subscribe']).end).toBe(null);
    });

    await it('leaves the start side shut on a row with rename only', async () => {
      const sides = swipeSidesOf(['rename']);
      expect(sides.start).toBe(null);
      expect(sides.end).toBe('rename');
    });

    await it('gives start over no side: a swipe never drops a conversation', async () => {
      const sides = swipeSidesOf(['reset']);
      expect(sides.start).toBe(null);
      expect(sides.end).toBe(null);
    });

    await it('opens no side for a row without actions', async () => {
      const sides = swipeSidesOf([]);
      expect(sides.start).toBe(null);
      expect(sides.end).toBe(null);
    });

    await it('offers a row of another device to be continued here, only while it is reachable and not taken over', async () => {
      expect(remoteRowActionsOf(true, { online: true, moved: false }).join()).toBe(
        'take-over,take-over-quick',
      );
      expect(remoteRowActionsOf(true, { online: false, moved: false }).length).toBe(0);
      expect(remoteRowActionsOf(true, { online: true, moved: true }).length).toBe(0);
      expect(remoteRowActionsOf(false, { online: true, moved: false }).length).toBe(0);
    });

    await it('archives and deletes on another device only while it is reachable and lets this one', async () => {
      const row = { online: true, moved: false, copyId: true, shelf: true };
      expect(remoteRowActionsOf(true, row).join()).toBe('take-over,take-over-quick,copy-id,archive,delete');
      expect(remoteRowActionsOf(true, { ...row, archived: true }).join()).toBe('copy-id,unarchive,delete');
      expect(remoteRowActionsOf(true, { ...row, moved: true }).join()).toBe('copy-id,archive,delete');
      expect(remoteRowActionsOf(true, { ...row, online: false }).join()).toBe('copy-id');
      expect(remoteRowActionsOf(true, { ...row, shelf: false }).join()).toBe(
        'take-over,take-over-quick,copy-id',
      );
    });

    await it("offers a remote row's restart only while its agent runs and this device may drive it", async () => {
      const row = { online: true, moved: false, restart: true };
      expect(remoteRowActionsOf(true, row).join()).toBe('take-over,take-over-quick,restart-agent');
      expect(remoteRowActionsOf(false, row).join()).toBe('restart-agent');
      expect(remoteRowActionsOf(true, { ...row, online: false }).length).toBe(0);
      expect(remoteRowActionsOf(true, { ...row, moved: true }).length).toBe(0);
    });

    await it("copies a remote session's id also while its device is out of reach", async () => {
      const row = { online: true, moved: false, copyId: true };
      expect(remoteRowActionsOf(true, row).join()).toBe('take-over,take-over-quick,copy-id');
      expect(remoteRowActionsOf(true, { ...row, online: false }).join()).toBe('copy-id');
      expect(remoteRowActionsOf(true, { ...row, moved: true }).join()).toBe('copy-id');
    });
  });
}
