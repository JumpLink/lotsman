/**
 * What an embedded chat and Lotsman's window know about the agents on this computer (`AgentSetup`), and the first
 * page for somebody who has none. Invented programs and accounts; nothing is started or fetched.
 */

import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  accountsFromSettings,
  AgentSession,
  AgentSetup,
  fileNewSessionMemory,
  denyFreeHostedModels,
  firstRunView,
  lotsmanPathsUnder,
  modelPolicyUnder,
  standInCommand,
  type AgentSetupOptions,
  type AgentSnapshot,
  type BundledAgent,
  type FirstRunState,
  type ResolveContext,
} from '@lotsman/core';

const BYTES = new Uint8Array(3_000_000);
const agentFile = 'package/bin/opencode';
const catalogOf = (sha256: string): BundledAgent[] => [
  {
    id: 'opencode',
    title: 'OpenCode',
    version: '2.1.4',
    license: 'MIT',
    dist: [{ arch: 'x86_64', url: 'https://example.invalid/a.tgz', sha256, size: BYTES.byteLength }],
    command: ['acp'],
    env: {},
    refreshed: '2026-01-01',
    installPath: '/nowhere/opencode',
    binary: agentFile,
  },
];
// Of three million zero bytes.
const CATALOG = catalogOf(await sha(BYTES));

async function sha(bytes: Uint8Array): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(bytes).digest('hex');
}

const VERSIONS: Record<string, string> = { opencode: '99.0.0', 'claude-agent-acp': '99.0.0', pi: '1.0.0' };

/** A computer with these programs. `shipped`: the app brings an opencode along. */
function computer(ids: readonly string[], more: Partial<ResolveContext> = {}, shipped = false) {
  const detections = ['opencode', 'claude', 'pi'].map((id) => {
    if (ids.includes(id)) return { id, source: 'host', path: `/bin/${id}`, version: null };
    if (id === 'opencode' && shipped)
      return { id, source: 'bundled', path: '/app/opencode', version: '2.1.4' };
    return { id, source: 'none', path: null, version: null };
  });
  return {
    detections: detections as never,
    isolationFor: () => ({ home: '/h', config: '/c', data: '/d', state: '/s', cache: '/k' }) as never,
    bundledAvailable: (id: string) => shipped && id === 'opencode',
    ...more,
  } satisfies ResolveContext;
}

async function inFolder(work: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-setup-'));
  try {
    await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function setupIn(dir: string, context: () => ResolveContext, more: Partial<AgentSetupOptions> = {}) {
  return new AgentSetup({
    paths: lotsmanPathsUnder(dir),
    gather: async () => context(),
    lookup: {
      sandboxed: () => false,
      which: async (program) => program,
      version: async (_, path) => VERSIONS[path] ?? null,
    },
    install: { platform: 'linux', arch: 'x64', catalog: CATALOG },
    ...more,
  });
}

const names = (list: readonly { id: string; source?: string; account?: string }[]) =>
  list.map(({ id, source, account }) => [id, source, account].filter(Boolean).join(' '));

export default async () => {
  await describe('agent setup — what a host gets without saying anything', async () => {
    await it('holds every agent to the host’s tools, in the host’s folder', async () => {
      await inFolder(async (dir) => {
        const setup = setupIn(dir, () => computer(['opencode']));
        const { dataDir } = lotsmanPathsUnder(dir);
        await setup.look();
        expect(setup.chatOptions().limits).toStrictEqual({ tools: 'host-only', dir: dataDir });
        const unasked = [{ kind: 'read' }];
        const some = setupIn(dir, () => computer([]), { limits: { unasked } });
        expect(some.limits).toStrictEqual({ tools: 'host-only', dir: dataDir, unasked });
      });
    });

    await it('has no limits only when the host writes so', async () => {
      await inFolder(async (dir) => {
        const setup = setupIn(dir, () => computer(['pi']), { limits: 'none' });
        const { agents, notOffered } = await setup.look();
        expect('limits' in setup.chatOptions()).toBe(false);
        expect(names(agents)).toStrictEqual(['pi host']);
        expect(notOffered.length).toBe(0);
      });
    });

    await it('takes the person’s own agents first, the shipped one last, and says which cannot be held', async () => {
      await inFolder(async (dir) => {
        const both = await setupIn(dir, () => computer(['claude', 'pi'], {}, true)).look();
        expect(names(both.agents)).toStrictEqual(['claude host', 'opencode bundled']);
        expect(both.agent?.command.id).toBe('claude');
        expect(both.notOffered.map(({ id }) => id)).toStrictEqual(['pi']);
        expect(both.download).toBe(null);
        const none = await setupIn(dir, () => computer([], {}, true)).look();
        expect(names(none.agents)).toStrictEqual(['opencode bundled']);
        expect(none.agent?.source).toBe('bundled');
      });
    });

    await it('honours the default the person set', async () => {
      await inFolder(async (dir) => {
        const here = () => computer(['opencode', 'claude']);
        for (const limits of [{}, { limits: 'none' as const }]) {
          const setting = () => ({ id: 'claude', source: 'host' as const });
          const look = await setupIn(dir, here, { setting, ...limits }).look();
          expect(names(look.agents)).toStrictEqual(['claude host', 'opencode host']);
          expect(look.agent?.command.id).toBe('claude');
        }
      });
    });

    await it('offers the accounts, read anew each time, and starts what was chosen', async () => {
      await inFolder(async (dir) => {
        let accounts: Record<string, { id: string; name: string; folder: string }[]> | undefined;
        const setup = setupIn(dir, () => computer(['claude']), { accounts: () => accounts });
        await setup.look();
        expect(names(setup.newChatAgents())).toStrictEqual(['claude host']);
        accounts = { claude: [{ id: 'work', name: 'Work', folder: dir }] };
        expect(names(setup.newChatAgents())).toStrictEqual(['claude host', 'claude host work']);
        const found = await setup.resolve('claude', 'host', 'work');
        expect('agent' in found && found.agent.command.env?.['CLAUDE_CONFIG_DIR']).toBe(dir);
        expect('problem' in (await setup.resolve('claude', 'host', 'other'))).toBe(true);
      });
    });

    await it('looks for nothing when a test names the agent', async () => {
      await inFolder(async (dir) => {
        const gather = () => Promise.reject(new Error('looked'));
        const setup = setupIn(dir, () => computer([]), { pinned: standInCommand(), gather });
        expect((await setup.look()).agent?.command.id).toBe(standInCommand().id);
        const found = await setup.resolve('claude', 'host');
        expect('agent' in found && found.agent.command.id).toBe(standInCommand().id);
      });
    });
  });

  await describe('agent setup — what it keeps in the host’s folder', async () => {
    await it('remembers the last choice, for its owner only', async () => {
      await inFolder(async (dir) => {
        const setup = setupIn(dir, () => computer(['opencode', 'claude']));
        await setup.look();
        const chat = setup.chatOptions();
        expect(chat.newSessionMemory()).toStrictEqual({});
        const agent = { id: 'claude', source: 'host' as const };
        chat.onNewSessionUsed({ agent, model: 'm', mode: 'manual', cwd: '/x' });
        const file = join(lotsmanPathsUnder(dir).dataDir, 'new-chat.json');
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(readFileSync(file, 'utf8')).not.toContain('/x');
        const again = setupIn(dir, () => computer([])).chatOptions();
        expect(again.newSessionMemory()).toStrictEqual({ agent, byAgent: { claude: { model: 'm' } } });
      });
    });

    await it('takes a broken memory for none, and a broken settings file for no accounts', async () => {
      await inFolder((dir) => {
        const file = join(dir, 'some.json');
        for (const broken of ['', '[]', '{"agent":1}', '{"agentAccounts":{"claude":"x"}}']) {
          writeFileSync(file, broken);
          expect(fileNewSessionMemory(file).read()).toStrictEqual({});
          expect(accountsFromSettings(file)).toBe(undefined);
        }
        expect(accountsFromSettings(join(dir, 'none.json'))).toBe(undefined);
        const claude = [{ id: 'work', name: 'Work', folder: '~/work' }];
        writeFileSync(file, JSON.stringify({ somethingElse: true, agentAccounts: { claude } }));
        expect(accountsFromSettings(file)).toStrictEqual({ claude });
      });
    });
  });

  await describe('first page — a computer without an agent', async () => {
    const seen = async (dir: string, ids: string[], state?: FirstRunState, more = {}) => {
      const setup = setupIn(dir, () => computer(ids), more);
      return firstRunView(await setup.look(), state);
    };

    await it('says what the button fetches, how large it is and from where, and who will read along', async () => {
      await inFolder(async (dir) => {
        const view = await seen(dir, []);
        expect(view?.button).toBe('Download and Start');
        expect(view?.detail).toBe('OpenCode 2.1.4, 3 MB, from example.invalid');
        expect(view?.note).toContain('free model');
        expect(view?.progress).toBe(null);
        expect(await seen(dir, ['opencode'])).toBe(null);
      });
    });

    await it('promises no free model where the host allows none', async () => {
      await inFolder(async (dir) => {
        const look = await setupIn(dir, () => computer([])).look();
        const limits = { tools: 'host-only', dir } as const;
        for (const policy of [denyFreeHostedModels, modelPolicyUnder(limits, undefined)]) {
          const view = firstRunView(look, { kind: 'waiting' }, policy);
          expect(view?.note).toContain('a provider of your own');
          expect(`${view?.body} ${view?.note}`).not.toContain('no account');
        }
      });
    });

    await it('shows how far it is, and what to do when it failed', async () => {
      await inFolder(async (dir) => {
        const half = await seen(dir, [], { kind: 'loading', received: BYTES.byteLength / 2 });
        expect(half?.progress).toStrictEqual({ fraction: 0.5, text: '2 MB of 3 MB' });
        const failed = await seen(dir, [], { kind: 'failed', why: 'download' });
        expect(failed?.button).toBe('Try Again');
        expect(failed?.problem).toContain('internet');
      });
    });

    await it('has no button where there is no download, and names what is here and cannot be used', async () => {
      await inFolder(async (dir) => {
        const install = { platform: 'win32' as const, arch: 'x64', catalog: CATALOG };
        const view = await seen(dir, ['pi'], undefined, { install });
        expect(view?.button).toBe(null);
        expect(view?.notOffered.map(({ label }) => label)).toStrictEqual(['Pi']);
      });
    });

    await it('fetches it into the host’s folder, and then a chat can start', async () => {
      await inFolder(async (dir) => {
        const { dataDir } = lotsmanPathsUnder(dir);
        const program = join(dataDir, 'agent-binaries', 'opencode', '2.1.4', agentFile);
        const told: number[] = [];
        const setup = setupIn(dir, () => computer([], {}, existsSync(program)), {
          install: {
            platform: 'linux',
            arch: 'x64',
            catalog: CATALOG,
            fetch: async () => new Response(BYTES as BodyInit),
            unpack: async (_archive, into) => {
              mkdirSync(dirname(join(into, agentFile)), { recursive: true });
              writeFileSync(join(into, agentFile), '');
            },
          },
        });
        await setup.look();
        expect(setup.chatOptions().noAgent?.kind).toBe('no-agent');
        const look = await setup.fetchAgent({ onProgress: (received) => told.push(received) });
        expect(look.agent?.source).toBe('bundled');
        expect(firstRunView(look)).toBe(null);
        expect('noAgent' in setup.chatOptions()).toBe(false);
        expect(told.at(-1)).toBe(BYTES.byteLength);
      });
    });
  });

  await describe('the free model — said before the first message', async () => {
    const model = (currentValue: string) => [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select' as const,
        currentValue,
        options: [{ value: currentValue, name: currentValue }],
      },
    ];
    const waiting = (source: 'host' | 'bundled', known: string | null, limited = false) => {
      const session = new AgentSession({
        command: standInCommand(),
        ...(limited ? { limits: { tools: 'host-only', dir: '/synthetic' } as const } : {}),
        create: () => undefined,
        events: { onSnapshot: () => undefined, onEntries: () => undefined, onPermission: async () => null },
        configCache: { read: () => (known ? model(known) : null), write: () => undefined },
      });
      session.startConversation('/synthetic', { id: 'opencode', source });
      return limited ? session.snapshot : session.snapshot.freeModel;
    };

    await it('from what the agent last offered, and for the shipped one also before that', () => {
      expect(waiting('host', 'opencode/x-free')).toBe('opencode/x-free');
      expect(waiting('bundled', 'opencode/x-free')).toBe('opencode/x-free');
      expect(waiting('bundled', 'vendor/paid')).toBe(null);
      expect(waiting('bundled', null)).toBe('opencode');
      expect(waiting('host', null)).toBe(null);
    });

    await it('knows which agent needs a provider first, by the limits and by the host’s own rule', async () => {
      await inFolder(async (dir) => {
        const cache = (known: string) => {
          const store = setupIn(dir, () => computer([])).cache;
          store.write('opencode', model(known));
          return store;
        };
        const needs = (known: string, limits: 'none' | undefined, policy?: typeof denyFreeHostedModels) =>
          setupIn(dir, () => computer([]), {
            cache: cache(known),
            ...(limits ? { limits } : {}),
          }).needsProvider('opencode', policy);
        expect(needs('opencode/x-free', undefined)).toBe(true);
        expect(needs('vendor/paid', undefined)).toBe(false);
        expect(needs('opencode/x-free', 'none')).toBe(false);
        expect(needs('opencode/x-free', 'none', denyFreeHostedModels)).toBe(true);
      });
    });

    await it('under limits no warning about it, but Send is off until there is a provider', () => {
      const seen = (known: string | null) => waiting('bundled', known, true) as AgentSnapshot;
      expect(seen('opencode/x-free').freeModel).toBe(null);
      expect(seen(null).freeModel).toBe(null);
      expect(seen('opencode/x-free').modelBlock?.needsProvider).toBe(true);
      expect(seen('vendor/paid').modelBlock).toBe(null);
      expect(seen(null).modelBlock).toBe(null);
    });
  });
};
