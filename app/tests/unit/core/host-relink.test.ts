/**
 * A window whose `lotsman listen` ends while it is open (ADR 0045): it is told, finds the next one over real
 * links, and nothing of the old one leaks into the new one.
 */

import { describe, expect, it } from '@gjsify/unit';

import {
  connectLink,
  LinkCaller,
  listenLink,
  RemoteBackend,
  type Frame,
  type FrameLink,
  type LinkServer,
} from '@lotsman/core';

import { followHost, type HandedOver } from '../../../src/core/host-relink.ts';

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
async function until(ready: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !ready(); await wait(5))
    if (Date.now() > end) throw new Error('waited in vain');
}

/** A host that writes down what it is asked and gives `answers`; one that is `null` never comes. */
async function host(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const links: FrameLink[] = [];
  const server: LinkServer = await listenLink((link) => {
    links.push(link);
    link.onFrame((frame: Frame) => {
      const op = String(frame['op']);
      asked.push(op);
      if (answers[op] === null) return;
      if (op in answers) link.send({ id: frame['id'], ok: true, value: answers[op] });
      else link.send({ id: frame['id'], ok: false, error: `unknown call ${op}` });
    });
  });
  return { server, asked, links, dial: () => connectLink(server.address) };
}

const COMMAND = { id: 'stand-in', title: 'Stand-in', argv: ['true'] } as never;
const viewer = { sub: 1, state: { turnRunning: true } };

export default async () => {
  await describe('host-relink: listen ends while the window is open', async () => {
    await it('the window hears of it, and gets what the next one found cut off', async () => {
      const first = await host({});
      const second = await host({
        turns: [{ id: 'a', at: 1, deaths: 1, died: true }],
        'turns.taken': true,
        list: [],
      });
      const caller = new LinkCaller(await first.dial());
      let up = false;
      let looks = 0;
      const heard: string[] = [];
      let handed: HandedOver | null = null;
      const stop = followHost(
        caller,
        async () => {
          looks += 1;
          return up ? second.dial() : null;
        },
        { lost: () => void heard.push('lost'), back: (got) => ((handed = got), void heard.push('back')) },
        (run) => void setTimeout(run, 5),
      );
      try {
        await first.server.close();
        await until(() => looks >= 2);
        expect(heard).toStrictEqual(['lost']);
        expect(await caller.call('list').catch((error: Error) => error.message)).toContain('went away');
        up = true;
        await until(() => heard.length === 2);
        expect((handed as HandedOver | null)?.turns).toStrictEqual([
          { id: 'a', at: 1, deaths: 1, died: true },
        ]);
        (handed as HandedOver | null)?.taken();
        await until(() => second.asked.includes('turns.taken'));
        // The same caller, so everything that holds it reaches the new host.
        expect(await caller.call('list')).toStrictEqual([]);
        // A window that ends the link itself is not told that it is gone.
        stop();
        caller.link.close();
        await wait(30);
        expect(heard.length).toBe(2);
      } finally {
        stop();
        caller.link.close();
        await second.server.close();
      }
    });

    await it('a chat of the old link says nothing on the new one, and gives an unsent prompt back', async () => {
      const first = await host({ open: viewer });
      const second = await host({ open: viewer });
      const caller = new LinkCaller(await first.dial());
      const returned: string[] = [];
      let snapshots = 0;
      const backend = new RemoteBackend(caller, {
        command: COMMAND,
        events: {
          onSnapshot: () => void (snapshots += 1),
          onEntries: () => undefined,
          onNotStarted: (text) => void returned.push(text),
        },
      });
      try {
        await backend.ready;
        await first.server.close();
        await until(() => caller.link.closed);
        caller.relink(await second.dial());
        // What it was doing when the host ended is still to be read.
        expect(backend.read('turnRunning')).toBe(true);
        await backend.prompt(['Synthetic words', [], null]).catch(() => undefined);
        expect(returned).toStrictEqual(['Synthetic words']);
        // The number of its viewer belongs to somebody else there.
        second.links[0]!.send({ sub: 1, event: 'onSnapshot', data: [{}] });
        await backend.shutdown();
        await wait(20);
        expect(snapshots).toBe(0);
        expect(second.asked).toStrictEqual([]);
      } finally {
        caller.link.close();
        await second.server.close();
      }
    });

    await it('gives a prompt back that was on its way, and keeps one whose turn began', async () => {
      for (const began of [false, true]) {
        const first = await host({ open: { sub: 1, state: { turnRunning: false } }, call: null });
        const caller = new LinkCaller(await first.dial());
        const returned: string[] = [];
        const backend = new RemoteBackend(caller, {
          command: COMMAND,
          events: {
            onSnapshot: () => undefined,
            onEntries: () => undefined,
            onNotStarted: (text) => void returned.push(text),
          },
        });
        try {
          await backend.ready;
          const sent = backend.prompt(['Synthetic words', [], null]).catch(() => undefined);
          await until(() => first.asked.includes('call'));
          if (began) first.links[0]!.send({ sub: 1, event: 'state', data: { turnRunning: true } });
          await wait(20);
          await first.server.close();
          await sent;
          expect(returned).toStrictEqual(began ? [] : ['Synthetic words']);
        } finally {
          caller.link.close();
        }
      }
    });

    await it('a question of the old one can no longer be answered', async () => {
      const first = await host({ open: viewer });
      const second = await host({});
      const caller = new LinkCaller(await first.dial());
      const settled: unknown[] = [];
      let answer: (id: string | null) => void = () => undefined;
      const backend = new RemoteBackend(caller, {
        command: COMMAND,
        events: {
          onSnapshot: () => undefined,
          onEntries: () => undefined,
          onPermission: () => new Promise((done) => (answer = done)),
          onPermissionSettled: (id, option) => {
            settled.push([id, option]);
            answer(option);
          },
        },
      });
      try {
        await backend.ready;
        for (const id of ['q1', 'q2'])
          first.links[0]!.send({ sub: 1, event: 'onPermission', ask: `ask-${id}`, data: [{ id }] });
        await wait(20);
        await first.server.close();
        await until(() => settled.length > 0);
        caller.relink(await second.dial());
        answer('allow_once');
        await wait(20);
        expect(settled).toStrictEqual([
          ['q1', null],
          ['q2', null],
        ]);
        // An answer that comes late reaches nobody: there `ask-q2` is somebody else's question.
        expect(second.asked).toStrictEqual([]);
      } finally {
        caller.link.close();
        await second.server.close();
      }
    });
  });
};
