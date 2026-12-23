/** Global MCP servers: the parse refuses a credential in the file, the resolver takes it from the keyring. */

import { describe, expect, it } from '@gjsify/unit';

import {
  defaultMcpNames,
  mergeGlobalMcp,
  parseGlobalMcp,
  readSystemMcp,
  resolveGlobalMcp,
  systemConfigDirs,
  withMcpSwitch,
  withOnlyLotsman,
  type GlobalMcpEntry,
  type GlobalMcpServer,
} from '../../../src/core/global-mcp.ts';
import { parseSettings } from '../../../src/core/settings.ts';

const REMOTE = { name: 'voice', url: 'https://mcp.example.test/v1', secretHeaders: ['xi-api-key'] };

export default async () => {
  await describe('global MCP servers', async () => {
    await it('parses a remote server with a secret header named, not valued', async () => {
      expect(parseGlobalMcp([REMOTE])).toStrictEqual([REMOTE]);
    });

    await it('refuses a credential-looking plain header, field and env name', async () => {
      const header = parseGlobalMcp([
        { name: 'a', url: 'https://x.test', headers: [{ name: 'xi-api-key', value: 'v' }] },
      ]);
      expect(typeof header === 'string' && header.includes('secretHeaders')).toBe(true);
      expect(typeof parseGlobalMcp([{ ...REMOTE, apiKey: 'v' }])).toBe('string');
      expect(
        typeof parseGlobalMcp([{ name: 'a', command: 'x', env: [{ name: 'API_TOKEN', value: 'v' }] }]),
      ).toBe('string');
    });

    await it('needs exactly one of command and url, no URL credentials, no duplicate or reserved name', async () => {
      expect(typeof parseGlobalMcp([{ name: 'a' }])).toBe('string');
      expect(typeof parseGlobalMcp([{ name: 'a', command: 'x', url: 'https://x.test' }])).toBe('string');
      expect(typeof parseGlobalMcp([{ name: 'a', url: 'https://u:p@x.test' }])).toBe('string');
      expect(typeof parseGlobalMcp([{ name: 'lotsman', command: 'x' }])).toBe('string');
      expect(typeof parseGlobalMcp([REMOTE, REMOTE])).toBe('string');
    });

    await it('is read from settings.json', async () => {
      const parsed = parseSettings(JSON.stringify({ version: 1, agent: null, mcpServers: [REMOTE] }));
      expect('settings' in parsed && parsed.settings.mcpServers).toStrictEqual([REMOTE]);
    });

    await it('resolves the secret header from the lookup and skips a server without one', async () => {
      const servers: GlobalMcpServer[] = [
        REMOTE,
        { name: 'other', url: 'https://o.test', secretHeaders: ['xi-api-key'] },
        { name: 'off', command: 'x', args: [], enabled: false },
        { name: 'local', command: 'tool', args: ['--x'] },
      ];
      const { servers: out, skipped } = await resolveGlobalMcp(servers, async (server) =>
        server === 'voice' ? 'KEY' : null,
      );
      expect(out).toStrictEqual([
        {
          type: 'http',
          name: 'voice',
          url: 'https://mcp.example.test/v1',
          headers: [{ name: 'xi-api-key', value: 'KEY' }],
        },
        { name: 'local', command: 'tool', args: ['--x'], env: [] },
      ]);
      expect(skipped).toStrictEqual([{ name: 'other', reason: 'no value stored for header xi-api-key' }]);
    });

    await it('accepts an {name, enabled} override only in the user file', async () => {
      expect(parseGlobalMcp([{ name: 'device', enabled: false }], true)).toStrictEqual([
        { name: 'device', enabled: false },
      ]);
      expect(typeof parseGlobalMcp([{ name: 'device', enabled: false }])).toBe('string');
    });
  });

  await describe('which servers new sessions start with (ADR 0052)', async () => {
    const SYSTEM: GlobalMcpServer[] = [
      { name: 'device', command: '/usr/libexec/device-mcp', args: [] },
      { name: 'quiet', command: '/usr/libexec/quiet-mcp', args: [], defaultOn: false },
    ];
    const OWN: GlobalMcpServer[] = [
      { name: 'notes', command: 'notes-mcp', args: [] },
      { name: 'mail', command: 'mail-mcp', args: [], defaultOn: false },
      { name: 'gone', command: 'gone-mcp', args: [], enabled: false },
    ];
    const names = (user: readonly GlobalMcpEntry[]) =>
      defaultMcpNames(mergeGlobalMcp(SYSTEM, user), ['lotsman']);

    await it('an entry without the field stays on, as before; the field takes only true or false', async () => {
      expect(parseGlobalMcp(OWN)).toStrictEqual(OWN);
      expect(typeof parseGlobalMcp([{ ...OWN[0]!, defaultOn: 'no' }])).toBe('string');
      expect(names(OWN)).toStrictEqual(['device', 'notes', 'lotsman']);
    });

    await it('a short note says it for a system server, and says at least one thing', async () => {
      const note = [{ name: 'device', defaultOn: false }];
      expect(parseGlobalMcp(note, true)).toStrictEqual(note);
      expect(typeof parseGlobalMcp([{ name: 'device' }], true)).toBe('string');
      expect(names(note)).toStrictEqual(['lotsman']);
      expect(names([{ name: 'quiet', defaultOn: true }])).toStrictEqual(['device', 'quiet', 'lotsman']);
    });

    await it('a switch changes one entry in its place, and a note goes once it says what the system says', async () => {
      const on = withMcpSwitch(SYSTEM, OWN, 'mail', { defaultOn: true });
      expect(on.map((entry) => entry.name)).toStrictEqual(['notes', 'mail', 'gone']);
      expect(names(on)).toStrictEqual(['device', 'notes', 'mail', 'lotsman']);
      const off = withMcpSwitch(SYSTEM, [], 'device', { defaultOn: false });
      expect(off).toStrictEqual([{ name: 'device', defaultOn: false }]);
      const both = withMcpSwitch(SYSTEM, off, 'device', { enabled: false });
      expect(both).toStrictEqual([{ name: 'device', enabled: false, defaultOn: false }]);
      expect(withMcpSwitch(SYSTEM, both, 'device', { enabled: true })).toStrictEqual(off);
      expect(withMcpSwitch(SYSTEM, off, 'device', { defaultOn: true })).toStrictEqual([]);
      expect(withMcpSwitch(SYSTEM, OWN, 'nobody', { enabled: false })).toStrictEqual(OWN);
    });

    await it('one tap leaves only Lotsman on, and every server stays offered', async () => {
      const after = withOnlyLotsman(SYSTEM, OWN);
      expect(names(after)).toStrictEqual(['lotsman']);
      expect(typeof parseGlobalMcp(after, true)).toBe('object');
      const offered = (user: readonly GlobalMcpEntry[]) =>
        mergeGlobalMcp(SYSTEM, user)
          .filter(({ server }) => server.enabled !== false)
          .map(({ server }) => server.name);
      expect(offered(after)).toStrictEqual(offered(OWN));
      expect(withOnlyLotsman(SYSTEM, after)).toStrictEqual(after);
    });
  });

  await describe('system MCP servers (XDG_CONFIG_DIRS)', async () => {
    const SYSTEM: GlobalMcpServer[] = [
      { name: 'device', command: '/usr/libexec/device-mcp', args: [] },
      { name: 'sms', url: 'https://sms.example.test/mcp' },
    ];

    await it('the user wins: a whole entry replaces, an override only switches, a stray override is ignored', async () => {
      const merged = mergeGlobalMcp(SYSTEM, [
        { name: 'sms', url: 'https://mine.example.test/mcp' },
        { name: 'device', enabled: false },
        { name: 'nothing-there', enabled: false },
        { name: 'own', command: 'x', args: [] },
      ]);
      expect(merged.map((m) => [m.server.name, m.origin, m.shadowsSystem])).toStrictEqual([
        ['device', 'system', false],
        ['sms', 'user', true],
        ['own', 'user', false],
      ]);
      expect(merged[0]?.server.enabled).toBe(false);
      expect('url' in merged[1]!.server && merged[1]!.server.url).toBe('https://mine.example.test/mcp');
    });

    await it('reads dirs in XDG_CONFIG_DIRS order, the first dir winning a name; defaults to /etc/xdg', async () => {
      expect(systemConfigDirs({})).toStrictEqual(['/etc/xdg']);
      const files: Record<string, string> = {
        '/a/lotsman/mcp-servers.json': JSON.stringify({ version: 1, mcpServers: [SYSTEM[0]] }),
        '/b/lotsman/mcp-servers.json': JSON.stringify({
          version: 1,
          mcpServers: [{ name: 'device', command: 'other', args: [] }, SYSTEM[1]],
        }),
      };
      const { servers, problems } = readSystemMcp((path) => files[path] ?? null, {
        XDG_CONFIG_DIRS: '/a:/b:/missing',
      });
      expect(problems).toStrictEqual([]);
      expect(servers.map((s) => s.name)).toStrictEqual(['device', 'sms']);
      expect('command' in servers[0]! && servers[0]!.command).toBe('/usr/libexec/device-mcp');
    });

    await it('skips a bad file whole and names it; refuses an override or a credential in it', async () => {
      const files: Record<string, string> = {
        '/a/lotsman/mcp-servers.json': '{nope',
        '/b/lotsman/mcp-servers.json': JSON.stringify({
          version: 1,
          mcpServers: [{ name: 'x', enabled: false }],
        }),
        '/c/lotsman/mcp-servers.json': JSON.stringify({
          version: 1,
          mcpServers: [{ name: 'y', url: 'https://y.test', apiKey: 'SECRET-VALUE-123' }],
        }),
      };
      const { servers, problems } = readSystemMcp((path) => files[path] ?? null, {
        XDG_CONFIG_DIRS: '/a:/b:/c',
      });
      expect(servers).toStrictEqual([]);
      expect(problems.length).toBe(3);
      expect(problems.join(' ').includes('SECRET-VALUE-123')).toBe(false);
    });
  });
};
