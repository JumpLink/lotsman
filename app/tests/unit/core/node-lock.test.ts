/**
 * One device node per profile (ADR 0030, plan 2.8): the lock file, stale holders, `listen` taking the
 * node from a window, and the window's keeper starting, handing over and taking back.
 */

import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NodeKeeper, NodeLock, STALE_MS, acquireForListen, type KeptNode } from '@lotsman/core';

function withDir<T>(body: (file: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-lock-'));
  return Promise.resolve(body(join(dir, 'devices', 'node.lock'))).finally(() =>
    rmSync(dir, { recursive: true, force: true }),
  );
}

interface World {
  now: number;
  alive: Set<number>;
}

function lockFor(file: string, pid: number, world: World): NodeLock {
  return new NodeLock({
    file,
    pid,
    now: () => new Date(world.now),
    alive: (p) => world.alive.has(p),
  });
}

class FakeNode implements KeptNode {
  started = 0;
  stopped = 0;
  async start() {
    this.started += 1;
  }
  async stop() {
    this.stopped += 1;
  }
}

export default async () => {
  await describe('device node lock', async () => {
    await it('only one process holds it, and the other is told who', async () => {
      await withDir((file) => {
        const world: World = { now: 1_000_000, alive: new Set([1, 2]) };
        const a = lockFor(file, 1, world);
        const b = lockFor(file, 2, world);
        expect(a.acquire('window').ok).toBe(true);
        const refused = b.acquire('window');
        expect(!refused.ok && refused.heldBy.pid).toBe(1);
        expect(!refused.ok && refused.heldBy.kind).toBe('window');
        a.release();
        expect(existsSync(file)).toBe(false);
        expect(b.acquire('listen').ok).toBe(true);
      });
    });

    await it('replaces the lock of a dead process and of a holder that stopped touching it', async () => {
      await withDir((file) => {
        const world: World = { now: 1_000_000, alive: new Set([1, 2]) };
        const a = lockFor(file, 1, world);
        const b = lockFor(file, 2, world);
        a.acquire('window');
        world.alive.delete(1);
        expect(b.acquire('window').ok).toBe(true);
        b.release();
        world.alive.add(1);
        a.acquire('window');
        world.now += STALE_MS + 1;
        expect(b.holder()).toBe(null);
        expect(b.acquire('window').ok).toBe(true);
        // The old holder finds out on its next touch.
        expect(a.touch()).toBe(false);
        expect(a.held).toBe(false);
      });
    });

    await it('treats a file it cannot read as no holder', async () => {
      await withDir((file) => {
        const world: World = { now: 1_000_000, alive: new Set([1]) };
        const a = lockFor(file, 1, world);
        expect(a.acquire('listen').ok).toBe(true);
        writeFileSync(file, 'garbage');
        expect(a.holder()).toBe(null);
      });
    });

    await it('listen asks a window to hand over and takes the node', async () => {
      await withDir(async (file) => {
        const world: World = { now: 1_000_000, alive: new Set([1, 2]) };
        const windowLock = lockFor(file, 1, world);
        const listenLock = lockFor(file, 2, world);
        const node = new FakeNode();
        const keeper = new NodeKeeper({ lock: windowLock, create: () => node });
        await keeper.tick();
        expect(keeper.state).toBe('running');
        expect(node.started).toBe(1);
        // listen waits; the window answers on its next tick.
        const taken = acquireForListen(listenLock, {
          waitMs: 1000,
          stepMs: 100,
          sleep: async () => {
            await keeper.tick();
          },
        });
        expect(await taken).toBe(null);
        expect(keeper.state).toBe('stopped');
        expect(node.stopped).toBe(1);
        expect(listenLock.holder()?.kind).toBe('listen');
        // While listen runs, the window waits and starts nothing.
        await keeper.tick();
        expect(keeper.state).toBe('listen');
        expect(node.started).toBe(1);
        // listen ends: the window takes the node back.
        listenLock.release();
        await keeper.tick();
        expect(keeper.state).toBe('running');
        expect(node.started).toBe(2);
      });
    });

    await it('a second listen is refused, not asked to yield', async () => {
      await withDir(async (file) => {
        const world: World = { now: 1_000_000, alive: new Set([1, 2]) };
        const first = lockFor(file, 1, world);
        const second = lockFor(file, 2, world);
        expect(await acquireForListen(first)).toBe(null);
        const holder = await acquireForListen(second, { waitMs: 300, stepMs: 100, sleep: async () => {} });
        expect(holder?.pid).toBe(1);
        expect(second.yieldRequested()).toBe(false);
      });
    });

    await it('the keeper gives up the lock when its node does not start', async () => {
      await withDir(async (file) => {
        const world: World = { now: 1_000_000, alive: new Set([1]) };
        const lock = lockFor(file, 1, world);
        const keeper = new NodeKeeper({
          lock,
          create: () => ({
            start: async () => {
              throw new Error('port in use');
            },
            stop: async () => {},
          }),
        });
        await keeper.tick();
        expect(keeper.state).toBe('stopped');
        expect(lock.held).toBe(false);
        expect(existsSync(file)).toBe(false);
      });
    });

    await it('dispose stops the node and releases the lock', async () => {
      await withDir(async (file) => {
        const world: World = { now: 1_000_000, alive: new Set([1]) };
        const lock = lockFor(file, 1, world);
        const node = new FakeNode();
        const keeper = new NodeKeeper({ lock, create: () => node });
        await keeper.tick();
        await keeper.dispose();
        expect(node.stopped).toBe(1);
        expect(existsSync(file)).toBe(false);
      });
    });
  });
};
