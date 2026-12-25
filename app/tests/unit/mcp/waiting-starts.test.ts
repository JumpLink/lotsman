// Sub-sessions that wait for the processor (ADR 0063): the line itself, and what the asking agent is told.

import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp';
import type { AgentCommand, AgentHandle, OpenAgentOptions } from '@lotsman/core';

import { proofOf, type ControlRequest } from '../../../src/core/control-inbox.ts';
import { SessionDesk } from '../../../src/core/session-desk.ts';
import { LONGEST_WAIT_MS, RELEASE_EVERY_MS, WaitingStarts } from '../../../src/core/waiting-starts.ts';
import { FixtureAgent } from '../../support/fixture-agent.ts';
import { TestSessionHost } from '../../support/session-host.ts';

const MINUTE = 60_000;
const ABOUT = { title: 'Example', agent: 'alpha', parent: 'ses_parent' };

/** The line on a device whose processor, memory and clock the test sets. */
function line() {
  const device = { overloaded: true, room: true, now: 0, changed: 0 };
  const timers: (() => void)[] = [];
  const waiting = new WaitingStarts({
    overloaded: () => device.overloaded,
    room: () => device.room,
    now: () => device.now,
    onChange: () => void device.changed++,
    later: (run) => void timers.push(run),
  });
  const pass = (ms: number): void => {
    for (let gone = 0; gone < ms; gone += RELEASE_EVERY_MS) {
      device.now += RELEASE_EVERY_MS;
      for (const run of timers.splice(0)) run();
    }
  };
  return { device, waiting, pass, timers };
}

const TOKEN = 'synthetic-main-token-0002';
const ROOT = '/synthetic/root';
const ALPHA: AgentCommand = { id: 'alpha', title: 'Alpha', program: '/synthetic/alpha', args: [] };

function rig() {
  const queue = line();
  const host = new TestSessionHost({
    launchers: { alpha: ALPHA },
    open: (command: AgentCommand, index: number) => {
      const agent = new FixtureAgent({ sessionId: `ses_${command.id}_${index + 1}` });
      return async (open: OpenAgentOptions): Promise<AgentHandle> => {
        const client = new AcpClient({ transport: agent.transport, gate: open.gate });
        await client.initialize();
        return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
      };
    },
    defaultCwd: ROOT,
  });
  host.holdStart = (about) => queue.waiting.hold(about);
  host.dropStart = (id) => void queue.waiting.takeBack(id);
  const desk = new SessionDesk({
    host,
    token: TOKEN,
    limits: { roots: [ROOT], maxChildren: 2, askBeforeStart: false },
    realpath: (path) => path,
    sleep: () => new Promise(() => {}),
    mainId: () => 'ses_main',
    mint: () => 'synthetic-child-token-0001',
  });
  host.desk = desk;
  let n = 0;
  const call = (kind: ControlRequest['kind'], args: Record<string, unknown> = {}, by = TOKEN) => {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    return desk.handle({ id, kind, at: 0, args, proof: proofOf(by, id) });
  };
  const start = (title: string, by = TOKEN) =>
    call(
      'session_start',
      {
        settings: { agent: 'alpha', cwd: `${ROOT}/repo`, mode: 'manual', title },
        prompt: 'Count the files.',
      },
      by,
    );
  const token = desk.issue(() => 'ses_alpha_1');
  /** A child that is up already, which then asks for one of its own with `token`. */
  const child = async (): Promise<void> => {
    queue.device.overloaded = false;
    await start('Child');
    queue.device.overloaded = true;
  };
  return { ...queue, host, desk, call, start, token, child };
}

/** Until the desk has a notice that says `part`. */
async function told(desk: SessionDesk, part: string, holder?: string): Promise<string> {
  let all = '';
  for (let look = 0; look < 200; look++) {
    all += `${desk.takeNotices(holder) ?? ''}\n`;
    if (all.includes(part)) return all;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error(`no notice with "${part}": ${all}`);
}

export default async () => {
  await describe('waiting starts: the line', async () => {
    await it('holds nothing while the processor has time', async () => {
      const { device, waiting, timers } = line();
      device.overloaded = false;
      expect(waiting.hold(ABOUT)).toBe(null);
      expect(timers.length).toBe(0);
    });

    await it('lets one go after the other once it is over, in their order', async () => {
      const { device, waiting, pass, timers } = line();
      for (const title of ['a', 'b', 'c']) waiting.hold({ ...ABOUT, title });
      pass(10 * MINUTE);
      expect(waiting.list.length).toBe(3);
      device.overloaded = false;
      // Whoever comes now stands behind them.
      expect(waiting.hold({ ...ABOUT, title: 'd' }) === null).toBe(false);
      pass(RELEASE_EVERY_MS);
      expect(waiting.list.map(({ title }) => title)).toStrictEqual(['b', 'c', 'd']);
      pass(3 * RELEASE_EVERY_MS);
      expect(waiting.list).toStrictEqual([]);
      expect(timers.length).toBe(0);
    });

    await it('waits for memory too, unless the person starts it', async () => {
      const { device, waiting, pass } = line();
      const first = waiting.hold(ABOUT)!;
      const second = waiting.hold(ABOUT)!;
      device.overloaded = false;
      device.room = false;
      pass(5 * MINUTE);
      expect(waiting.list.length).toBe(2);
      expect(waiting.startNow(second.id)).toBe(true);
      expect(await second.go).toBe(true);
      expect(waiting.startNow(second.id)).toBe(false);
      expect(waiting.takeBack(first.id)).toBe(true);
      expect(await first.go).toBe(false);
    });

    await it('does not wait for ever: one after half an hour, the next ten minutes later', async () => {
      const { waiting, pass } = line();
      for (const title of ['a', 'b', 'c']) waiting.hold({ ...ABOUT, title });
      pass(LONGEST_WAIT_MS - MINUTE);
      expect(waiting.list.length).toBe(3);
      pass(2 * MINUTE);
      expect(waiting.list.length).toBe(2);
      pass(8 * MINUTE);
      expect(waiting.list.length).toBe(2);
      pass(2 * MINUTE);
      expect(waiting.list.length).toBe(1);
    });
  });

  await describe('waiting starts: the agent that asked', async () => {
    await it('is told that it waits, why, and that it starts by itself; then that it has', async () => {
      const r = rig();
      const answer = await r.start('Example child');
      expect(answer.ok).toBe(true);
      expect(answer.data).toStrictEqual({
        status: 'waiting',
        reason: 'processor',
        id: 'waiting-1',
        agent: 'alpha',
        mode: 'manual',
        cwd: `${ROOT}/repo`,
        title: 'Example child',
      });
      expect(answer.text).toContain('has been overloaded for minutes');
      expect(answer.text).toContain('starts by itself');
      expect(r.host.heads().length).toBe(0);
      expect((await r.call('sessions_list')).text).toContain('waiting-1  not started yet');

      r.device.overloaded = false;
      r.pass(RELEASE_EVERY_MS);
      expect(await told(r.desk, 'started now')).toContain(
        'Session Example child: started now, as ses_alpha_1.',
      );
      expect(r.desk.holds('ses_alpha_1')).toBe(true);
      expect((await r.call('sessions_list')).text).not.toContain('waiting-1');
    });

    await it('starts at once when nothing waits', async () => {
      const r = rig();
      r.device.overloaded = false;
      expect((await r.start('Example child')).data?.['status']).toBe('started');
    });

    await it('counts what waits against the limit, and gives the place back when it is taken back', async () => {
      const r = rig();
      await r.start('a');
      await r.start('b');
      expect((await r.start('c')).text).toContain('limit of 2 running sessions');
      const back = await r.call('session_stop', { id: 'waiting-1' });
      expect(back.data).toStrictEqual({ id: 'waiting-1', status: 'taken-back' });
      await new Promise((done) => setTimeout(done, 5));
      expect(r.desk.noticesPending).toBe(false);
      expect((await r.start('c')).data?.['status']).toBe('waiting');
      expect((await r.call('session_stop', { id: 'waiting-9' })).ok).toBe(false);
    });

    await it('hears of it under its new id when it was started over meanwhile', async () => {
      const r = rig();
      await r.child();
      expect((await r.start('Grandchild', r.token)).data?.['status']).toBe('waiting');
      r.desk.moved('ses_alpha_1', 'ses_fresh');
      r.device.overloaded = false;
      r.pass(RELEASE_EVERY_MS);
      await told(r.desk, 'started now', 'ses_fresh');
      expect(r.desk.holds('ses_alpha_2', 'ses_fresh')).toBe(true);
    });

    await it('starts nothing for a session that has ended', async () => {
      const r = rig();
      await r.child();
      await r.start('Grandchild', r.token);
      expect((await r.call('session_stop', { id: 'ses_alpha_1', end: true })).ok).toBe(true);
      expect(r.waiting.list).toStrictEqual([]);
      r.device.overloaded = false;
      r.pass(RELEASE_EVERY_MS);
      await new Promise((done) => setTimeout(done, 10));
      expect(r.host.heads().length).toBe(1);
    });

    await it('is told after a restart that it did not start', async () => {
      const r = rig();
      await r.start('Example child');
      const { notices } = r.desk.state;
      expect(notices[''] ?? []).toStrictEqual([
        'Proposed session Example child: not started; it waited for the processor when Lotsman ended. Start it again if you still need it.',
      ]);
      // Only for the file: nobody is told now.
      expect(r.desk.noticesPending).toBe(false);
    });
  });
};
