/**
 * `core/take-over-source.ts` (ADR 0040): when a session may move, what is handed over, and what the commit
 * does. Ports only; no window, no agent, no disk.
 */
import { describe, expect, it } from '@gjsify/unit';

import { appendTurns, listedOf, newSession, type SessionRecord, type SessionStore } from '@lotsman/session';
import type { SessionService } from '@lotsman/core';

import {
  agentAnswerSince,
  hostedPorts,
  takeOverHost,
  type SourceLive,
  type TakeOverSourcePorts,
} from '../../../src/core/take-over-source.ts';

const AT = '2026-12-20T10:00:00.000Z';

function rig(
  over: {
    live?: Record<string, SourceLive>;
    queued?: number;
    working?: string[];
    agent?: string;
    endFails?: boolean;
    state?: { ok: true; text: string } | { ok: false; reason: string };
    extra?: SessionRecord[];
  } = {},
) {
  const store = new Map<string, SessionRecord>();
  const put = (record: SessionRecord) => store.set(record.id, record);
  put(
    appendTurns(newSession({ id: 'ses_1', agent: over.agent ?? 'pi', cwd: '/syn/pc', title: 'T', at: AT }), [
      { kind: 'user', text: 'hello', at: AT },
    ]),
  );
  for (const record of over.extra ?? []) put(record);
  const log: string[] = [];
  const ports: TakeOverSourcePorts = {
    record: (id) => store.get(id),
    heads: () => [...store.values()],
    live: (id) => over.live?.[id] ?? null,
    queued: () => over.queued ?? 0,
    working: (id) => over.working?.includes(id) ?? false,
    ask: async (id, text) => {
      log.push(`ask ${id}: ${text.slice(0, 20)}`);
      return 'Pushed to x.';
    },
    end: async (id) => {
      log.push(`end ${id}`);
      if (over.endFails) throw new Error('would not stop');
    },
    mark: (id, change) => {
      log.push(`mark ${id}`);
      put(change(store.get(id)!));
    },
    readState: async (agent, cwd, id, account) => {
      log.push(`read ${agent} ${cwd} ${id}${account === undefined ? '' : ` on ${account}`}`);
      return over.state ?? { ok: true, text: '{"type":"session"}\n' };
    },
    now: () => AT,
  };
  return { host: takeOverHost(ports), log, store };
}

export default async () => {
  await describe('the source of a take-over (ADR 0040)', async () => {
    await it('says what the session is, and nothing for one that is not here', async () => {
      const { host } = rig();
      expect(host.describe('ses_1')).toStrictEqual({ agent: 'pi', cwd: '/syn/pc' });
      expect(host.describe('nope')).toBe(null);
    });

    await it('lets an idle session move, and names what stops a busy one', async () => {
      expect(rig().host.blocker('ses_1')).toBe(null);
      expect(rig({ live: { ses_1: 'running' } }).host.blocker('ses_1')).toContain('turn is running');
      expect(rig({ live: { ses_1: 'waiting' } }).host.blocker('ses_1')).toContain('waits for an answer');
      expect(rig({ queued: 2 }).host.blocker('ses_1')).toContain('queued');
      expect(rig().host.blocker('nope')).toContain('no such session');
      expect(rig({ working: ['ses_1'] }).host.blocker('ses_1')).toContain('Background work');
      expect(rig({ agent: 'opencode' }).host.blocker('ses_1')).toContain('cannot hand its conversation');
    });

    await it('is held by a child that still works, but not by one that is done or on another device', async () => {
      const child = (id: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
        ...newSession({ id, agent: 'pi', cwd: '/syn/pc', title: null, at: AT }),
        parent: 'ses_1',
        ...over,
      });
      const working = rig({ extra: [child('c1')], live: { c1: 'running' } });
      expect(working.host.blocker('ses_1')).toContain('still working');
      const done = rig({ extra: [child('c1')], live: { c1: 'idle' } });
      expect(done.host.blocker('ses_1')).toBe(null);
      const elsewhere = rig({ extra: [child('c1', { parentDevice: 'dev_x' })], live: { c1: 'running' } });
      expect(elsewhere.host.blocker('ses_1')).toBe(null);
    });

    await it('looks at grandchildren too', async () => {
      const kid = (id: string, parent: string): SessionRecord => ({
        ...newSession({ id, agent: 'pi', cwd: '/syn/pc', title: null, at: AT }),
        parent,
      });
      const r = rig({ extra: [kid('c1', 'ses_1'), kid('g1', 'c1')], live: { g1: 'running' } });
      expect(r.host.blocker('ses_1')).toContain('still working');
      const task = rig({ extra: [kid('c1', 'ses_1')], working: ['c1'] });
      expect(task.host.blocker('ses_1')).toContain('still working');
    });

    await it('looks again at the commit, and marks nothing when the session got busy meanwhile', async () => {
      const live: Record<string, SourceLive> = {};
      const r = rig({ live });
      expect(r.host.blocker('ses_1')).toBe(null);
      live['ses_1'] = 'waiting';
      let said = '';
      try {
        await r.host.finish('ses_1', { device: 'dev_phone', name: 'Phone' });
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).toContain('waits for an answer');
      expect(r.log.some((line) => line.startsWith('mark'))).toBe(false);
    });

    await it('does not move a session twice', async () => {
      const r = rig();
      await r.host.finish('ses_1', { device: 'dev_phone', name: 'Phone' });
      expect(r.host.blocker('ses_1')).toContain('continues on Phone');
    });

    await it('runs the hand-over round as one ordinary turn and returns the answer', async () => {
      const { host, log } = rig();
      expect(await host.runHandoffRound('ses_1', 'Phone')).toBe('Pushed to x.');
      expect(log[0]).toContain('ask ses_1');
    });

    await it('hands over the record and the agent’s file, or the record alone for an agent without one', async () => {
      const pi = await rig().host.exportTransfer('ses_1');
      expect(pi.record.id).toBe('ses_1');
      expect(pi.state).toStrictEqual({ agent: 'pi', text: '{"type":"session"}\n' });
      const other = await rig({ agent: 'opencode' }).host.exportTransfer('ses_1');
      expect(other.state).toBe(null);
    });

    await it('refuses to move a session whose agent file cannot be read, rather than move it empty', async () => {
      const r = rig({ state: { ok: false, reason: 'no file' } });
      let said = '';
      try {
        await r.host.exportTransfer('ses_1');
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).toBe('no file');
    });

    await it('changes its version when the conversation does', async () => {
      const r = rig();
      const before = r.host.version('ses_1');
      r.store.set('ses_1', appendTurns(r.store.get('ses_1')!, [{ kind: 'user', text: 'more', at: AT }]));
      expect(r.host.version('ses_1') === before).toBe(false);
    });

    await it('commits by the mark first, then ends the agent', async () => {
      const r = rig();
      const done = await r.host.finish('ses_1', { device: 'dev_phone', name: 'Phone' });
      expect(done).toStrictEqual({});
      expect(r.log).toStrictEqual(['mark ses_1', 'end ses_1']);
      expect(r.store.get('ses_1')!.movedTo).toStrictEqual({ device: 'dev_phone', name: 'Phone', at: AT });
    });

    await it('says so when it committed but the agent would not stop', async () => {
      const r = rig({ endFails: true });
      const done = await r.host.finish('ses_1', { device: 'dev_phone', name: 'Phone' });
      expect(done.cleanup).toContain('would not stop');
      expect(r.store.get('ses_1')!.movedTo?.name).toBe('Phone');
    });

    await it('does not commit, and ends nothing, when the mark cannot be made', async () => {
      const r = rig();
      let said = '';
      try {
        await r.host.finish('ses_1', { device: 'dev_phone', name: '  ' });
      } catch (error) {
        said = (error as Error).message;
      }
      expect(said).toContain('could not be marked');
      expect(r.log.some((line) => line.startsWith('end'))).toBe(false);
    });
  });

  await describe('the ports of a process that hosts sessions', async () => {
    const fake = () => {
      const records = new Map<string, SessionRecord>([
        [
          'ses_alien',
          newSession({
            id: 'ses_alien',
            agent: 'pi',
            cwd: '/syn/x',
            title: 'A',
            at: AT,
            principal: 'dev_x' as never,
          }),
        ],
        ['ses_1', newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'T', at: AT })],
      ]);
      const flushes: string[] = [];
      const store = {
        get: (id: string) => records.get(id),
        heads: () => [...records.values()].map(listedOf),
        update: (id: string, change: (r: SessionRecord) => SessionRecord) => {
          const next = change(records.get(id)!);
          records.set(id, next);
          return next;
        },
      } as unknown as SessionStore;
      let held = true;
      const service = {
        status: () => (held ? 'idle' : null),
        find: () =>
          held
            ? {
                controller: {
                  prompt: async (text: string) => {
                    records.set(
                      'ses_1',
                      appendTurns(records.get('ses_1')!, [
                        { kind: 'user', text, at: AT },
                        { kind: 'thought', text: 'hmm', at: AT },
                        { kind: 'agent', text: 'Pushed ', at: AT },
                        { kind: 'agent', text: 'to x.', at: AT },
                      ]),
                    );
                  },
                },
              }
            : undefined,
        end: async () => {
          held = false;
          return true;
        },
      } as unknown as SessionService;
      const ports = hostedPorts({
        store,
        service,
        flush: () => flushes.push('flush'),
        readState: async () => ({ ok: true, text: '' }),
        now: () => AT,
      });
      return { ports, flushes };
    };

    await it('takes the agent’s words of the round, and not the person’s line or its thoughts', async () => {
      const { ports } = fake();
      expect(await ports.ask('ses_1', 'hand over')).toBe('Pushed to x.');
      expect(agentAnswerSince([], 0)).toBe('');
    });

    await it('does not see a record another principal filed', async () => {
      const { ports } = fake();
      expect(ports.record('ses_alien')).toBe(undefined);
      expect(ports.heads().some((record) => record.id === 'ses_alien')).toBe(false);
    });

    await it('has nothing to say for a session no host holds, and flushes the writer before it reads', async () => {
      const { ports, flushes } = fake();
      await ports.end('ses_1');
      expect(await ports.ask('ses_1', 'hand over')).toBe('');
      expect(ports.record('ses_1')?.id).toBe('ses_1');
      expect(flushes.length > 0).toBe(true);
    });
  });
};
