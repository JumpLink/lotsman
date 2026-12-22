/**
 * `questions/offer-link.ts` (ADR 0040, amendment on moves the source starts): the offer the source sends
 * (`OfferSender`), what the target answers (`serveOffer`), and `listen` handing one to its window
 * (`OfferRelay`). The pull that follows is the real `takeOver` over the real `TakeOverServer`; no network.
 */
import { describe, expect, it } from '@gjsify/unit';

import { RpcError, type Device } from '@gjsify/peer';
import {
  HANDOFF_REPORT_MAX,
  OfferRelay,
  OfferSender,
  TakeOverServer,
  remoteTakeOverSource,
  serveOffer,
  takeOver,
  type OfferAnswer,
  type SessionOffer,
  type TakeOverHost,
  type TakeOverTarget,
} from '@lotsman/core';
import { newSession } from '@lotsman/session';

const AT = '2026-12-22T10:00:00.000Z';

const device = (id: string, name: string, rights: string[], over: Partial<Device> = {}): Device =>
  ({ id, name, rights, ...over }) as unknown as Device;

const sentence = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return error instanceof RpcError
      ? `${error.code}: ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
  }
  return 'no error';
};

/** A source device: its take-over server and the sender beside it, wired as the device node does. */
function source(
  over: {
    rights?: string[];
    revoked?: boolean;
    host?: Partial<TakeOverHost> | null;
    request?: (method: string, params: unknown) => Promise<unknown>;
  } = {},
) {
  let now = 1_000;
  const log: string[] = [];
  const sent: [string, unknown][] = [];
  const phone = device(
    'dev_phone',
    'Phone',
    over.rights ?? ['view', 'move'],
    over.revoked ? { revokedAt: 1 } : {},
  );
  const host: TakeOverHost = {
    describe: (id) => (id === 'ses_1' ? { agent: 'pi', cwd: '/syn/pc' } : null),
    blocker: () => null,
    runHandoffRound: async (_id, to) => {
      log.push(`round ${to}`);
      return 'Pushed to branch x.';
    },
    exportTransfer: async () => ({
      record: newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'Synthetic', at: AT }),
      state: { agent: 'pi', text: 'state' },
    }),
    version: () => 'v1',
    finish: async () => {
      log.push('finish');
      return {};
    },
    ...over.host,
  };
  const devices = { get: (id: string) => (id === phone.id ? phone : undefined) };
  const sender: OfferSender = new OfferSender({
    devices,
    host: over.host === null ? undefined : host,
    now: () => now,
    request: async (_device, method, params) => {
      sent.push([method, params]);
      return over.request ? over.request(method, params) : { message: 'on its way' };
    },
  });
  const server = new TakeOverServer({
    devices,
    host,
    now: () => now,
    announce: () => undefined,
    log: () => undefined,
    onTicket: (event) => sender.note(event),
  });
  return {
    sender,
    server,
    phone,
    log,
    sent,
    advance: (ms: number) => {
      now += ms;
      server.sweep();
      sender.sweep();
    },
    call: async (method: string, params: unknown) => server.handle(method, params, phone),
  };
}

const target = (log: string[], verdict: 'accept' | 'decline' = 'accept'): TakeOverTarget => ({
  hasAgent: () => true,
  review: async (report) => {
    log.push(`review ${report ?? 'none'}`);
    return verdict;
  },
  adopt: async (_transfer, note) => void log.push(note.includes('Pushed to') ? 'adopt+report' : 'adopt'),
  discard: async () => void log.push('discard'),
});

const REQ = {
  sessionId: 'ses_1',
  agent: 'pi',
  fromName: 'PC',
  toName: 'Phone',
  toDevice: 'dev_phone',
  round: false,
};

export default async () => {
  await describe('offering a session: the source (ADR 0040)', async () => {
    await it('runs the round here and gives its report, or runs none', async () => {
      const s = source();
      expect(await s.sender.prepare('dev_phone', 'ses_1', true)).toBe('Pushed to branch x.');
      expect(await s.sender.prepare('dev_phone', 'ses_1', false)).toBe(null);
      expect(s.log).toStrictEqual(['round Phone']);
      expect(s.sent).toStrictEqual([]);
    });

    await it('an empty report is no report: no agent ran, so nobody wrote one', async () => {
      const s = source({ host: { runHandoffRound: async () => '  ' } });
      expect(await s.sender.prepare('dev_phone', 'ses_1', true)).toBe(null);
    });

    await it('spends no turn on a move that cannot happen', async () => {
      const busy = source({ host: { blocker: () => 'A turn is running.' } });
      expect(await sentence(() => busy.sender.prepare('dev_phone', 'ses_1', true))).toBe(
        'A turn is running.',
      );
      for (const rights of [['view'], ['move'], []]) {
        const s = source({ rights });
        const why = await sentence(() => s.sender.prepare('dev_phone', 'ses_1', true));
        expect(why).toContain('Phone');
        expect(why.includes('Take over sessions')).toBe(!rights.includes('move'));
        expect(why.includes('View questions')).toBe(!rights.includes('view'));
        expect((await s.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(false);
        expect(s.log).toStrictEqual([]);
        expect(s.sent).toStrictEqual([]);
      }
      const revoked = source({ revoked: true });
      expect(await sentence(() => revoked.sender.prepare('dev_phone', 'ses_1', true))).not.toBe('no error');
      const none = source({ host: null });
      expect(await sentence(() => none.sender.prepare('dev_phone', 'ses_1', true))).not.toBe('no error');
    });

    await it('sends the id and the report, cut to what the note keeps', async () => {
      const s = source();
      await s.sender.offer('dev_phone', 'ses_1', 'x'.repeat(HANDOFF_REPORT_MAX + 500));
      const [method, params] = s.sent[0]!;
      expect(method).toBe('s.offer');
      expect((params as { id: string }).id).toBe('ses_1');
      expect((params as { report: string }).report.length).toBe(HANDOFF_REPORT_MAX + 1);
      const plain = source();
      await plain.sender.offer('dev_phone', 'ses_1', null);
      expect(plain.sent[0]![1]).toStrictEqual({ id: 'ses_1' });
    });

    await it("hands on the target's no, and says so when its Lotsman does not know offers", async () => {
      const no = source({
        request: async () => {
          throw new RpcError('refused', 'Phone does not run pi.');
        },
      });
      expect(await no.sender.offer('dev_phone', 'ses_1', null)).toStrictEqual({
        accepted: false,
        message: 'Phone does not run pi.',
      });
      const old = source({
        request: async () => {
          throw new RpcError('unknown-method', 'no method s.offer');
        },
      });
      const answer = await old.sender.offer('dev_phone', 'ses_1', null);
      expect(answer.accepted).toBe(false);
      expect(answer.message).toContain('Update');
      const away = source({
        request: async () => {
          throw new Error('not connected');
        },
      });
      expect((await away.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(false);
    });

    await it('a session is offered once at a time, and again once the first offer is over', async () => {
      const s = source();
      expect((await s.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(true);
      expect((await s.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(false);
      expect(s.sent.length).toBe(1);
      s.advance(5 * 60_000);
      expect((await s.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(true);
    });
  });

  await describe('offering a session: how the source learns the outcome', async () => {
    await it('the confirm of the pull means moved, and the report reached the note without a second round', async () => {
      const s = source();
      await s.sender.offer('dev_phone', 'ses_1', 'Pushed to branch x.');
      const events: string[] = [];
      const pull = await takeOver(
        { ...REQ, report: 'Pushed to branch x.' },
        remoteTakeOverSource(s.call),
        target(events),
      );
      expect(pull.state).toBe('moved');
      expect(events).toStrictEqual(['review Pushed to branch x.', 'adopt+report']);
      expect(s.log).toStrictEqual(['finish']);
      expect(await s.sender.outcome('ses_1')).toStrictEqual({ state: 'moved' });
    });

    await it('a pull that is faster than the answer to the offer still counts', async () => {
      const s = source({
        request: async () => {
          await takeOver(REQ, remoteTakeOverSource(s.call), target([]));
          throw new RpcError('timeout', 'synthetic');
        },
      });
      expect((await s.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(true);
      expect((await s.sender.outcome('ses_1')).state).toBe('moved');
    });

    await it('a release means the session stays', async () => {
      const s = source();
      await s.sender.offer('dev_phone', 'ses_1', null);
      const outcome = s.sender.outcome('ses_1');
      await takeOver(REQ, remoteTakeOverSource(s.call), target([], 'decline'));
      const ended = await outcome;
      expect(ended.state).toBe('kept');
      expect('message' in ended && ended.message.includes('Phone')).toBe(true);
    });

    await it('a take this device refused ends the offer with its own sentence', async () => {
      let busy: string | null = null;
      const s = source({ host: { blocker: () => busy } });
      await s.sender.offer('dev_phone', 'ses_1', null);
      busy = 'A turn is running.';
      await takeOver(REQ, remoteTakeOverSource(s.call), target([]));
      expect(await s.sender.outcome('ses_1')).toStrictEqual({ state: 'kept', message: 'A turn is running.' });
    });

    await it('a commit that failed means the session stays', async () => {
      const s = source({
        host: {
          finish: async () => {
            throw new Error('disk full');
          },
        },
      });
      await s.sender.offer('dev_phone', 'ses_1', null);
      await takeOver(REQ, remoteTakeOverSource(s.call), target([]));
      expect((await s.sender.outcome('ses_1')).state).toBe('kept');
    });

    await it('silence ends it: no take soon after the yes, or a reservation that lapsed', async () => {
      const silent = source();
      await silent.sender.offer('dev_phone', 'ses_1', null);
      silent.advance(3 * 60_000);
      expect((await silent.sender.outcome('ses_1')).state).toBe('kept');

      const lapsed = source();
      await lapsed.sender.offer('dev_phone', 'ses_1', null);
      await lapsed.call('s.take', { id: 'ses_1' });
      let over = false;
      const outcome = lapsed.sender.outcome('ses_1').then((ended) => {
        over = true;
        return ended;
      });
      // A person may take their time over the card: a running reservation is no silence.
      lapsed.advance(20 * 60_000);
      await Promise.resolve();
      expect(over).toBe(false);
      lapsed.advance(11 * 60_000);
      expect((await outcome).state).toBe('kept');
    });

    await it('a lost answer is no failure: the offer stays open until it is known what happened', async () => {
      for (const code of ['timeout', 'closed']) {
        const lose = async () => {
          throw new RpcError(code, 'synthetic');
        };
        const late = source({ request: lose });
        expect((await late.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(true);
        // Still open: a second offer of the same session is refused.
        expect((await late.sender.offer('dev_phone', 'ses_1', null)).accepted).toBe(false);
        late.advance(30_000);
        await takeOver(REQ, remoteTakeOverSource(late.call), target([]));
        expect(await late.sender.outcome('ses_1')).toStrictEqual({ state: 'moved' });

        const never = source({ request: lose });
        await never.sender.offer('dev_phone', 'ses_1', null);
        never.advance(61_000);
        const ended = await never.sender.outcome('ses_1');
        expect(ended.state).toBe('kept');
        // It never said yes, so the sentence must not claim it did.
        expect('message' in ended && ended.message.includes('accepted')).toBe(false);
      }
    });

    await it('closing the node ends every open offer, but not a commit that is running', async () => {
      const taken = source();
      await taken.sender.offer('dev_phone', 'ses_1', null);
      await taken.call('s.take', { id: 'ses_1' });
      taken.sender.close();
      expect((await taken.sender.outcome('ses_1')).state).toBe('kept');

      let done: () => void = () => undefined;
      const s = source({
        host: { finish: () => new Promise((resolve) => (done = () => resolve({}))) },
      });
      await s.sender.offer('dev_phone', 'ses_1', null);
      const { ticket } = (await s.call('s.take', { id: 'ses_1' })) as { ticket: string };
      await s.call('s.fetch', { ticket, offset: 0 });
      const confirm = s.call('s.confirm', { ticket });
      s.sender.close();
      done();
      await confirm;
      expect(await s.sender.outcome('ses_1')).toStrictEqual({ state: 'moved' });
    });

    await it("another device's take-over says nothing about this offer", async () => {
      const s = source();
      await s.sender.offer('dev_phone', 'ses_1', null);
      s.sender.note({ session: 'ses_1', device: 'dev_tablet', state: 'moved' });
      s.sender.note({ session: 'ses_2', device: 'dev_phone', state: 'moved' });
      s.advance(3 * 60_000);
      expect((await s.sender.outcome('ses_1')).state).toBe('kept');
      expect(await sentence(() => s.sender.outcome('ses_none'))).not.toBe('no error');
    });
  });

  await describe('offering a session: the target', async () => {
    const pc = (rights: string[] = ['start'], over: Partial<Device> = {}) =>
      device('dev_pc', 'PC', rights, over);
    const got: SessionOffer[] = [];
    const yes = async (offer: SessionOffer): Promise<OfferAnswer> => {
      got.push(offer);
      return { accepted: true, message: 'coming' };
    };

    await it('hands an offer on with the name from its own list, and answers at once', async () => {
      got.length = 0;
      expect(await serveOffer({ id: 'ses_1', report: 'r' }, pc(), 'Phone', yes)).toStrictEqual({
        message: 'coming',
      });
      expect(got).toStrictEqual([{ device: 'dev_pc', name: 'PC', id: 'ses_1', report: 'r' }]);
      await serveOffer({ id: 'ses_1' }, pc(), 'Phone', yes);
      expect(got[1]!.report).toBe(null);
    });

    await it('needs start from the sender, and names it', async () => {
      got.length = 0;
      const why = await sentence(() =>
        serveOffer({ id: 'ses_1' }, pc(['view', 'reply', 'grant', 'files', 'move']), 'Phone', yes),
      );
      expect(why.startsWith('forbidden')).toBe(true);
      expect(why).toContain('Start sessions');
      expect(why).toContain('Phone');
      for (const who of [undefined, pc(['start'], { revokedAt: 1 })])
        expect(await sentence(() => serveOffer({ id: 'ses_1' }, who, 'Phone', yes))).toContain('forbidden');
      expect(got).toStrictEqual([]);
    });

    await it('refuses what is no offer', async () => {
      got.length = 0;
      for (const params of [
        null,
        {},
        { id: '' },
        { id: 'x'.repeat(201) },
        { id: 'ses_1', report: 7 },
        { id: 'ses_1', report: 'x'.repeat(HANDOFF_REPORT_MAX + 2) },
      ])
        expect(await sentence(() => serveOffer(params, pc(), 'Phone', yes))).toContain('malformed');
      expect(got).toStrictEqual([]);
    });

    await it('answers a no with its sentence, and without a window says where to open one', async () => {
      expect(
        await sentence(() =>
          serveOffer({ id: 'ses_1' }, pc(), 'Phone', async () => ({ accepted: false, message: 'not now' })),
        ),
      ).toBe('refused: not now');
      const why = await sentence(() => serveOffer({ id: 'ses_1' }, pc(), 'Phone', undefined));
      expect(why.startsWith('refused')).toBe(true);
      expect(why).toContain('Phone');
    });
  });

  await describe('offering a session: listen hands it to its window', async () => {
    const offer: SessionOffer = { device: 'dev_pc', name: 'PC', id: 'ses_1', report: null };

    await it('without a window it refuses, and after one left too', async () => {
      const relay = new OfferRelay('Phone');
      expect((await relay.receive(offer)).accepted).toBe(false);
      const leave = relay.watch(() => undefined);
      leave();
      expect((await relay.receive(offer)).accepted).toBe(false);
    });

    await it("waits for the window's answer", async () => {
      const relay = new OfferRelay('Phone');
      const seen: SessionOffer[] = [];
      relay.watch((key, got) => {
        seen.push(got);
        relay.answer(key, { accepted: true, message: 'coming' });
      });
      expect(await relay.receive(offer)).toStrictEqual({ accepted: true, message: 'coming' });
      expect(seen).toStrictEqual([offer]);
      expect(relay.answer('no-such-key', { accepted: true, message: '' })).toBe(false);
    });

    await it('a window that closes with an offer open, or never answers, is a no', async () => {
      const relay = new OfferRelay('Phone', 40);
      const leave = relay.watch(() => undefined);
      const pending = relay.receive(offer);
      leave();
      expect((await pending).accepted).toBe(false);
      relay.watch(() => undefined);
      expect((await relay.receive(offer)).accepted).toBe(false);
    });
  });
};
