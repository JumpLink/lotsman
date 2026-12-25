/**
 * The options probe (#433 stage 1b): whether to run it, what it stores, and that it never prompts and
 * never leaves the process running. The agent is `FixtureAgent` behind the `open` seam; data is synthetic.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import { DENY_EVERYTHING } from '@lotsman/acp/gate';
import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  CLAUDE_COMMAND,
  OPENCODE_COMMAND,
  agentVersionKey,
  needsProbe,
  optionsProber,
  openAgent,
  packageVersionOf,
  probeAgentOptions,
  refreshAgentOptions,
  type ResolveContext,
  type ResolvedAgent,
  type OpenAgentOptions,
  type ProbeStore,
} from '@lotsman/core';

import { checkAgent } from '../../../src/frontends/cli/agents.ts';
import {
  FixtureAgent,
  opencodeConfigOptions,
  type FixtureAgentOptions,
} from '../../support/fixture-agent.ts';

function memoryStore(seed: Record<string, { version: string | null; options: SessionConfigOption[] }> = {}) {
  const entries = new Map(Object.entries(seed));
  const store: ProbeStore = {
    read: (id) => entries.get(id)?.options ?? null,
    write: (id, options) => entries.set(id, { version: null, options: [...options] }),
    probed: (id) => {
      const entry = entries.get(id);
      return entry ? { version: entry.version } : null;
    },
    writeProbed: (id, options, version) => entries.set(id, { version, options: [...options] }),
  };
  return { store, entries };
}

function harness(fixture: FixtureAgentOptions = {}, hang = false) {
  const agent = new FixtureAgent(fixture);
  const seen = { opened: 0, closed: 0, killed: 0 };
  const open = async (options: OpenAgentOptions) => {
    seen.opened += 1;
    const client = new AcpClient({ transport: agent.transport, gate: options.gate });
    options.onSpawn?.(() => {
      seen.killed += 1;
      client.close();
    });
    await client.initialize();
    if (hang) await new Promise(() => {});
    return {
      client,
      logLines: [],
      agentInfo: 'FixtureAgent 0.1.0',
      close: () => {
        seen.closed += 1;
        client.close();
      },
    };
  };
  const methods = () => agent.sent.map((entry) => entry.method);
  return { agent, seen, open, methods };
}

const run = (
  h: ReturnType<typeof harness>,
  store: ProbeStore,
  version: string | null = '2.0.0',
  command = OPENCODE_COMMAND,
) =>
  refreshAgentOptions({
    agentId: command.id,
    version,
    command,
    cwd: '/fixture/probe',
    store,
    open: h.open,
    timeoutMs: 200,
  });

export default async () => {
  await describe('options probe: whether', async () => {
    await it('probes a missing entry, or one written by another version', async () => {
      expect(needsProbe(null, '1')).toBe(true);
      expect(needsProbe(null, null)).toBe(true);
      expect(needsProbe({ version: '1' }, '2')).toBe(true);
      expect(needsProbe({ version: null }, '2')).toBe(true);
    });

    await it('leaves a current entry, and one it cannot compare', async () => {
      expect(needsProbe({ version: '2' }, '2')).toBe(false);
      expect(needsProbe({ version: '1' }, null)).toBe(false);
      expect(needsProbe({ version: null }, null)).toBe(false);
    });
  });

  await describe('options probe: the run', async () => {
    await it('starts none of the servers of the agent’s own files', async () => {
      const h = harness();
      await run(h, memoryStore().store, '2.0.0', CLAUDE_COMMAND);
      const { _meta } = h.agent.sent[1]!.params as {
        _meta?: { claudeCode: { options: Record<string, unknown> } };
      };
      expect(_meta?.claudeCode.options['strictMcpConfig']).toBe(true);
    });

    await it('stores what session/new offers, closes the session and sends no prompt', async () => {
      const h = harness();
      const { store, entries } = memoryStore();
      expect(await run(h, store)).toBe('stored');
      expect(entries.get('opencode')?.version).toBe('2.0.0');
      expect(entries.get('opencode')?.options.map((o) => o.id)).toEqualArray(
        opencodeConfigOptions().map((o) => o.id),
      );
      expect(h.methods()).toEqualArray(['initialize', 'session/new', 'session/close']);
      expect(h.agent.sent[1]?.params).toStrictEqual({ cwd: '/fixture/probe', mcpServers: [] });
      expect(h.seen.closed).toBe(1);
    });

    await it('skips session/close where it is not advertised', async () => {
      const h = harness({ capabilities: { sessionCapabilities: {} } });
      await run(h, memoryStore().store);
      expect(h.methods()).toEqualArray(['initialize', 'session/new']);
      expect(h.seen.closed).toBe(1);
    });

    await it('spawns nothing for a current entry', async () => {
      const h = harness();
      const { store } = memoryStore({ opencode: { version: '2.0.0', options: [] } });
      expect(await run(h, store)).toBe('current');
      expect(h.seen.opened).toBe(0);
    });

    await it('remembers an agent that offers nothing, so it is not asked again', async () => {
      const h = harness({ configOptions: [] });
      const { store, entries } = memoryStore();
      await run(h, store);
      expect(entries.get('opencode')).toStrictEqual({ version: '2.0.0', options: [] });
    });

    await it('keeps the old entry and ends the process when the agent refuses', async () => {
      const h = harness({ requireAuth: true });
      const old = { version: '1.0.0', options: opencodeConfigOptions() };
      const { store, entries } = memoryStore({ opencode: old });
      expect(await run(h, store)).toBe('failed');
      expect(entries.get('opencode')).toStrictEqual(old);
      expect(h.seen.closed).toBe(1);
    });

    await it('ends a process that never answers', async () => {
      const h = harness({}, true);
      const { store, entries } = memoryStore();
      expect(await run(h, store)).toBe('failed');
      expect(h.seen.killed).toBe(1);
      expect(entries.size).toBe(0);
    });

    await it('ends the process when it is aborted', async () => {
      const h = harness({}, true);
      const abort = new AbortController();
      const done = refreshAgentOptions({
        agentId: 'opencode',
        version: null,
        command: OPENCODE_COMMAND,
        cwd: '/fixture/probe',
        store: memoryStore().store,
        open: h.open,
        signal: abort.signal,
      });
      abort.abort();
      expect(await done).toBe('failed');
      expect(h.seen.killed).toBe(1);
    });
  });

  await describe('options probe: reaping', async () => {
    await it('waits for the process to end when stopped before the handshake answers', async () => {
      let ended = false;
      const abort = new AbortController();
      const done = refreshAgentOptions({
        agentId: 'opencode',
        version: null,
        command: OPENCODE_COMMAND,
        cwd: '/fixture/probe',
        store: memoryStore().store,
        signal: abort.signal,
        // The real one hands out the closer at spawn and then waits for `initialize`.
        open: (options) => {
          options.onSpawn?.(async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            ended = true;
          });
          return new Promise(() => {});
        },
      });
      abort.abort();
      expect(await done).toBe('failed');
      expect(ended).toBe(true);
    });

    await it('has a spawn closer that resolves once the process has ended', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-reap-'));
      try {
        const ready = join(dir, 'ready');
        const gone = join(dir, 'gone');
        let close: (() => void | Promise<void>) | null = null;
        const opening = openAgent({
          command: {
            id: 'fixture',
            title: 'fixture',
            program: 'sh',
            args: [
              '-c',
              `trap 'sleep 0.3; : > "${gone}"; exit 0' TERM; : > "${ready}"; while :; do sleep 0.05; done`,
            ],
          },
          gate: DENY_EVERYTHING,
          onSpawn: (closer) => (close = closer),
        }).catch(() => undefined);
        for (let i = 0; i < 200 && !existsSync(ready); i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await (close as (() => void | Promise<void>) | null)?.();
        expect(existsSync(gone)).toBe(true);
        await opening;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  await describe('options probe: the version key', async () => {
    const agent = (id: string, source: 'host' | 'bundled' = 'host'): ResolvedAgent => ({
      command: { ...OPENCODE_COMMAND, id, program: id },
      source,
      version: source === 'bundled' ? '9.0.0' : null,
      isolation: null,
    });
    const context = { detections: [{ id: 'pi', path: '/bin/pi-acp' }] } as unknown as ResolveContext;
    const key = (versions: Record<string, string | null>, companion: string | null) =>
      agentVersionKey(agent('pi'), context, {
        version: async (_, path) => versions[path] ?? null,
        which: async () => companion,
      });

    await it('joins the adapter and its companion', async () => {
      expect(await key({ '/bin/pi-acp': '1.0', '/bin/pi': '2.0' }, '/bin/pi')).toBe('1.0, pi 2.0');
      expect(await key({ '/bin/pi-acp': '1.0' }, null)).toBe('1.0');
    });

    await it('is unknown when one part is unknown', async () => {
      expect(await key({ '/bin/pi-acp': '1.0' }, '/bin/pi')).toBe(null);
      expect(await key({ '/bin/pi': '2.0' }, '/bin/pi')).toBe(null);
    });

    await it('is the pin of a bundled copy', async () => {
      expect(await agentVersionKey(agent('opencode', 'bundled'), context)).toBe('9.0.0');
    });
  });

  await describe('options probe: every agent', async () => {
    const never = <T>() => new Promise<T>(() => {});
    const host = {
      detections: [{ id: 'opencode', source: 'host', path: '/bin/opencode', version: null }],
      bundledAvailable: () => false,
      isolationFor: () => null,
    } as unknown as ResolveContext;
    const sweep = async (
      over: Partial<Parameters<typeof probeAgentOptions>[0]>,
      h = harness(),
    ): Promise<{ changed: number; opened: number }> => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-sweep-'));
      let changed = 0;
      try {
        await probeAgentOptions({
          agents: [{ id: 'opencode', source: 'host', label: 'OpenCode' }],
          context: async () => host,
          store: memoryStore().store,
          cwd: join(dir, 'probe'),
          changed: () => (changed += 1),
          version: async () => '1.0',
          open: h.open,
          ...over,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return { changed, opened: h.seen.opened };
    };

    await it('asks each agent and says when an entry changed', async () => {
      expect(await sweep({})).toStrictEqual({ changed: 1, opened: 1 });
    });

    await it('is not held by a context lookup or a version that never answers', async () => {
      for (const stuck of [{ context: () => never<ResolveContext>() }, { version: () => never<string>() }]) {
        const abort = new AbortController();
        const done = sweep({ ...stuck, signal: abort.signal });
        setTimeout(() => abort.abort(), 20);
        expect(await done).toStrictEqual({ changed: 0, opened: 0 });
      }
    });
  });

  await describe('options probe: after an install or update', async () => {
    const pi = [{ id: 'opencode', source: 'host' as const, label: 'OpenCode' }];
    const context = {
      detections: [{ id: 'opencode', source: 'host', path: '/bin/opencode', version: null }],
      bundledAvailable: () => false,
      isolationFor: () => null,
    } as unknown as ResolveContext;
    const setup = (open: ReturnType<typeof harness>['open'], store = memoryStore().store) => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-prober-'));
      const state = { changed: 0 };
      const prober = optionsProber({
        context: async () => context,
        store,
        cwd: join(dir, 'probe'),
        changed: () => (state.changed += 1),
        version: async () => '1.0',
        open,
      });
      return { prober, state, done: () => rmSync(dir, { recursive: true, force: true }) };
    };

    await it('asks again even when the entry looks current', async () => {
      const h = harness();
      const { store } = memoryStore({ opencode: { version: '1.0', options: [] } });
      const t = setup(h.open, store);
      await t.prober.probe(pi);
      expect(h.seen.opened).toBe(0);
      await t.prober.probe(pi, { force: true });
      expect(h.seen.opened).toBe(1);
      expect(t.state.changed).toBe(1);
      t.done();
    });

    await it('runs one agent process at a time', async () => {
      let running = 0;
      let most = 0;
      const t = setup(async (options) => {
        most = Math.max(most, (running += 1));
        await new Promise((resolve) => setTimeout(resolve, 10));
        const handle = await harness().open(options);
        return {
          ...handle,
          close: () => {
            running -= 1;
            handle.close();
          },
        };
      });
      await Promise.all([t.prober.probe(pi, { force: true }), t.prober.probe(pi, { force: true })]);
      expect(most).toBe(1);
      expect(t.state.changed).toBe(2);
      t.done();
    });

    await it('stops what runs and what waits, and starts nothing afterwards', async () => {
      const h = harness({}, true);
      const t = setup(h.open);
      void t.prober.probe(pi);
      void t.prober.probe(pi, { force: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await t.prober.stop();
      await t.prober.probe(pi, { force: true });
      expect(h.seen.opened).toBe(1);
      expect(h.seen.killed).toBe(1);
      t.done();
    });
  });

  await describe('lotsman agents --check', async () => {
    const context = (path: string | null): ResolveContext => ({
      isolationFor: () => ({ home: '', config: '', data: '', state: '', cache: '' }),
      detections: [{ id: 'opencode', title: 'OpenCode', source: 'host', path, version: '2.0.0' } as never],
      bundledAvailable: () => false,
    });

    await it('opens a session, sends no message, and ends the agent', async () => {
      const h = harness();
      expect(await checkAgent('opencode', context('/fixture/opencode'), null, '/fixture', h.open)).toBe(0);
      expect(h.methods().includes('session/new')).toBe(true);
      expect(h.methods().includes('session/prompt')).toBe(false);
      expect(h.seen).toStrictEqual({ opened: 1, closed: 1, killed: 0 });
    });

    await it('fails for an agent that ends at once, and for one that is not there', async () => {
      const h = harness();
      const ends = () => Promise.reject(new Error('the agent exited with code 1'));
      expect(await checkAgent('opencode', context('/fixture/opencode'), null, '/fixture', ends)).toBe(1);
      expect(await checkAgent('opencode:bundled', context(null), null, '/fixture', h.open)).toBe(1);
      expect(await checkAgent('nobody', context(null), null, '/fixture', h.open)).toBe(1);
      expect(h.seen.opened).toBe(0);
    });
  });

  await describe('options probe: the adapter version', async () => {
    await it('reads package.json of the npm package the program links into', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lotsman-version-'));
      try {
        const pkg = join(root, 'lib', 'node_modules', '@synthetic', 'adapter');
        mkdirSync(join(pkg, 'dist'), { recursive: true });
        mkdirSync(join(root, 'bin'));
        writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '3.4.5' }));
        writeFileSync(join(pkg, 'dist', 'index.js'), '');
        symlinkSync(join(pkg, 'dist', 'index.js'), join(root, 'bin', 'adapter'));
        expect(packageVersionOf(join(root, 'bin', 'adapter'))).toBe('3.4.5');
        writeFileSync(join(root, 'bin', 'native'), '');
        expect(packageVersionOf(join(root, 'bin', 'native'))).toBe(null);
        expect(packageVersionOf(join(root, 'bin', 'missing'))).toBe(null);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
};
