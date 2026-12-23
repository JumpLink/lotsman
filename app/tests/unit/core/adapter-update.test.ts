/**
 * Versions: comparing them, reading a package's own, asking for the latest at most once a day, and which
 * registry (issue #433). What is offered and run is in program-updates.test.ts. Everything is synthetic.
 */
import { describe, expect, it } from '@gjsify/unit';

import { installedPackageVersion, isNewerVersion, latestAdapterVersions, registryOf } from '@lotsman/core';

const CLAUDE_PKG = '@agentclientprotocol/claude-agent-acp';

export default async () => {
  await describe('adapter update — versions', async () => {
    await it('compares numerically, not as text', async () => {
      expect(isNewerVersion('0.119.2', '0.118.1')).toBe(true);
      expect(isNewerVersion('0.120.0', '0.99.9')).toBe(true);
      expect(isNewerVersion('0.118.1', '0.118.1')).toBe(false);
      expect(isNewerVersion('0.118.0', '0.118.1')).toBe(false);
      expect(isNewerVersion('1.0.0', '0.200.0')).toBe(true);
    });

    await it('an unreadable version is never "newer"', async () => {
      expect(isNewerVersion('latest', '0.1.0')).toBe(false);
      expect(isNewerVersion('0.2.0', 'garbage')).toBe(false);
    });

    await it('a prerelease of the same version is older than the release', async () => {
      expect(isNewerVersion('0.119.0', '0.119.0-beta.1')).toBe(true);
      expect(isNewerVersion('0.119.0-beta.1', '0.119.0')).toBe(false);
    });
  });

  await describe('adapter update — the installed version', async () => {
    const files: Record<string, string> = {
      '/prefix/lib/node_modules/@agentclientprotocol/claude-agent-acp/package.json': JSON.stringify({
        name: CLAUDE_PKG,
        version: '0.118.1',
      }),
      '/prefix/lib/package.json': JSON.stringify({ name: 'something-else', version: '9.9.9' }),
    };
    const read = (path: string): string | null => files[path] ?? null;

    await it('walks up from the resolved bin to the package.json with the adapter name', async () => {
      const bin = '/prefix/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js';
      expect(installedPackageVersion(bin, CLAUDE_PKG, read)).toBe('0.118.1');
    });

    await it('a package.json of another name on the way up is not the adapter', async () => {
      expect(installedPackageVersion('/prefix/lib/bin/x.js', CLAUDE_PKG, read)).toBe(null);
    });

    await it('a corrupt package.json reads as unknown', async () => {
      const corrupt = (path: string) => (path === '/a/package.json' ? '{not json' : null);
      expect(installedPackageVersion('/a/dist/index.js', CLAUDE_PKG, corrupt)).toBe(null);
    });
  });

  await describe('adapter update — the registry, at most once a day', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const pkgs = [CLAUDE_PKG, 'pi-acp'];

    await it('a fresh cache answers without asking the registry', async () => {
      let asked = 0;
      const cache = { checkedAt: 1000, versions: { [CLAUDE_PKG]: '0.119.2', 'pi-acp': '0.0.9' } };
      const latest = await latestAdapterVersions(pkgs, {
        now: 1000 + DAY - 1,
        readCache: () => cache,
        writeCache: () => {},
        fetchLatest: async () => {
          asked++;
          return '9.9.9';
        },
      });
      expect(asked).toBe(0);
      expect(latest.get(CLAUDE_PKG)).toBe('0.119.2');
    });

    await it('a stale or missing cache asks once per package and writes the answer', async () => {
      const written: unknown[] = [];
      const latest = await latestAdapterVersions(pkgs, {
        now: 1000 + DAY,
        readCache: () => ({ checkedAt: 1000, versions: { [CLAUDE_PKG]: '0.118.1' } }),
        writeCache: (entry) => written.push(entry),
        fetchLatest: async (name) => (name === CLAUDE_PKG ? '0.119.2' : '0.1.0'),
      });
      expect(latest.get(CLAUDE_PKG)).toBe('0.119.2');
      expect(latest.get('pi-acp')).toBe('0.1.0');
      expect(written).toStrictEqual([
        { checkedAt: 1000 + DAY, versions: { [CLAUDE_PKG]: '0.119.2', 'pi-acp': '0.1.0' } },
      ]);
    });

    await it('a fresh cache that lacks a package asked for is not fresh (an adapter installed since)', async () => {
      const asked: string[] = [];
      await latestAdapterVersions(pkgs, {
        now: 1000 + 60_000,
        readCache: () => ({ checkedAt: 1000, versions: { [CLAUDE_PKG]: '0.119.2' } }),
        writeCache: () => {},
        fetchLatest: async (name) => {
          asked.push(name);
          return '1.0.0';
        },
      });
      expect(asked.sort()).toStrictEqual([CLAUDE_PKG, 'pi-acp'].sort());
    });

    await it('"Check now" asks again whatever the cache says', async () => {
      const latest = await latestAdapterVersions([CLAUDE_PKG], {
        now: 1000,
        force: true,
        readCache: () => ({ checkedAt: 1000, versions: { [CLAUDE_PKG]: '0.119.2' } }),
        writeCache: () => {},
        fetchLatest: async () => '0.120.0',
      });
      expect(latest.get(CLAUDE_PKG)).toBe('0.120.0');
    });

    await it('a check stamped in the future (clock set back) is not fresh', async () => {
      let asked = 0;
      await latestAdapterVersions([CLAUDE_PKG], {
        now: 1000,
        readCache: () => ({ checkedAt: 1000 + DAY, versions: { [CLAUDE_PKG]: '0.119.2' } }),
        writeCache: () => {},
        fetchLatest: async () => {
          asked++;
          return '0.119.2';
        },
      });
      expect(asked).toBe(1);
    });

    await it('an unreachable registry keeps the old answer and does not mark the check done', async () => {
      const written: unknown[] = [];
      const latest = await latestAdapterVersions(pkgs, {
        now: 1000 + DAY,
        readCache: () => ({ checkedAt: 1000, versions: { [CLAUDE_PKG]: '0.118.1' } }),
        writeCache: (entry) => written.push(entry),
        fetchLatest: async () => {
          throw new Error('offline');
        },
      });
      expect(latest.get(CLAUDE_PKG)).toBe('0.118.1');
      expect(latest.has('pi-acp')).toBe(false);
      expect(written).toStrictEqual([]);
    });
  });

  await describe('adapter update — which registry', async () => {
    const npmrc = {
      registry: 'https://mirror.example/npm/',
      scopes: { '@agentclientprotocol': 'https://scoped.example/' },
      authTokens: {},
      basicAuth: {},
    };

    await it('a scope of its own wins, then npm_config_registry, then the config default', async () => {
      expect(registryOf(CLAUDE_PKG, npmrc, { npm_config_registry: 'https://env.example' })).toBe(
        'https://scoped.example/',
      );
      expect(registryOf('pi-acp', npmrc, { npm_config_registry: 'https://env.example' })).toBe(
        'https://env.example/',
      );
      expect(registryOf('pi-acp', npmrc, {})).toBe('https://mirror.example/npm/');
      expect(registryOf('pi-acp', undefined, {})).toBe('https://registry.npmjs.org/');
    });
  });
};
