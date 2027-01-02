/** MCP servers that go to another device (ADR 0070): what is believed, and whose key stands beside which address. */
import { describe, expect, it } from '@gjsify/unit';

import { isSameServer, offReason, readServers, serverWords } from '../../../src/core/copied-servers.ts';
import type { GlobalMcpEntry, GlobalMcpServer } from '../../../src/core/global-mcp.ts';
import type { CopyCard, CopyYes } from '../../../src/core/settings-copy-desk.ts';
import { copyAll, key, outcomeOf, withPair, type Setup } from '../../support/copy-device.ts';
import { until } from '../../support/two-devices.ts';

const TOOL = { name: 'tool', command: 'tool-mcp', args: ['--all'] };
const REMOTE = { name: 'remote', url: 'https://mcp.example.org/a', secretHeaders: ['Authorization'] };
const ELSEWHERE = { ...REMOTE, url: 'https://mcp.example.net/b' };
const SIGNED = { name: 'signed', url: 'https://mcp.example.com/', auth: 'oauth' } as const;
const SLOT = 'mcp/remote/Authorization';

const all = (card: CopyCard): CopyYes => ({
  servers: card.servers.map(({ name }) => name),
  raises: [],
  replaceKeys: card.storedKeys,
});
const pcWith = (servers: readonly GlobalMcpEntry[], keys: Setup['keys'] = {}): Setup => ({
  settings: { mcpServers: servers },
  keys,
});
const copied = { state: 'copied', missing: [] };

export default async () => {
  await describe('copied servers: what is believed', async () => {
    await it('servers by the rules of the settings file; the rest is named', async () => {
      const { servers, leftOut } = readServers([
        TOOL,
        REMOTE,
        { ...TOOL, command: 'second' },
        { name: 'lotsman', command: 'x' },
        { name: 'both', command: 'x', url: 'https://mcp.example.org/' },
        { name: 'env', command: 'x', env: [{ name: 'API_TOKEN', value: 'x' }] },
        { name: 'unseen', command: 'x', args: ['a\u202eb'] },
        { name: 'slot', url: 'https://mcp.example.org/', secretHeaders: ['oauth'] },
        { name: 'note', enabled: false },
        7,
      ]);
      expect(servers.map(({ name }) => name)).toStrictEqual(['tool', 'remote']);
      expect(leftOut).toStrictEqual(['tool', 'lotsman', 'both', 'env', 'unseen', 'slot', 'note', undefined]);
      expect(readServers('x').leftOut).toStrictEqual(['mcpServers']);
    });

    await it('says all that decides what runs, and tells two servers apart but for their switches', async () => {
      const server: GlobalMcpServer = {
        ...TOOL,
        args: ['two words'],
        env: [{ name: 'NODE_OPTIONS', value: '--import x' }],
      };
      expect(serverWords(server)).toBe('NODE_OPTIONS="--import x" tool-mcp "two words"');
      expect(serverWords(REMOTE)).toContain('Authorization');
      expect(isSameServer(TOOL, { ...TOOL, enabled: false, defaultOn: false })).toBe(true);
      expect(isSameServer(TOOL, { ...TOOL, args: [] })).toBe(false);
    });

    await it('a command that is not here, and an address on the other computer, arrive switched off', async () => {
      const finds = async (command: string) => command === 'tool-mcp';
      expect(await offReason(TOOL, finds)).toBeNull();
      expect(await offReason({ ...TOOL, command: 'other' }, finds)).toContain('other was not found here');
      expect(await offReason(REMOTE, finds)).toBeNull();
      const local = [
        'localhost:3000',
        'localhost.',
        'a.localhost',
        '127.0.0.2',
        '127.1',
        '0.0.0.0:80',
        '[::1]:3000',
      ];
      for (const url of [...local, '[::]', '[::ffff:127.0.0.1]', '[::ffff:0.0.0.0]'].map(
        (host) => `http://${host}/`,
      ))
        expect(await offReason({ name: 'x', url }, finds)).toContain('other computer');
    });
  });

  await describe('copied servers: between two devices', async () => {
    await it('servers with their keys; no browser sign-in and nothing a package brought', async () => {
      const pc = pcWith(
        [TOOL, { ...TOOL, name: 'lost', command: 'gone' }, REMOTE, SIGNED, { name: 'pkg', enabled: false }],
        {
          [SLOT]: `Bearer ${key('remote')}`,
          'mcp/signed/oauth': key('tokens'),
        },
      );
      await withPair({ pc, phone: { answer: all, commands: ['tool-mcp'] } }, async ({ pc, phone, wire }) => {
        expect(await outcomeOf(pc)).toStrictEqual(copied);
        expect(phone.settings().mcpServers).toStrictEqual([
          TOOL,
          { ...TOOL, name: 'lost', command: 'gone', enabled: false },
          REMOTE,
          SIGNED,
        ]);
        const slots = (held: Iterable<string>) => [...held].filter((slot) => !slot.includes('undo:'));
        expect(slots(phone.ring.keys())).toStrictEqual([SLOT]);
        expect(phone.ring.get(SLOT)).toBe(`Bearer ${key('remote')}`);
        // The next session's servers are put together when the key is there.
        expect(phone.applied.map(slots)).toStrictEqual([[SLOT]]);
        expect(wire[0]!.text).not.toContain('synthetic-key');
        expect(JSON.stringify(wire)).not.toContain(key('tokens'));
      });
    });

    await it('one that is there already is not asked about, its switches stay', async () => {
      const here = [{ ...TOOL, enabled: false }];
      await withPair({ pc: pcWith([TOOL]), phone: { settings: { mcpServers: here } } }, async ({ pc }) => {
        expect(await copyAll(pc)).toStrictEqual({
          sent: false,
          message: 'There is nothing in it that would change Test Phone.',
        });
      });
    });

    await it('another one of that name stays without a yes of its own, and its key is not fetched', async () => {
      const phone: Setup = {
        settings: { mcpServers: [ELSEWHERE] },
        keys: { [SLOT]: key('mine') },
        commands: ['tool-mcp'],
        answer: () => ({ servers: ['tool'], raises: [], replaceKeys: [] }),
      };
      await withPair(
        { pc: pcWith([TOOL, REMOTE], { [SLOT]: key('pc') }), phone },
        async ({ pc, phone, wire }) => {
          expect(await outcomeOf(pc)).toStrictEqual(copied);
          expect(phone.cards[0]!.servers.map(({ name, was }) => [name, was !== null])).toStrictEqual([
            ['tool', false],
            ['remote', true],
          ]);
          expect(phone.settings().mcpServers).toStrictEqual([ELSEWHERE, TOOL]);
          expect(phone.ring.get(SLOT)).toBe(key('mine'));
          expect(JSON.stringify(wire)).not.toContain('synthetic-key');
        },
      );
    });

    await it('no address ever stands beside the key of another one', async () => {
      const phone: Setup = {
        settings: { mcpServers: [ELSEWHERE, { ...SIGNED, url: 'https://mcp.example.net/' }] },
        keys: { [SLOT]: key('mine'), 'mcp/signed/oauth': key('tokens') },
        answer: all,
      };
      // The PC has no key for it: what is stored here must not go to the new address.
      await withPair({ pc: pcWith([REMOTE, SIGNED]), phone }, async ({ pc, phone }) => {
        expect(await outcomeOf(pc)).toStrictEqual(copied);
        expect(phone.settings().mcpServers).toStrictEqual([REMOTE, SIGNED]);
        expect(phone.ring.has(SLOT) || phone.ring.has('mcp/signed/oauth')).toBe(false);
        expect(phone.saved[0]!.filter((slot) => !slot.includes('undo:'))).toStrictEqual([]);

        expect(await phone.host.page.undo()).toStrictEqual({ keptFields: [], keptServers: [], keptKeys: [] });
        expect(phone.settings().mcpServers?.[0]).toStrictEqual(ELSEWHERE);
        expect([...phone.ring]).toStrictEqual([
          [SLOT, key('mine')],
          ['mcp/signed/oauth', key('tokens')],
        ]);
      });
    });

    await it('a server of a package counts as one that is there', async () => {
      const phone: Setup = { systemServers: [ELSEWHERE], answer: all };
      await withPair({ pc: pcWith([REMOTE]), phone }, async ({ pc, phone }) => {
        await outcomeOf(pc);
        expect(phone.cards[0]!.servers[0]!.was).toContain('mcp.example.net');
        await phone.host.page.undo();
        expect(phone.settings().mcpServers).toBe(undefined);
      });
    });

    await it('the undo leaves a server alone that was changed since, with its key', async () => {
      const pc = pcWith([REMOTE, TOOL], { [SLOT]: key('pc') });
      await withPair({ pc, phone: { answer: all, commands: ['tool-mcp'] } }, async ({ pc, phone }) => {
        await outcomeOf(pc);
        phone.change({ mcpServers: [{ ...REMOTE, defaultOn: false }, TOOL] });
        expect(await phone.host.page.undo()).toStrictEqual({
          keptFields: [],
          keptServers: ['remote'],
          keptKeys: [],
        });
        expect(phone.settings().mcpServers).toStrictEqual([{ ...REMOTE, defaultOn: false }]);
        expect([...phone.ring]).toStrictEqual([[SLOT, key('pc')]]);
      });
    });

    await it('a server somebody signed in to since, or gave another key, stays with it', async () => {
      const here = { ...SIGNED, url: 'https://mcp.example.net/' };
      const phone: Setup = {
        settings: { mcpServers: [ELSEWHERE, here] },
        keys: { [SLOT]: key('mine') },
        answer: all,
      };
      await withPair({ pc: pcWith([REMOTE, SIGNED]), phone }, async ({ pc, phone }) => {
        await outcomeOf(pc);
        phone.ring.set('mcp/signed/oauth', key('new tokens'));
        phone.ring.set(SLOT, key('new'));
        expect((await phone.host.page.undo())?.keptServers).toStrictEqual(['remote', 'signed']);
        expect(phone.settings().mcpServers).toStrictEqual([REMOTE, SIGNED]);
        expect(phone.ring.get(SLOT)).toBe(key('new'));
        expect(phone.ring.get('mcp/signed/oauth')).toBe(key('new tokens'));
      });
    });

    await it('a yes is for the servers the card showed, not for what is there by then', async () => {
      let change = (): void => {};
      const setup = (here: readonly GlobalMcpEntry[], keys: Setup['keys'] = {}): Setup => ({
        settings: { mcpServers: here },
        keys,
        answer: (card) => (change(), all(card)),
      });
      const cases: [Setup, GlobalMcpEntry][] = [
        [setup([]), ELSEWHERE],
        [setup([ELSEWHERE]), { ...ELSEWHERE, url: 'https://mcp.example.net/c' }],
        // Only its key comes, and it is not the same server any more.
        [setup([REMOTE]), ELSEWHERE],
      ];
      for (const [phone, later] of cases)
        await withPair({ pc: pcWith([REMOTE], { [SLOT]: key('pc') }), phone }, async ({ pc, phone }) => {
          change = () => phone.change({ mcpServers: [later] });
          expect(await outcomeOf(pc)).toStrictEqual({
            state: 'not-copied',
            message: 'Test Phone could not apply the settings.',
          });
          await until(() => phone.said.length > 0, 'the sentence on the phone');
          expect(phone.said[0]).toContain('Start the copy again');
          expect(phone.settings().mcpServers).toStrictEqual([later]);
          expect(phone.ring.size).toBe(0);
        });
    });

    await it('a keyring that refuses half way, and an undo that breaks off, lose nothing', async () => {
      const phone: Setup = {
        settings: { mcpServers: [ELSEWHERE] },
        keys: { [SLOT]: key('mine') },
        answer: all,
      };
      const other = { ...REMOTE, name: 'other' };
      const pc = pcWith([REMOTE, other], { [SLOT]: key('pc'), 'mcp/other/Authorization': key('pc2') });
      await withPair({ pc, phone }, async ({ pc, phone }) => {
        phone.refuses.add('mcp/other/Authorization');
        expect(await outcomeOf(pc)).toStrictEqual({
          state: 'not-copied',
          message: 'Test Phone could not apply the settings.',
        });
        expect(phone.settings().mcpServers).toStrictEqual([ELSEWHERE]);
        expect([...phone.ring]).toStrictEqual([[SLOT, key('mine')]]);

        phone.refuses.clear();
        await outcomeOf(pc);
        phone.refuses.add(SLOT);
        phone.ring.delete(SLOT);
        await phone.host.page.undo().catch(() => null);
        phone.refuses.clear();
        await phone.host.page.undo();
        expect(phone.ring.get(SLOT)).toBe(key('mine'));
        expect(phone.settings().mcpServers).toStrictEqual([ELSEWHERE]);
      });
    });

    await it('without a keyring the servers come, and the missing key is named on both sides', async () => {
      const pc = pcWith([REMOTE], { [SLOT]: key('pc') });
      await withPair({ pc, phone: { answer: all, hasKeyring: false } }, async ({ pc, phone, wire }) => {
        expect(await outcomeOf(pc)).toStrictEqual({ state: 'copied', missing: [SLOT] });
        expect(phone.settings().mcpServers).toStrictEqual([REMOTE]);
        await until(() => phone.said.length > 0, 'the sentence on the phone');
        expect(phone.said.join()).toContain('did not come along: remote');
        expect(JSON.stringify(wire)).not.toContain('synthetic-key');
      });
    });
  });
};
