import { describe, expect, it } from '@gjsify/unit';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import {
  AgentSession,
  boundSession,
  NodeLock,
  OPENCODE_COMMAND,
  parseMemoryState,
  SessionService,
  STAGE,
  type HostSessionSpec,
  type LotsmanPaths,
} from '@lotsman/core';
import { createSessionStore, LOCAL_PRINCIPAL } from '@lotsman/session';

import {
  connectSessionHost,
  holdHostLock,
  hostFiles,
  hostSessionOptions,
  sessionHeldElsewhere,
  startSessionHost,
} from '../../../src/core/session-host.ts';

const optionsFor = () => ({ command: OPENCODE_COMMAND });

/** The lock as another live process (the parent) holds it: one process cannot race itself. */
const heldElsewhere = (stateDir: string, kind: 'listen' | 'window') => {
  const lock = new NodeLock({ file: hostFiles(stateDir).lock, pid: process.ppid });
  expect(lock.acquire(kind).ok).toBe(true);
  return lock;
};

const serverNames = (spec: HostSessionSpec | undefined) => (spec?.mcpServers ?? []).map(({ name }) => name);

/** The variables a session's own token travels in, for the servers of `spec`. */
const tokens = (spec: HostSessionSpec | undefined) =>
  ((spec?.mcpServers ?? []) as readonly { env?: readonly { name: string; value: string }[] }[]).flatMap(
    ({ env }) => (env ?? []).filter(({ name }) => name === 'LOTSMAN_SESSION_TOKEN'),
  );

export default async () => {
  await describe('session host — a chat no window opened', async () => {
    await it('has this device’s servers, opened or started by another device', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-host-servers-'));
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'opencode'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const paths = {
        dataDir: dir,
        sessionsFile: join(dir, 'sessions.json'),
        settingsFile: join(dir, 'settings.json'),
      } as LotsmanPaths;
      const setServers = (...names: string[]) =>
        writeFileSync(
          paths.settingsFile,
          JSON.stringify({
            version: 1,
            mcpServers: names.map((name) => ({ name, command: `${name}-mcp`, args: [] })),
          }),
        );
      const at = '2026-01-01T00:00:00.000Z';
      createSessionStore(paths.sessionsFile).create({
        id: 'ses_fixture_1',
        principal: LOCAL_PRINCIPAL,
        agent: 'opencode',
        agentSource: 'host',
        cwd: dir,
        title: null,
        createdAt: at,
        updatedAt: at,
        turns: [],
      } as never);
      const path = process.env['PATH'];
      process.env['PATH'] = [bin, path].join(delimiter);
      try {
        setServers('notes');
        const host = hostSessionOptions(paths);
        const opened = host.resume('ses_fixture_1')?.spec;
        expect(serverNames(opened).includes('notes')).toBe(true);
        expect(serverNames(host.startFor({ agent: 'opencode:host', cwd: dir }).spec).includes('notes')).toBe(
          true,
        );
        // Read for each chat: one added while the host runs is there for the next.
        setServers('notes', 'mail');
        expect(serverNames(host.resume('ses_fixture_1')?.spec).includes('mail')).toBe(true);

        // A window hands out its own list, and each chat gets a token of its own.
        const own = { name: 'lotsman', command: 'lotsman', args: ['mcp'], env: [] };
        const window = hostSessionOptions(paths, undefined, () => [own]);
        const [first, second] = [window.resume('ses_fixture_1')?.spec, window.resume('ses_fixture_1')?.spec];
        expect(serverNames(first)).toStrictEqual(['lotsman']);
        expect(tokens(first).length).toBe(1);
        expect(tokens(first)[0]!.value === tokens(second)[0]!.value).toBe(false);
      } finally {
        if (path === undefined) delete process.env['PATH'];
        else process.env['PATH'] = path;
      }
    });
  });

  await describe('session host — a folder that is gone', async () => {
    await it('a hosted chat makes it again, and the record keeps what the agent has to hear', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-host-folder-'));
      const paths = {
        sessionsFile: join(dir, 'sessions.json'),
        settingsFile: join(dir, 'settings.json'),
      } as LotsmanPaths;
      const cwd = join(dir, 'deep', 'tree');
      const at = '2026-01-01T00:00:00.000Z';
      const store = createSessionStore(paths.sessionsFile);
      store.create({
        id: 'ses_fixture_tree',
        principal: LOCAL_PRINCIPAL,
        agent: 'opencode',
        agentSource: 'host',
        cwd,
        title: null,
        createdAt: at,
        updatedAt: at,
        turns: [],
      } as never);
      const command = { id: 'opencode', title: 'opencode', program: 'opencode', args: ['acp'] };
      const { hosted, view } = new SessionService().host({
        ...hostSessionOptions(paths).optionsFor({ command }),
        events: { onSnapshot: () => {}, onEntries: () => {} },
      });
      view.bind(boundSession(store.get('ses_fixture_tree')!));
      expect(view.snapshot.missingFolder?.cwd).toBe(cwd);
      expect(existsSync(cwd)).toBe(false);
      await view.restoreFolder();
      expect(existsSync(cwd)).toBe(true);
      expect(view.snapshot.missingFolder).toBe(null);
      expect(createSessionStore(paths.sessionsFile).get('ses_fixture_tree')?.folderNews).toStrictEqual({
        how: 'made',
      });
      await hosted.controller.shutdown(0);
      rmSync(dir, { recursive: true, force: true });
    });
  });

  await describe('session host — one per profile', async () => {
    await it('listen hosts, a window connects, the address goes with the host', async () => {
      const stateDir = mkdtempSync(join(tmpdir(), 'lotsman-host-state-'));
      const started = await startSessionHost({
        kind: 'listen',
        stateDir,
        service: new SessionService(),
        optionsFor,
        memory: () => ({ stage: STAGE.tight, idleEnded: 0, elsewhere: false }),
        memoryReport: async () => ({ now: null, incidents: [] }),
      });
      if (!('host' in started)) throw new Error('listen did not host');
      const caller = await connectSessionHost(stateDir);
      expect(caller).not.toBe(null);
      expect(await caller!.call('list')).toStrictEqual([]);
      expect(parseMemoryState(await caller!.call('memory')).stage).toBe(STAGE.tight);
      expect(await caller!.call('memory.report')).toStrictEqual({ now: null, incidents: [] });
      expect(await caller!.call('memory.rest', { id: 'ses_fixture_none' })).toBe(false);
      expect(await caller!.call('agent.sessions')).toStrictEqual([]);
      caller!.link.close();
      await started.host.close(0);
      expect(existsSync(hostFiles(stateDir).address)).toBe(false);
      expect(await connectSessionHost(stateDir)).toBe(null);
    });

    await it('a window that hosts keeps listen from hosting, and nobody connects to it', async () => {
      const stateDir = mkdtempSync(join(tmpdir(), 'lotsman-host-state-'));
      const lock = heldElsewhere(stateDir, 'window');
      const listen = await startSessionHost({
        kind: 'listen',
        stateDir,
        service: new SessionService(),
        optionsFor,
      });
      expect('heldBy' in listen && listen.heldBy.kind).toBe('window');
      expect(holdHostLock(stateDir)).toBe(null);
      expect(await connectSessionHost(stateDir)).toBe(null);
      lock.release();
    });

    await it('a listen lock without its address is not connected to', async () => {
      const stateDir = mkdtempSync(join(tmpdir(), 'lotsman-host-state-'));
      const lock = heldElsewhere(stateDir, 'listen');
      expect(await connectSessionHost(stateDir)).toBe(null);
      lock.release();
    });

    await it('knows whether a session may be open elsewhere: listen is asked, any window counts', async () => {
      const stateDir = mkdtempSync(join(tmpdir(), 'lotsman-host-state-'));
      expect(await sessionHeldElsewhere(stateDir, 'ses_1')).toBe(false);
      const lock = heldElsewhere(stateDir, 'window');
      expect(await sessionHeldElsewhere(stateDir, 'ses_1')).toBe(true);
      lock.release();
      const service = new SessionService({ build: (options) => new AgentSession(options) });
      const started = await startSessionHost({ kind: 'listen', stateDir, service, optionsFor });
      if (!('host' in started)) throw new Error('listen did not host');
      const events = { onSnapshot: () => undefined, onEntries: () => undefined };
      service.host({ command: OPENCODE_COMMAND, events }).view.bind({ id: 'ses_1', cwd: '/fixture' });
      expect(await sessionHeldElsewhere(stateDir, 'ses_1')).toBe(true);
      expect(await sessionHeldElsewhere(stateDir, 'ses_2')).toBe(false);
      await started.host.close(0);
    });
  });
};
