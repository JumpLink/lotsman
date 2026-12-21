/**
 * `questions/take-over-link.ts` (ADR 0040): the source's side of a take-over as the device channel serves
 * it, and the proxy a taking device drives it through. No network: the proxy calls the server directly.
 */
import { describe, expect, it } from '@gjsify/unit';

import { RpcError, type Device } from '@gjsify/peer';
import {
  TakeOverServer,
  parseTakeOverPayload,
  remoteTakeOverSource,
  takeOver,
  type TakeOverHost,
  type TakeOverPayload,
  type TakeOverTarget,
} from '@lotsman/core';
import { newSession } from '@lotsman/session';

const AT = '2026-12-20T10:00:00.000Z';

const phone = (rights: string[] = ['view', 'move'], over: Partial<Device> = {}): Device =>
  ({ id: 'dev_phone', name: 'Phone', rights, ...over }) as unknown as Device;

function payload(textLength = 10): TakeOverPayload {
  return {
    record: newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'Synthetic', at: AT }),
    state: { agent: 'pi', text: 'x'.repeat(textLength) },
  };
}

function rig(
  over: {
    host?: Partial<TakeOverHost> | null;
    devices?: Device[];
    now?: () => number;
    size?: number;
  } = {},
) {
  const log: string[] = [];
  const announced: [string, unknown][] = [];
  let version = 'v1';
  const host: TakeOverHost = {
    describe: (id) => (id === 'ses_1' ? { agent: 'pi', cwd: '/syn/pc' } : null),
    blocker: () => null,
    runHandoffRound: async (_id, to) => {
      log.push(`round ${to}`);
      return 'Pushed to branch x.';
    },
    exportTransfer: async () => {
      log.push('export');
      return payload(over.size ?? 10);
    },
    version: () => version,
    finish: async (id, to) => {
      log.push(`finish ${id} ${to.device} ${to.name}`);
      return {};
    },
    ...over.host,
  };
  const devices = new Map((over.devices ?? [phone()]).map((device) => [device.id, device]));
  const server = new TakeOverServer({
    devices: { get: (id) => devices.get(id) },
    host: over.host === null ? undefined : host,
    now: over.now ?? (() => Date.now()),
    announce: (topic, data) => announced.push([topic, data]),
    log: () => undefined,
  });
  const call = (who: Device) => async (method: string, params: unknown) => server.handle(method, params, who);
  return { server, host, log, announced, call, bump: () => (version = 'v2') };
}

const target = (log: string[], fail = false): TakeOverTarget => ({
  hasAgent: () => true,
  review: async (report) => {
    log.push(`review ${report ?? 'none'}`);
    return 'accept';
  },
  adopt: async (transfer, note) => {
    log.push(
      `adopt ${(transfer as TakeOverPayload).record.id} ${note.includes('taken over') ? 'note' : 'nonote'}`,
    );
    if (fail) throw new Error('disk full');
  },
  discard: async () => {
    log.push('discard');
  },
});

const REQ = {
  sessionId: 'ses_1',
  agent: 'pi',
  fromName: 'PC',
  toName: 'Phone',
  toDevice: 'dev_phone',
  round: true,
};

const refusal = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof RpcError) return `${error.code}: ${error.message}`;
    throw error;
  }
  return 'no error';
};

export default async () => {
  await describe('serving a take-over (ADR 0040)', async () => {
    await it('needs view and move on the asking device, read now, and a device that is not revoked', async () => {
      for (const who of [
        phone(['view']),
        phone(['move']),
        phone([]),
        phone(['view', 'move'], { revokedAt: 1 }),
      ]) {
        const r = rig({ devices: [who] });
        expect(
          (await refusal(() => r.server.handle('s.take', { id: 'ses_1' }, who))).startsWith('forbidden'),
        ).toBe(true);
        expect(r.log).toStrictEqual([]);
      }
      const r = rig({ devices: [] });
      expect(
        (await refusal(() => r.server.handle('s.take', { id: 'ses_1' }, phone()))).startsWith('forbidden'),
      ).toBe(true);
    });

    await it('says what is wrong: no such session, a busy one, a host that hands none over', async () => {
      const r = rig();
      expect(await refusal(() => r.server.handle('s.take', { id: 'nope' }, phone()))).toContain(
        'unknown-session',
      );
      const busy = rig({ host: { blocker: () => 'a turn is running' } });
      expect(await refusal(() => busy.server.handle('s.take', { id: 'ses_1' }, phone()))).toBe(
        'refused: a turn is running',
      );
      const none = rig({ host: null });
      expect(await refusal(() => none.server.handle('s.take', { id: 'ses_1' }, phone()))).toContain(
        'refused',
      );
      expect(await refusal(() => r.server.handle('s.take', {}, phone()))).toContain('malformed');
    });

    await it('reserves a session for one take-over at a time, until it is released or expires', async () => {
      let now = 1_000;
      const r = rig({ now: () => now });
      const first = (await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string };
      expect(await refusal(() => r.server.handle('s.take', { id: 'ses_1' }, phone()))).toContain('already');
      await r.server.handle('s.release', { ticket: first.ticket }, phone());
      expect(
        ((await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string }).ticket,
      ).toBeTruthy();
      now += 31 * 60_000;
      expect(
        ((await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string }).ticket,
      ).toBeTruthy();
    });

    await it('lets only the device that took the ticket use it', async () => {
      const tablet = phone(['view', 'move'], { id: 'dev_tablet', name: 'Tablet' });
      const r = rig({ devices: [phone(), tablet] });
      const { ticket } = (await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string };
      for (const method of ['s.round', 's.fetch', 's.confirm'])
        expect(
          (await refusal(() => r.server.handle(method, { ticket, offset: 0 }, tablet))).startsWith(
            'forbidden',
          ),
        ).toBe(true);
      expect(
        await refusal(() => r.server.handle('s.fetch', { ticket: 'tk_none', offset: 0 }, phone())),
      ).toContain('expired');
    });

    await it('runs a whole take-over through the proxy: round, card, the transfer in pieces, commit, announce', async () => {
      const r = rig({ size: 250_000 });
      const events: string[] = [];
      const result = await takeOver(REQ, remoteTakeOverSource(r.call(phone())), target(events));
      expect(result).toStrictEqual({ state: 'moved' });
      expect(r.log).toStrictEqual(['round Phone', 'export', 'finish ses_1 dev_phone Phone']);
      expect(events).toStrictEqual(['review Pushed to branch x.', 'adopt ses_1 note']);
      expect(r.announced).toStrictEqual([['s.moved', { id: 'ses_1', to: 'dev_phone' }]]);
    });

    await it('moves without the round when the person chose so', async () => {
      const r = rig();
      const events: string[] = [];
      await takeOver({ ...REQ, round: false }, remoteTakeOverSource(r.call(phone())), target(events));
      expect(r.log.includes('round Phone')).toBe(false);
      expect(events[0]).toBe('review none');
    });

    await it('does not commit a session that changed after the transfer, and the taker discards', async () => {
      const r = rig();
      const events: string[] = [];
      const asTarget: TakeOverTarget = {
        ...target(events),
        adopt: async () => {
          events.push('adopt');
          r.bump();
        },
      };
      const result = await takeOver(REQ, remoteTakeOverSource(r.call(phone())), asTarget);
      expect(result.state).toBe('failed');
      expect('reason' in result && result.reason.includes('changed')).toBe(true);
      expect(events).toContain('adopt');
      expect(r.log.some((line) => line.startsWith('finish'))).toBe(false);
      expect(r.announced).toStrictEqual([]);
      // The reservation is gone: the session can be taken again.
      expect(
        ((await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string }).ticket,
      ).toBeTruthy();
    });

    await it('gives the reservation back when the target declines or cannot adopt', async () => {
      const r = rig();
      const declining: TakeOverTarget = { ...target([]), review: async () => 'decline' };
      expect((await takeOver(REQ, remoteTakeOverSource(r.call(phone())), declining)).state).toBe('declined');
      const failing = await takeOver(REQ, remoteTakeOverSource(r.call(phone())), target([], true));
      expect(failing.state).toBe('failed');
      expect(
        ((await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string }).ticket,
      ).toBeTruthy();
    });

    await it('refuses what a taker may ask for beyond a chunk or an offset', async () => {
      const r = rig();
      const { ticket } = (await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string };
      expect(await refusal(() => r.server.handle('s.fetch', { ticket, offset: -1 }, phone()))).toContain(
        'malformed',
      );
      expect(await refusal(() => r.server.handle('s.fetch', { ticket, offset: 1.5 }, phone()))).toContain(
        'malformed',
      );
    });

    await it('asks again when the answer to a commit was lost, and commits once', async () => {
      const r = rig();
      let lost = 1;
      const call = async (method: string, params: unknown) => {
        const answer = await r.server.handle(method, params, phone());
        if (method === 's.confirm' && lost-- > 0) throw new Error('timed out');
        return answer;
      };
      const events: string[] = [];
      const result = await takeOver(REQ, remoteTakeOverSource(call), target(events));
      expect(result.state).toBe('moved');
      expect(r.log.filter((line) => line.startsWith('finish')).length).toBe(1);
      expect(events).not.toContain('discard');
    });

    await it('says "unconfirmed" and keeps the copy when no answer to the commit ever comes', async () => {
      const r = rig();
      const call = async (method: string, params: unknown) => {
        const answer = await r.server.handle(method, params, phone());
        if (method === 's.confirm') throw new Error('timed out');
        return answer;
      };
      const events: string[] = [];
      const result = await takeOver(REQ, remoteTakeOverSource(call), target(events));
      expect(result.state).toBe('unconfirmed');
      expect(events).not.toContain('discard');
    });

    await it('takes a timeout and a closed channel for a lost answer, not for a no of the source', async () => {
      // `@gjsify/peer` reports both as an `RpcError`, like an answer.
      for (const code of ['timeout', 'closed']) {
        const r = rig();
        let lost = 1;
        const once = async (method: string, params: unknown) => {
          const answer = await r.server.handle(method, params, phone());
          if (method === 's.confirm' && lost-- > 0) throw new RpcError(code, 'synthetic');
          return answer;
        };
        const events: string[] = [];
        expect((await takeOver(REQ, remoteTakeOverSource(once), target(events))).state).toBe('moved');
        expect(events).not.toContain('discard');

        const never = rig();
        const lose = async (method: string, params: unknown) => {
          const answer = await never.server.handle(method, params, phone());
          if (method === 's.confirm') throw new RpcError(code, 'synthetic');
          return answer;
        };
        const kept: string[] = [];
        expect((await takeOver(REQ, remoteTakeOverSource(lose), target(kept))).state).toBe('unconfirmed');
        expect(kept).not.toContain('discard');
      }
    });

    await it('discards what adopt filed when adopt throws', async () => {
      const r = rig();
      const events: string[] = [];
      const result = await takeOver(REQ, remoteTakeOverSource(r.call(phone())), target(events, true));
      expect(result.state).toBe('failed');
      expect(events).toContain('discard');
    });

    await it('builds the transfer once for parallel fetches, and runs the round once', async () => {
      const r = rig();
      const { ticket } = (await r.server.handle('s.take', { id: 'ses_1' }, phone())) as { ticket: string };
      await Promise.all([
        r.server.handle('s.fetch', { ticket, offset: 0 }, phone()),
        r.server.handle('s.fetch', { ticket, offset: 0 }, phone()),
      ]);
      await r.server.handle('s.round', { ticket }, phone());
      await r.server.handle('s.round', { ticket }, phone());
      expect(r.log.filter((line) => line === 'export').length).toBe(1);
      expect(r.log.filter((line) => line.startsWith('round')).length).toBe(1);
    });

    await it('holds only a few open hand-overs per device', async () => {
      const r = rig({
        host: { describe: (id) => ({ agent: 'pi', cwd: `/syn/${id}` }) },
      });
      for (let i = 0; i < 4; i++) await r.server.handle('s.take', { id: `ses_${i}` }, phone());
      expect(await refusal(() => r.server.handle('s.take', { id: 'ses_9' }, phone()))).toContain('refused');
    });

    await it('drops the tickets of a device that lost the right', async () => {
      const device = phone();
      const other = phone(['view', 'move'], { id: 'dev_tablet', name: 'Tablet' });
      const r = rig({
        devices: [device, other],
        host: { describe: (id) => ({ agent: 'pi', cwd: `/syn/${id}` }) },
      });
      const { ticket } = (await r.server.handle('s.take', { id: 'ses_1' }, device)) as { ticket: string };
      (device as { rights: string[] }).rights = ['view'];
      // Any later call sweeps: the right was taken, so the reservation is gone, even once it is back.
      await r.server.handle('s.take', { id: 'ses_2' }, other);
      (device as { rights: string[] }).rights = ['view', 'move'];
      expect(await refusal(() => r.server.handle('s.fetch', { ticket, offset: 0 }, device))).toContain(
        'expired',
      );
    });

    await it('accepts only a payload for the session that was asked for', async () => {
      const good = JSON.stringify(payload());
      expect(parseTakeOverPayload(good, 'ses_1')?.record.id).toBe('ses_1');
      expect(parseTakeOverPayload(good, 'ses_2')).toBe(null);
      const withAuthority = JSON.parse(good) as { record: Record<string, unknown> };
      withAuthority.record['grants'] = ['all'];
      expect(parseTakeOverPayload(JSON.stringify(withAuthority), 'ses_1')).toBe(null);
      const badTurn = JSON.parse(good) as { record: { turns: unknown[] } };
      badTurn.record.turns = ['nope'];
      expect(parseTakeOverPayload(JSON.stringify(badTurn), 'ses_1')).toBe(null);
    });
  });
};
