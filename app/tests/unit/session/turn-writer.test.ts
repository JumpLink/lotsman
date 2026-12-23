import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createSessionStore,
  createTurnWriter,
  deferrable,
  MAX_TRIES,
  newSession,
  type Schedule,
  type TranscriptEntry,
} from '@lotsman/session';

const AT = '2026-09-30T10:00:00.000Z';

const agent = (text: string): TranscriptEntry => ({ kind: 'agent', text, at: AT });
const user = (text: string): TranscriptEntry => ({ kind: 'user', text, at: AT, prompt: true });

async function withStore(
  run: (store: ReturnType<typeof createSessionStore>, file: string) => Promise<void> | void,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-writer-'));
  try {
    const file = join(dir, 'sessions.json');
    const store = createSessionStore(file);
    store.create(newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: AT }));
    store.create(newSession({ id: 'b', agent: 'opencode', cwd: '/tmp', at: AT }));
    await run(store, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A schedule the test fires by hand, counting what was armed. */
function manualSchedule(): {
  schedule: Schedule;
  fire: () => void;
  armed: () => number;
  delay: () => number;
} {
  let pending: (() => void) | null = null;
  let armed = 0;
  let delay = 0;
  return {
    delay: () => delay,
    schedule: (run, delayMs) => {
      armed++;
      delay = delayMs;
      pending = run;
      return () => {
        pending = null;
      };
    },
    fire: () => {
      const run = pending;
      pending = null;
      run?.();
    },
    armed: () => armed,
  };
}

/** Counts store writes, so a test can say "one write for the whole burst". */
function counting(store: ReturnType<typeof createSessionStore>) {
  let writes = 0;
  return {
    appendMany: (batches: ReadonlyMap<string, readonly TranscriptEntry[]>) => {
      writes++;
      return store.appendMany(batches);
    },
    writes: () => writes,
  };
}

export default async () => {
  await describe('deferrable', async () => {
    await it('agent output may wait; a prompt or a host line may not', async () => {
      expect(deferrable([agent('x'), { kind: 'tool', text: 't', at: AT }])).toBe(true);
      expect(deferrable([agent('x'), user('hi')])).toBe(false);
      expect(deferrable([{ kind: 'host', text: 'h', at: AT }])).toBe(false);
    });
  });

  await describe('createTurnWriter', async () => {
    await it('writes a burst of chunks from two chats in ONE store write', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const counted = counting(store);
        const writer = createTurnWriter(counted, { schedule: clock.schedule });
        for (let i = 0; i < 50; i++) {
          writer.append('a', [agent(`a${i} `)]);
          writer.append('b', [agent(`b${i} `)]);
        }
        expect(counted.writes()).toBe(0);
        expect(clock.armed()).toBe(1);
        expect(writer.pending).toBe(100);
        clock.fire();
        expect(counted.writes()).toBe(1);
        expect(writer.pending).toBe(0);
        expect(store.get('a')?.turns.length).toBe(50);
        expect(
          store
            .get('b')
            ?.turns.map((t) => t.text)
            .join(''),
        ).toContain('b49');
      });
    });

    await it('keeps the order of lines within a conversation', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const writer = createTurnWriter(store, { schedule: clock.schedule });
        writer.append('a', [agent('1')]);
        writer.append('a', [agent('2'), agent('3')]);
        clock.fire();
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['1', '2', '3']);
      });
    });

    await it('a prompt is written at once, with the output queued before it', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const counted = counting(store);
        const writer = createTurnWriter(counted, { schedule: clock.schedule });
        writer.append('a', [agent('before')]);
        writer.append('a', [user('next')]);
        expect(counted.writes()).toBe(1);
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['before', 'next']);
        // The armed timer finds nothing left to write.
        clock.fire();
        expect(counted.writes()).toBe(1);
      });
    });

    await it('an on-demand write throws, so a host entry still fails loudly', async () => {
      const writer = createTurnWriter(
        {
          appendMany: () => {
            throw new Error('disk full');
          },
        },
        { schedule: manualSchedule().schedule },
      );
      expect(() => writer.append('a', [{ kind: 'host', text: 'h', at: AT }])).toThrow();
    });

    await it('a deferred write that fails is reported, not thrown into the main loop', async () => {
      const clock = manualSchedule();
      const errors: string[] = [];
      const writer = createTurnWriter(
        {
          appendMany: () => {
            throw new Error('disk full');
          },
        },
        { schedule: clock.schedule, onError: (message) => errors.push(message) },
      );
      writer.append('a', [agent('x')]);
      clock.fire();
      expect(errors).toStrictEqual(['disk full (will try again)']);
      expect(writer.pending).toBe(1);
    });

    /** A store whose writes fail while `broken` says so: wholly (`*`) or for one conversation. */
    const flaky = (store: ReturnType<typeof createSessionStore>) => {
      const state: { broken: string | null } = { broken: '*' };
      return {
        state,
        appendMany: (batches: ReadonlyMap<string, readonly TranscriptEntry[]>) => {
          if (state.broken === '*') throw new Error('disk full');
          const bad = [...batches.keys()].filter((id) => id === state.broken);
          const result = store.appendMany(new Map([...batches].filter(([id]) => id !== state.broken)));
          return { ...result, failed: new Map(bad.map((id) => [id, new Error('broken file')])) };
        },
      };
    };

    await it('a deferred write that failed is tried again, later each time, with what came since', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const disk = flaky(store);
        const writer = createTurnWriter(disk, { schedule: clock.schedule, delayMs: 100, onError: () => {} });
        writer.append('a', [agent('1')]);
        clock.fire();
        expect(clock.delay()).toBe(200);
        writer.append('a', [agent('2')]);
        clock.fire();
        expect(clock.delay()).toBe(400);
        disk.state.broken = null;
        clock.fire();
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['1', '2']);
        expect(writer.pending).toBe(0);
        writer.append('a', [agent('3')]);
        expect(clock.delay()).toBe(100);
      });
    });

    await it('a prompt that failed leaves the queue, the output before it stays', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const disk = flaky(store);
        const writer = createTurnWriter(disk, { schedule: clock.schedule, onError: () => {} });
        writer.append('a', [agent('before')]);
        expect(() => writer.append('a', [user('next')])).toThrow();
        expect(writer.pending).toBe(1);
        disk.state.broken = null;
        writer.append('a', [user('next')]);
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['before', 'next']);
      });
    });

    await it('one broken conversation costs no other its lines, and is given up in the end', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const errors: string[] = [];
        const disk = flaky(store);
        disk.state.broken = 'a';
        const writer = createTurnWriter(disk, { schedule: clock.schedule, onError: (m) => errors.push(m) });
        writer.append('a', [agent('x')]);
        // Another chat's prompt is written and does not fail for it.
        writer.append('b', [user('fine')]);
        expect(store.get('b')?.turns.map((t) => t.text)).toStrictEqual(['fine']);
        expect(() => writer.flush()).toThrow();
        for (let n = 0; n < MAX_TRIES; n += 1) clock.fire();
        expect(errors.at(-1)).toBe('broken file (gave up, 1 lines lost)');
        expect(writer.pending).toBe(0);
        writer.flush();
      });
    });

    await it('a conversation the store lost costs only its own lines', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const errors: string[] = [];
        const writer = createTurnWriter(store, { schedule: clock.schedule, onError: (m) => errors.push(m) });
        writer.append('gone', [agent('x')]);
        writer.append('a', [agent('kept')]);
        clock.fire();
        expect(errors).toStrictEqual(['no session with id gone']);
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['kept']);
      });
    });

    await it('flush writes now and disarms the timer', async () => {
      await withStore((store) => {
        const clock = manualSchedule();
        const counted = counting(store);
        const writer = createTurnWriter(counted, { schedule: clock.schedule });
        writer.append('a', [agent('x')]);
        writer.flush();
        expect(counted.writes()).toBe(1);
        clock.fire();
        expect(counted.writes()).toBe(1);
        writer.flush();
        expect(counted.writes()).toBe(1);
      });
    });
  });

  await describe('createSessionStore — several writers', async () => {
    await it('a write after another process wrote keeps that process’s change', async () => {
      await withStore((store, file) => {
        store.append('a', [agent('mine')]);
        // Another process (the CLI) adds a session behind this store's back.
        createSessionStore(file).create(newSession({ id: 'c', agent: 'opencode', cwd: '/tmp', at: AT }));
        store.append('a', [agent('again')]);
        expect(createSessionStore(file).get('c')?.id).toBe('c');
        expect(
          createSessionStore(file)
            .get('a')
            ?.turns.map((t) => t.text),
        ).toStrictEqual(['mine', 'again']);
      });
    });

    await it('records returned by all() are not the cached ones', async () => {
      await withStore((store) => {
        store.append('a', [agent('x')]);
        const listed = store.all().find((r) => r.id === 'a');
        listed?.turns.push(agent('mutated by a caller'));
        store.append('a', [agent('y')]);
        expect(store.get('a')?.turns.map((t) => t.text)).toStrictEqual(['x', 'y']);
      });
    });
  });
};
