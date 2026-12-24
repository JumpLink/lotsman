/**
 * `core/session-offer.ts` (ADR 0040): which devices "Move to…" lists and why one is greyed out, and what
 * this device checks when another one offers it a session. Synthetic devices and sessions.
 */
import { describe, expect, it } from '@gjsify/unit';

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DeviceRight, HostInfo, SessionOffer, WireSession } from '@lotsman/core';

import { DEFAULT_SETTINGS, readSettings, saveSettings, withMainSession } from '../../../src/core/settings.ts';
import {
  OfferGate,
  answerOffer,
  moveTargets,
  offerNeedsYes,
  type OfferPorts,
} from '../../../src/core/session-offer.ts';

const info = (agents: string[], mayStart?: boolean): HostInfo => ({
  os: 'linux',
  arch: 'arm64',
  home: '/syn/home',
  agents: agents.map((id) => ({ id: `${id}:host`, label: id })),
  ...(mayStart === undefined ? {} : { mayStart }),
});

const peer = (
  over: { name?: string; online?: boolean; rights?: DeviceRight[]; info?: HostInfo | null } = {},
) => ({
  id: `dev_${(over.name ?? 'Phone').toLowerCase()}`,
  name: over.name ?? 'Phone',
  online: over.online ?? true,
  rights: over.rights ?? (['view', 'move'] as DeviceRight[]),
  info: over.info === undefined ? info(['pi'], true) : over.info,
});

const OFFER: SessionOffer = { device: 'dev_pc', name: 'PC', id: 'ses_1', report: 'Pushed.' };

function ports(over: Partial<OfferPorts> = {}) {
  const started: [SessionOffer, string][] = [];
  const session = { id: 'ses_1', agent: 'pi', label: 'Synthetic' } as unknown as WireSession;
  const value: OfferPorts = {
    here: 'Phone',
    list: async () => [session],
    agents: () => ['pi'],
    state: () => 'free',
    start: (offer, wire) => void started.push([offer, wire.agent]),
    waitMs: 50,
    ...over,
  };
  return { value, started };
}

export default async () => {
  await describe('where a session can move to', async () => {
    await it('lists online devices that run the same agent', async () => {
      const targets = moveTargets('pi', [
        peer(),
        peer({ name: 'Laptop', info: info(['claude', 'pi'], true) }),
        peer({ name: 'Off', online: false }),
        peer({ name: 'Other', info: info(['claude'], true) }),
      ]);
      expect(targets).toStrictEqual([
        { id: 'dev_phone', name: 'Phone', look: { os: 'linux' }, problem: null },
        { id: 'dev_laptop', name: 'Laptop', look: { os: 'linux' }, problem: null },
      ]);
    });

    await it('takes no agent for another whose name begins the same', async () => {
      expect(moveTargets('pi', [peer({ info: info(['pi-next'], true) })])).toStrictEqual([]);
    });

    await it('greys out a device that lacks a right, and says which and where', async () => {
      const problem = (over: Parameters<typeof peer>[0]): string =>
        moveTargets('pi', [peer(over)])[0]?.problem ?? 'none';
      expect(problem({ rights: ['view', 'start'] })).toContain('Take over sessions');
      expect(problem({ rights: ['move'] })).toContain('View questions');
      expect(problem({ info: info(['pi'], false) })).toContain('Start sessions');
      // An older Lotsman says nothing about starts, and knows no offers.
      expect(problem({ info: info(['pi']) })).toContain('Update');
      // It did not say what it runs: it may not have let this device ask.
      expect(problem({ info: null })).toContain('Phone');
      expect(problem({ info: null })).not.toBe('none');
    });
  });

  await describe('a session another device offers', async () => {
    await it('is taken once: accepted at once, with the agent from the list, not from the offer', async () => {
      const p = ports();
      const answer = await answerOffer(OFFER, p.value);
      expect(answer.accepted).toBe(true);
      expect(p.started).toStrictEqual([[OFFER, 'pi']]);
    });

    await it('is refused with a sentence when it cannot be taken, and nothing starts', async () => {
      const cases: [Partial<OfferPorts>, string][] = [
        [{ agents: () => ['claude'] }, 'Pi'],
        [{ list: async () => [] }, 'PC'],
        [{ list: () => Promise.reject(new Error('does not show its sessions')) }, 'does not show'],
        [{ list: () => new Promise(() => undefined) }, 'PC'],
        [{ state: () => 'busy' }, 'Phone'],
        [{ state: () => 'paused' }, 'Phone'],
      ];
      for (const [over, part] of cases) {
        const p = ports(over);
        const answer = await answerOffer(OFFER, p.value);
        expect(answer.accepted).toBe(false);
        expect(answer.message).toContain(part);
        expect(p.started).toStrictEqual([]);
      }
    });

    await it('one that got busy while the list was read is refused too', async () => {
      let busy = false;
      const p = ports({ state: () => (busy ? 'busy' : 'free') });
      const list = p.value.list;
      const slow: OfferPorts = {
        ...p.value,
        list: async (device) => {
          busy = true;
          return list(device);
        },
      };
      expect((await answerOffer(OFFER, slow)).accepted).toBe(false);
      expect(p.started).toStrictEqual([]);
    });

    await it('asks when the setting says so, and when the settings file is broken or cannot be read', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-offer-'));
      const file = join(dir, 'settings.json');
      const asks = (): boolean => offerNeedsYes(readSettings(file));
      try {
        expect(asks()).toBe(false);
        writeFileSync(file, JSON.stringify({ version: 1 }));
        expect(asks()).toBe(false);
        saveSettings(file, withMainSession(DEFAULT_SETTINGS, 'default', { askBeforeStart: true }));
        expect(asks()).toBe(true);
        writeFileSync(file, '{ "version": 1, "mainSes');
        expect(asks()).toBe(true);
        // A folder in its place: there, and not readable as a file.
        rmSync(file);
        mkdirSync(file);
        expect(asks()).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  await describe('how often another device may offer', async () => {
    const gate = () => {
      let now = 0;
      const value = new OfferGate(() => now);
      return { value, advance: (ms: number) => (now += ms) };
    };

    await it('counts every running pull from that device, whoever started it', async () => {
      const { value } = gate();
      value.begin('dev_pc');
      value.begin('dev_pc');
      value.end('dev_pc', 'kept-by-person');
      expect(value.state('dev_pc')).toBe('busy');
      expect(value.state('dev_tablet')).toBe('free');
      value.end('dev_pc', 'kept-by-person');
      expect(value.state('dev_pc')).toBe('free');
    });

    await it('pauses a device after an offer that came to nothing, longer each time, until one succeeds', async () => {
      const g = gate();
      const fail = (): void => {
        g.value.begin('dev_pc');
        g.value.end('dev_pc', 'failed');
      };
      fail();
      expect(g.value.state('dev_pc')).toBe('paused');
      expect(g.value.state('dev_tablet')).toBe('free');
      g.advance(30_000);
      expect(g.value.state('dev_pc')).toBe('free');
      fail();
      g.advance(30_000);
      expect(g.value.state('dev_pc')).toBe('paused');
      g.advance(30_000);
      expect(g.value.state('dev_pc')).toBe('free');
      for (let i = 0; i < 20; i++) fail();
      g.advance(30 * 60_000);
      expect(g.value.state('dev_pc')).toBe('free');
      g.value.begin('dev_pc');
      g.value.end('dev_pc', 'moved');
      fail();
      g.advance(30_000);
      expect(g.value.state('dev_pc')).toBe('free');
    });
  });
};
