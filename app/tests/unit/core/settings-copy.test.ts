/** Copying settings to another device (ADR 0070): what travels, what is believed, both ends, and the undo. No network. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';
import { RpcError, type Device } from '@gjsify/peer';
import {
  COPY_MAX,
  parseCopyReply,
  serveCopy,
  type CopyCall,
  type CopyMethod,
  type CopyReply,
} from '@lotsman/core';

import type { CopyCard, CopyYes } from '../../../src/core/settings-copy-desk.ts';
import { changesOf, readOffer, travels, withCopied } from '../../../src/core/settings-copy.ts';
import { saveSettings, type Settings } from '../../../src/core/settings.ts';
import { copyDevice, key } from '../../support/copy-device.ts';
import { until } from '../../support/two-devices.ts';

const TICKET = 'a'.repeat(32);
const BASE: Settings = { version: 1, agent: null };
const ANNA = { provider: 'elevenlabs', voice: 'voice-1', voiceName: 'Anna' } as const;
const SPOKEN: Partial<Settings> = {
  hearing: { provider: 'elbic', dictation: true },
  speech: ANNA,
  conversationPatience: 'short',
  lastCwd: '/synthetic/project',
  permissionMode: 'auto',
};

type Setup = Partial<Omit<Parameters<typeof copyDevice>[2], 'call'>>;

/** Two devices on one wire: every request goes through `serveCopy`, as the node has it. `wire` is all that crossed. */
async function withPair(
  setup: { pc?: Setup; phone?: Setup; rights?: string[] },
  body: (pair: {
    pc: ReturnType<typeof copyDevice>;
    phone: ReturnType<typeof copyDevice>;
    wire: { method: CopyMethod; text: string }[];
    dir: string;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-copy-'));
  const wire: { method: CopyMethod; text: string }[] = [];
  const to =
    (from: string, name: string, here: string, receiver: () => ReturnType<typeof copyDevice>): CopyCall =>
    async (_device, method, params) => {
      wire.push({ method, text: JSON.stringify(params) });
      const device = { id: from, name, rights: setup.rights ?? ['start'] } as unknown as Device;
      const value = await serveCopy(method, params, device, here, (request) =>
        receiver().host.receive(request),
      );
      wire.push({ method, text: JSON.stringify(value) });
      return value;
    };
  const folder = (name: string): string => {
    mkdirSync(join(dir, name));
    return join(dir, name);
  };
  const pc: ReturnType<typeof copyDevice> = copyDevice(folder('pc'), 'Test PC', {
    settings: SPOKEN,
    keys: { elbic: key('elbic'), elevenlabs: key('eleven') },
    ...setup.pc,
    call: to('dev_pc', 'Test PC', 'Test Phone', () => phone),
  });
  const phone: ReturnType<typeof copyDevice> = copyDevice(folder('phone'), 'Test Phone', {
    ...setup.phone,
    call: to('dev_phone', 'Test Phone', 'Test PC', () => pc),
  });
  try {
    await body({ pc, phone, wire, dir });
  } finally {
    pc.host.close();
    phone.host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const copyAll = async (pc: ReturnType<typeof copyDevice>) =>
  pc.host.page.send('dev_phone', 'Test Phone', await pc.host.page.stock());

const outcomeOf = async (pc: ReturnType<typeof copyDevice>) => {
  const sent = await copyAll(pc);
  return sent.sent ? sent.outcome : sent;
};

/** Every file below `dir`, as one text. */
const filesIn = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
    .join('\n');

const sentence = async (reply: Promise<unknown>): Promise<string> =>
  reply.then(
    (value) => `no error: ${JSON.stringify(value)}`,
    (error: unknown) => (error instanceof RpcError ? `${error.code}: ${error.message}` : String(error)),
  );

export default async () => {
  await describe('settings copy: what travels', async () => {
    await it('only what was set about speaking and listening, without the yes to dictating', async () => {
      expect(travels({ ...BASE, ...SPOKEN })).toStrictEqual({
        hearing: { provider: 'elbic' },
        speech: ANNA,
        conversationPatience: 'short',
      });
      expect(travels(BASE)).toStrictEqual({});
    });

    await it('no voice that is on that computer only', async () => {
      expect(travels({ speech: { provider: 'local', voice: 'some' } })).toStrictEqual({});
      expect(travels({ speech: { provider: 'pocket', url: 'http://localhost:8020' } })).toStrictEqual({});
      const pocket = { provider: 'pocket', url: 'http://192.0.2.7:8020' } as const;
      expect(travels({ speech: pocket })).toStrictEqual({ speech: pocket });
      // The address is left over from another choice.
      expect(travels({ speech: { ...ANNA, url: 'http://192.0.2.7:8020' } })).toStrictEqual({ speech: ANNA });
    });
  });

  await describe('settings copy: what is believed', async () => {
    await it('known fields with valid values; the rest is named', async () => {
      const offer = readOffer({
        ticket: TICKET,
        settings: {
          hearing: { provider: 'elbic', dictation: true },
          conversationPatience: 'eternal',
          readAloud: 'yes',
          permissionMode: 'auto',
          mcpServers: [{ name: 'x', command: 'sh' }],
          folderSetup: { '/synthetic': 'true' },
          somethingNew: 1,
          '<b>bad</b>': 1,
        },
        keys: ['elevenlabs', 'newvendor', 7],
      });
      expect(offer?.settings).toStrictEqual({ hearing: { provider: 'elbic' } });
      expect(offer?.keys).toStrictEqual(['elevenlabs']);
      expect(offer?.leftOut).toStrictEqual([
        'conversationPatience',
        'readAloud',
        'permissionMode',
        'mcpServers',
        'folderSetup',
        'somethingNew',
        '…',
        'newvendor',
      ]);
    });

    await it('no long or broken text, no server without a web address', async () => {
      const voice = (speech: unknown) => readOffer({ ticket: TICKET, settings: { speech } })?.leftOut;
      expect(voice({ ...ANNA, voiceName: 'x'.repeat(501) })).toStrictEqual(['speech']);
      expect(voice({ ...ANNA, voiceName: 'two\nlines' })).toStrictEqual(['speech']);
      expect(voice({ ...ANNA, voiceName: 'turned \u202e around' })).toStrictEqual(['speech']);
      expect(voice({ provider: 'pocket', url: 'file:///synthetic' })).toStrictEqual(['speech']);
      expect(voice({ ...ANNA, apiKey: 'x' })).toStrictEqual(['speech']);
      expect(voice(ANNA)).toStrictEqual([]);
    });

    await it('nothing without a ticket, and no endless lists', async () => {
      for (const bad of [null, 'x', [], {}, { ticket: 'short' }, { ticket: TICKET, settings: [] }])
        expect(readOffer(bad)).toBeNull();
      expect(readOffer({ ticket: TICKET, keys: Array.from({ length: 61 }, () => 'elbic') })).toBeNull();
    });

    await it('needs the right to start sessions, a paired device and a size that is sane', async () => {
      const ok = (): Promise<CopyReply> => Promise.resolve({ value: {} });
      const phone = (over: object) =>
        ({ id: 'd', name: 'D', rights: ['start'], ...over }) as unknown as Device;
      const serve = (method: CopyMethod, device: Device | undefined, params: unknown = {}) =>
        sentence(serveCopy(method, params, device, 'Test Phone', ok));
      expect(await serve('copy.offer', phone({}))).toBe('no error: {}');
      expect(await serve('copy.offer', phone({ rights: ['view', 'grant'] }))).toMatch(
        /^forbidden: .*Test Phone/,
      );
      expect(await serve('copy.take', phone({ rights: [] }))).toBe('no error: {}');
      expect(await serve('copy.take', phone({ revokedAt: 1 }))).toBe('forbidden: device is revoked');
      expect(await serve('copy.done', undefined)).toBe('forbidden: device is revoked');
      expect(await serve('copy.offer', phone({}), 'x'.repeat(COPY_MAX))).toMatch(/^malformed/);
      // What went wrong inside may quote a key: it is not passed on.
      const broken = serveCopy('copy.take', {}, phone({}), 'Test PC', () =>
        Promise.reject(new Error(key('x'))),
      );
      expect(await sentence(broken)).toBe('failed: Lotsman on Test PC could not do that.');
      expect(await sentence(serveCopy('copy.offer', {}, phone({}), 'Test PC', undefined))).toMatch(
        /^refused: No Lotsman/,
      );
    });
  });

  await describe('settings copy: what would change', async () => {
    await it('names from and to, and leaves out what is the same', async () => {
      const here: Settings = { ...BASE, conversationPatience: 'short', hearing: { provider: 'mistral' } };
      const incoming = travels({ ...BASE, ...SPOKEN, offerFastModel: true });
      const changes = changesOf(here, incoming);
      expect(changes.map(({ title, from, to }) => `${title}: ${from} > ${to}`)).toStrictEqual([
        'Listening: Mistral > elbic',
        'Voice: Local voice > ElevenLabs, Anna',
      ]);
      const two = { speech: { ...ANNA, voice: 'voice-2' } };
      expect(changesOf({ ...BASE, speech: ANNA }, two).length).toBe(1);
    });

    await it('keeps what belongs to this device', async () => {
      const here: Settings = {
        ...BASE,
        lastCwd: '/synthetic/phone',
        hearing: { provider: 'elbic', dictation: true },
        speech: { provider: 'pocket', url: 'http://192.0.2.9:8020' },
      };
      const next = withCopied(here, travels({ ...BASE, ...SPOKEN }), ['hearing', 'speech']);
      expect(next).toStrictEqual({ ...here, speech: { url: 'http://192.0.2.9:8020', ...ANNA } });
    });
  });

  await describe('settings copy: between two devices', async () => {
    await it('copies settings and keys after the yes, and no key before it', async () => {
      let atCard = '';
      let crossed: unknown;
      await withPair(
        {
          phone: {
            answer: () => {
              atCard = JSON.stringify(crossed);
              return { replaceKeys: [] };
            },
          },
        },
        async ({ pc, phone, wire, dir }) => {
          crossed = wire;
          expect(await outcomeOf(pc)).toStrictEqual({ state: 'copied', missing: [] });
          expect(atCard).not.toContain('synthetic-key');
          expect(phone.cards[0]?.newKeys).toStrictEqual(['elbic', 'elevenlabs']);
          expect(phone.settings()).toStrictEqual({ ...BASE, ...travels({ ...BASE, ...SPOKEN }) });
          expect(phone.ring.get('elbic')).toBe(key('elbic'));
          expect(phone.ring.get('elevenlabs')).toBe(key('eleven'));
          // Only the answer to `copy.take` held them.
          const held = wire.filter(({ text }) => text.includes('synthetic-key'));
          expect(held.map(({ method }) => method)).toStrictEqual(['copy.take']);
          const told = JSON.stringify([filesIn(dir), pc.said, phone.said, pc.log, phone.log, phone.cards]);
          expect(told).not.toContain('synthetic-key');
          expect(phone.host.page.last()?.from).toBe('Test PC');
        },
      );
    });
    await it('sends no key and changes nothing after a no, and waits before the next card', async () => {
      await withPair({ phone: { answer: () => null } }, async ({ pc, phone, wire }) => {
        const outcome = await outcomeOf(pc);
        expect(outcome).toStrictEqual({
          state: 'not-copied',
          message: 'Test Phone said no. Nothing changed there.',
        });
        expect(JSON.stringify(wire)).not.toContain('synthetic-key');
        expect(phone.settings()).toStrictEqual(BASE);
        expect(phone.ring.size).toBe(0);
        const again = await copyAll(pc);
        expect(again.sent).toBe(false);
        expect(phone.cards.length).toBe(1);
      });
    });

    await it('replaces a key that is there only with a yes of its own', async () => {
      const mine = { elbic: key('mine') };
      await withPair({ phone: { keys: mine } }, async ({ pc, phone, wire }) => {
        await outcomeOf(pc);
        expect(phone.cards[0]?.storedKeys).toStrictEqual(['elbic']);
        expect(phone.ring.get('elbic')).toBe(key('mine'));
        expect(phone.ring.get('elevenlabs')).toBe(key('eleven'));
        // It was not even asked for.
        expect(JSON.stringify(wire)).not.toContain(key('elbic'));
      });
      const answer = (): CopyYes => ({ replaceKeys: ['elbic'] });
      await withPair({ phone: { keys: mine, answer } }, async ({ pc, phone }) => {
        await outcomeOf(pc);
        expect(phone.ring.get('elbic')).toBe(key('elbic'));
      });
    });

    await it('applies the rest without a keyring, fetches no key and names them on both sides', async () => {
      await withPair({ phone: { hasKeyring: false } }, async ({ pc, phone, wire }) => {
        expect(await outcomeOf(pc)).toStrictEqual({ state: 'copied', missing: ['elbic', 'elevenlabs'] });
        expect(JSON.stringify(wire)).not.toContain('synthetic-key');
        expect(phone.settings().hearing?.provider).toBe('elbic');
        await until(() => phone.said.length > 0, 'the sentence on the phone');
        expect(phone.said[0]).toContain('elbic, ElevenLabs');
      });
    });

    await it('a copy that was withdrawn applies nothing', async () => {
      const { promise, resolve } = deferred<CopyYes | null>();
      await withPair({ phone: { answer: () => promise } }, async ({ pc, phone, wire }) => {
        const sent = await copyAll(pc);
        if (!sent.sent) throw new Error(sent.message);
        sent.withdraw();
        expect((await sent.outcome).state).toBe('not-copied');
        resolve({ replaceKeys: [] });
        await until(() => phone.said.length > 0, 'the sentence on the phone');
        expect(phone.said[0]).toMatch(/^Nothing Was Copied: This copy was withdrawn/);
        expect(phone.settings()).toStrictEqual(BASE);
        expect(JSON.stringify(wire)).not.toContain('synthetic-key');
      });
    });

    await it('a ticket is for one device, once', async () => {
      const { promise, resolve } = deferred<CopyYes | null>();
      await withPair({ phone: { answer: () => promise } }, async ({ pc, wire }) => {
        const sent = await copyAll(pc);
        if (!sent.sent) throw new Error(sent.message);
        const { ticket } = JSON.parse(wire[0]!.text) as { ticket: string };
        const take = (device: string) =>
          pc.host.receive({
            device,
            name: 'D',
            method: 'copy.take',
            params: { ticket, keys: ['elbic', 'mistral'] },
          });
        expect('refused' in (await take('dev_other'))).toBe(true);
        expect(await take('dev_phone')).toStrictEqual({ value: { keys: { elbic: key('elbic') } } });
        expect('refused' in (await take('dev_phone'))).toBe(true);
        resolve(null);
        expect((await sent.outcome).state).toBe('not-copied');
      });
    });

    await it('hears how it went after the ten minutes, when it was fetched in time', async () => {
      let now = 0;
      await withPair(
        { pc: { now: () => now }, phone: { answer: () => deferred<CopyYes | null>().promise } },
        async ({ pc, wire }) => {
          const sent = await copyAll(pc);
          if (!sent.sent) throw new Error(sent.message);
          const { ticket } = JSON.parse(wire[0]!.text) as { ticket: string };
          const say = (method: CopyMethod, params: object) =>
            pc.host.receive({ device: 'dev_phone', name: 'D', method, params: { ticket, ...params } });
          now = 599_000;
          await say('copy.take', { keys: [] });
          now = 630_000;
          await say('copy.done', { result: 'copied', missing: ['elbic'] });
          expect(await sent.outcome).toStrictEqual({ state: 'copied', missing: ['elbic'] });
        },
      );
    });

    await it('an answer of the window that is none is a no with the name of the device', async () => {
      const device = { id: 'd', name: 'Test PC', rights: ['start'] } as unknown as Device;
      for (const nothing of [{}, null, 'yes'])
        expect(
          await sentence(
            serveCopy('copy.offer', {}, device, 'Test Phone', async () => parseCopyReply(nothing)),
          ),
        ).toBe('failed: Lotsman on Test Phone could not do that.');
    });

    await it('says so when nothing would change, when the right is missing and when the other one is old', async () => {
      await withPair({ pc: { keys: {} }, phone: { settings: SPOKEN } }, async ({ pc, phone }) => {
        const sent = await copyAll(pc);
        expect(sent).toStrictEqual({
          sent: false,
          message: 'There is nothing in it that would change Test Phone.',
        });
        expect(phone.cards.length).toBe(0);
      });
      await withPair({ rights: ['view'] }, async ({ pc }) => {
        const sent = await copyAll(pc);
        expect(!sent.sent && sent.message).toContain('may not start sessions on Test Phone');
      });
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-copy-'));
      const call = (): Promise<never> =>
        Promise.reject(new RpcError('unknown-method', 'no method copy.offer'));
      const sent = await copyAll(copyDevice(dir, 'Test PC', { settings: SPOKEN, call }));
      rmSync(dir, { recursive: true, force: true });
      expect(!sent.sent && sent.message).toBe(
        'Lotsman on Test Phone is too old to take settings. Update it there.',
      );
    });
  });

  await describe('settings copy: undo', async () => {
    const answer = (card: CopyCard): CopyYes => ({ replaceKeys: card.storedKeys });
    const before: Partial<Settings> = { hearing: { provider: 'mistral', dictation: true } };
    const phone: Setup = { settings: before, keys: { elbic: key('mine') }, answer };

    await it('brings back the settings and the replaced key, and removes the new one', async () => {
      await withPair({ phone }, async ({ pc, phone: there, dir }) => {
        await outcomeOf(pc);
        expect(there.settings().hearing).toStrictEqual({ provider: 'elbic' });
        expect(filesIn(dir)).not.toContain('synthetic-key');
        expect(await there.host.page.undo()).toStrictEqual({ keptFields: [], keptKeys: [] });
        expect(there.settings()).toStrictEqual({ ...BASE, ...before });
        expect([...there.ring]).toStrictEqual([['elbic', key('mine')]]);
        expect(there.host.page.last()).toBeNull();
        expect(await there.host.page.undo()).toBeNull();
      });
    });

    await it('leaves alone what the person changed since', async () => {
      await withPair({ phone }, async ({ pc, phone: there }) => {
        await outcomeOf(pc);
        there.ring.set('elbic', key('newer'));
        saveSettings(there.file, { ...there.settings(), conversationPatience: 'long', readAloud: true });
        expect(await there.host.page.undo()).toStrictEqual({
          keptFields: ['conversationPatience'],
          keptKeys: ['elbic'],
        });
        expect(there.ring.get('elbic')).toBe(key('newer'));
        expect(there.settings()).toStrictEqual({
          ...BASE,
          ...before,
          conversationPatience: 'long',
          readAloud: true,
        });
      });
    });

    await it('a copy that cannot start leaves the one before it alone', async () => {
      await withPair({ phone }, async ({ pc, phone: there }) => {
        await outcomeOf(pc);
        const after = there.settings();
        saveSettings(pc.file, { ...pc.settings(), readAloud: true });
        there.refuses.add('undo:elbic');
        expect(await outcomeOf(pc)).toStrictEqual({
          state: 'not-copied',
          message: 'Test Phone could not apply the settings.',
        });
        expect(there.settings()).toStrictEqual(after);
        expect(there.ring.get('elbic')).toBe(key('elbic'));
      });
    });

    await it('a keyring that refuses half way leaves everything as it was', async () => {
      await withPair({ phone }, async ({ pc, phone: there }) => {
        there.refuses.add('elevenlabs');
        const outcome = await outcomeOf(pc);
        expect(outcome).toStrictEqual({
          state: 'not-copied',
          message: 'Test Phone could not apply the settings.',
        });
        expect(there.settings()).toStrictEqual({ ...BASE, ...before });
        expect([...there.ring]).toStrictEqual([['elbic', key('mine')]]);
        expect(there.host.page.last()).toBeNull();
        expect(there.said.join()).not.toContain('synthetic-key');
      });
    });
  });
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
