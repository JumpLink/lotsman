/**
 * The options probe (#433 stage 1b): whether to run it, what it stores, and that it never prompts and
 * never leaves the process running. The agent is `FixtureAgent` behind the `open` seam; data is synthetic.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  OPENCODE_COMMAND,
  needsProbe,
  packageVersionOf,
  refreshAgentOptions,
  type OpenAgentOptions,
  type ProbeStore,
} from '@lotsman/core';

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

const run = (h: ReturnType<typeof harness>, store: ProbeStore, version: string | null = '2.0.0') =>
  refreshAgentOptions({
    agentId: 'opencode',
    version,
    command: OPENCODE_COMMAND,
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
