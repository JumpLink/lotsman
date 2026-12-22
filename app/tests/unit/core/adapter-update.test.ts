/**
 * An adapter that is installed but behind the registry (issue #433): noticed, offered, updated only on a
 * yes. The adapter ships its own Claude Agent SDK, so updating Claude Code leaves its model list old.
 * Versions and paths are synthetic; the npm run is a scripted function.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  adapterUpdateOutcomeView,
  adapterUpdateRowView,
  adapterUpdateQuestionView,
  adapterUpdates,
  installedPackageVersion,
  isNewerVersion,
  latestAdapterVersions,
  registryOf,
  updateAdapter,
  type AgentDetection,
} from '@lotsman/core';

const CLAUDE_HOST: AgentDetection = {
  id: 'claude',
  source: 'host',
  path: '/home/someone/.npm-global/bin/claude-agent-acp',
  version: null,
};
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

  await describe('adapter update — the offer', async () => {
    await it('offers the update when the registry is ahead of the host adapter', async () => {
      const updates = adapterUpdates(
        [CLAUDE_HOST],
        new Map([['claude', '0.118.1']]),
        new Map([[CLAUDE_PKG, '0.119.2']]),
      );
      expect(updates.length).toBe(1);
      expect(updates[0]).toStrictEqual({
        id: 'claude',
        label: 'Claude Code',
        packageName: CLAUDE_PKG,
        installed: '0.118.1',
        latest: '0.119.2',
        command: `npm install --global ${CLAUDE_PKG}@0.119.2`,
        path: CLAUDE_HOST.path,
      });
    });

    await it('says nothing when current, unknown on either side, or not a host install', async () => {
      const latest = new Map([[CLAUDE_PKG, '0.119.2']]);
      expect(adapterUpdates([CLAUDE_HOST], new Map([['claude', '0.119.2']]), latest)).toStrictEqual([]);
      expect(adapterUpdates([CLAUDE_HOST], new Map(), latest)).toStrictEqual([]);
      expect(adapterUpdates([CLAUDE_HOST], new Map([['claude', '0.118.1']]), new Map())).toStrictEqual([]);
      const bundled: AgentDetection = { ...CLAUDE_HOST, source: 'bundled' };
      expect(adapterUpdates([bundled], new Map([['claude', '0.1.0']]), latest)).toStrictEqual([]);
    });

    await it('opencode speaks ACP itself and has no adapter to update', async () => {
      const opencode: AgentDetection = {
        id: 'opencode',
        source: 'host',
        path: '/usr/bin/opencode',
        version: '2.0.0',
      };
      expect(adapterUpdates([opencode], new Map([['opencode', '2.0.0']]), new Map())).toStrictEqual([]);
    });

    await it('the card row names the agent, both versions and Update…', async () => {
      const [update] = adapterUpdates(
        [CLAUDE_HOST],
        new Map([['claude', '0.118.1']]),
        new Map([[CLAUDE_PKG, '0.119.2']]),
      );
      expect(adapterUpdateRowView(update!)).toStrictEqual({
        title: 'Claude Code',
        subtitle: 'Adapter 0.118.1 → 0.119.2',
        button: 'Update…',
      });
    });

    await it('the question names both versions and the exact command', async () => {
      const [update] = adapterUpdates(
        [CLAUDE_HOST],
        new Map([['claude', '0.118.1']]),
        new Map([[CLAUDE_PKG, '0.119.2']]),
      );
      const view = adapterUpdateQuestionView(update!);
      expect(view.heading).toBe('Update the adapter for Claude Code?');
      expect(view.body.includes('0.118.1')).toBe(true);
      expect(view.body.includes('0.119.2')).toBe(true);
      expect(view.command).toBe(`npm install --global ${CLAUDE_PKG}@0.119.2`);
      expect(view.install).toBe('Update');
    });
  });

  await describe('adapter update — the run', async () => {
    const [update] = adapterUpdates(
      [CLAUDE_HOST],
      new Map([['claude', '0.118.1']]),
      new Map([[CLAUDE_PKG, '0.119.2']]),
    );

    await it('runs npm with the pinned latest version, through the host from a Flatpak', async () => {
      const seen: (readonly string[])[] = [];
      const run = async (argv: readonly string[]) => {
        seen.push(argv);
        return 0;
      };
      expect(await updateAdapter(update!, { run, sandboxed: false })).toStrictEqual({ ok: true });
      expect(await updateAdapter(update!, { run, sandboxed: true })).toStrictEqual({ ok: true });
      expect(seen[0]).toStrictEqual(['npm', 'install', '--global', `${CLAUDE_PKG}@0.119.2`]);
      expect(seen[1]).toStrictEqual([
        'flatpak-spawn',
        '--host',
        'npm',
        'install',
        '--global',
        `${CLAUDE_PKG}@0.119.2`,
      ]);
    });

    await it('the outcome says new chats use it, and offers no restart (a new chat spawns the new adapter)', async () => {
      const done = adapterUpdateOutcomeView({ ok: true }, update!);
      expect(done.heading).toBe('Adapter updated');
      expect(done.body).toBe('New chats with Claude Code use adapter 0.119.2.');
      expect(done.restart).toBe(null);
      expect(done.command).toBe(null);
      const failed = adapterUpdateOutcomeView({ ok: false, kind: 'failed', code: 1 }, update!);
      expect(failed.command).toBe(update!.command);
      expect(failed.restart).toBe(null);
    });

    await it('npm succeeded but the adapter lotsman starts is still old: elsewhere, with its path', async () => {
      const ok = async () => 0;
      const result = await updateAdapter(update!, {
        run: ok,
        sandboxed: false,
        installedNow: () => '0.118.1',
      });
      expect(result).toStrictEqual({ ok: false, kind: 'elsewhere', code: null });
      const view = adapterUpdateOutcomeView(result, update!);
      expect(view.heading).toBe('The adapter Lotsman starts was not updated');
      expect(view.body.includes(CLAUDE_HOST.path!)).toBe(true);
      expect(
        await updateAdapter(update!, { run: ok, sandboxed: false, installedNow: () => '0.119.2' }),
      ).toStrictEqual({ ok: true });
      // Unreadable afterwards: npm's word stands.
      expect(
        await updateAdapter(update!, { run: ok, sandboxed: false, installedNow: () => null }),
      ).toStrictEqual({
        ok: true,
      });
    });

    await it('classifies a failure by exit code, like the install', async () => {
      const result = await updateAdapter(update!, { run: async () => 127, sandboxed: false });
      expect(result).toStrictEqual({ ok: false, kind: 'no-npm', code: 127 });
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
