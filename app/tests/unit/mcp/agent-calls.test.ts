/**
 * `core/agent-calls.ts` — the loop and runaway limits of ADR 0035 §5: hop depth, no cycles, a rate
 * per asking session and a queue cap per target. Pure, so both runtimes run it without an agent.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  AgentCallBook,
  agentCallsOpen,
  DEFAULT_AGENT_CALLS,
  originLine,
  remoteAgentReach,
} from '../../../src/core/agent-calls.ts';

function book(limits: Partial<typeof DEFAULT_AGENT_CALLS> = {}) {
  let now = 0;
  const b = new AgentCallBook(
    () => ({ ...DEFAULT_AGENT_CALLS, ...limits }),
    () => now,
  );
  return { b, tick: (ms: number) => (now += ms) };
}

export default async function run(): Promise<void> {
  await describe('agent calls are open by default (the person, 2026-12-19)', async () => {
    await it('lets every agent reach every session unless the person closed it', async () => {
      expect(DEFAULT_AGENT_CALLS.open).toBe(true);
      expect(agentCallsOpen(undefined)).toBe(true);
      expect(agentCallsOpen({})).toBe(true);
      expect(agentCallsOpen({ maxHops: 2 })).toBe(true);
      expect(agentCallsOpen({ open: false })).toBe(false);
    });
    await it('keeps the loop limits', async () => {
      expect(DEFAULT_AGENT_CALLS.maxHops).toBe(3);
      expect(DEFAULT_AGENT_CALLS.maxSendsPerMinute).toBe(6);
    });
  });

  await describe('remoteAgentReach (ADR 0035 §3)', async () => {
    const from = { device: 'dev_phone', session: 'ses_sender' };
    const records = [
      { id: 'ses_child', parent: 'ses_sender', parentDevice: 'dev_phone' },
      { id: 'ses_same_id_elsewhere', parent: 'ses_sender' },
      { id: 'ses_person' },
    ];
    await it('closed: only a session that remote session started here', async () => {
      const reach = remoteAgentReach(
        () => false,
        (id) => records.find((record) => record.id === id),
      );
      expect(reach('ses_child', from)).toBe(true);
      expect(reach('ses_same_id_elsewhere', from)).toBe(false);
      expect(reach('ses_person', from)).toBe(false);
      expect(reach('ses_unknown', from)).toBe(false);
    });
    await it('open to agents: any stored session here', async () => {
      const reach = remoteAgentReach(
        () => true,
        (id) => records.find((record) => record.id === id),
      );
      expect(reach('ses_person', from)).toBe(true);
      expect(reach('ses_unknown', from)).toBe(false);
    });
    await it('one whose folder was put away is only for whoever started it (ADR 0060)', async () => {
      const reach = remoteAgentReach(
        () => true,
        (id) => records.find((record) => record.id === id),
        () => true,
      );
      expect(reach('ses_child', from)).toBe(true);
      expect(reach('ses_person', from)).toBe(false);
    });
  });

  await describe('agent calls (ADR 0035 §5)', async () => {
    await it('defaults: open, 3 hops, 6 sends a minute, no limit on what waits', async () => {
      expect(DEFAULT_AGENT_CALLS).toStrictEqual({
        open: true,
        maxHops: 3,
        maxSendsPerMinute: 6,
      });
    });

    await it('counts hops along a chain and refuses past the limit', async () => {
      const { b } = book({ maxHops: 2 });
      expect(b.check('a', 'b')).toBe(null);
      b.sent('a', 'b', 'sent');
      expect(b.check('b', 'c')).toBe(null);
      b.sent('b', 'c', 'sent');
      expect(b.check('c', 'd')).toContain('2 hops');
    });

    await it('refuses a send back into the chain', async () => {
      const { b } = book();
      b.sent('a', 'b', 'sent');
      expect(b.check('b', 'a')).toContain('already');
      expect(b.check('b', 'b')).toContain('already');
    });

    await it('a turn the person caused starts a fresh chain', async () => {
      const { b } = book({ maxHops: 1 });
      b.sent('a', 'b', 'sent');
      expect(b.check('b', 'c')).not.toBe(null);
      b.idle('b');
      expect(b.check('b', 'c')).toBe(null);
    });

    await it('allows a fixed number of sends a minute per asking session', async () => {
      const { b, tick } = book({ maxSendsPerMinute: 2 });
      b.sent('a', 'x', 'sent');
      b.idle('x');
      b.sent('a', 'y', 'sent');
      expect(b.check('a', 'z')).toContain('2 agent messages a minute');
      tick(60_001);
      expect(b.check('a', 'z')).toBe(null);
    });

    await it('never refuses for what already waits at a target', async () => {
      const { b } = book({ maxSendsPerMinute: 99 });
      for (let i = 0; i < 10; i++) b.sent(`s${i}`, 't', 'queued');
      expect(b.check('c', 't')).toBe(null);
    });

    await it('the label line names the sender; the main session by role', async () => {
      expect(originLine(null)).toBe('[From the main session on this device]');
      expect(originLine('Count "files"')).toBe('[From session "Count \'files\'" on this device]');
    });
  });
}
