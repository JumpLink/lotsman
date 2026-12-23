import { describe, expect, it } from '@gjsify/unit';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AgentSession,
  NodeLock,
  OPENCODE_COMMAND,
  parseMemoryState,
  SessionService,
  STAGE,
} from '@lotsman/core';

import {
  connectSessionHost,
  holdHostLock,
  hostFiles,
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

export default async () => {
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
