/**
 * `core/take-over-target.ts` (ADR 0040): what the taking device files, starts and takes back.
 * Ports only; no window, no agent, no disk.
 */
import { describe, expect, it } from '@gjsify/unit';

import type { TakeOverPayload } from '@lotsman/core';
import { newSession, withMovedTo, type SessionRecord } from '@lotsman/session';

import { adoptedRecord, takeOverTarget, type TakeOverTargetPorts } from '../../../src/core/take-over-target.ts';

const AT = '2026-12-20T10:00:00.000Z';

const payload = (over: Partial<SessionRecord> = {}, state = true): TakeOverPayload => ({
  record: {
    ...newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'T', at: AT }),
    principal: 'dev_x' as never,
    parent: 'ses_far',
    parentDevice: 'dev_x',
    ...over,
  },
  state: state ? { agent: 'pi', text: 'state' } : null,
});

function rig(
  over: {
    folders?: string[];
    choose?: string | null;
    existing?: SessionRecord;
    fileFails?: boolean;
    startFails?: boolean;
  } = {},
) {
  const log: string[] = [];
  const store = new Map<string, SessionRecord>();
  if (over.existing) store.set(over.existing.id, over.existing);
  const ports: TakeOverTargetPorts = {
    agents: () => ['pi'],
    review: async () => 'accept',
    isFolder: (path) => (over.folders ?? ['/syn/pc']).includes(path),
    chooseFolder: async (cwd) => {
      log.push(`choose ${cwd}`);
      return over.choose ?? null;
    },
    record: (id) => store.get(id),
    put: (record) => {
      log.push(`put ${record.id} ${record.cwd}`);
      store.set(record.id, record);
    },
    unput: (id, previous) => {
      log.push(`unput ${id} ${previous ? 'previous' : 'none'}`);
      if (previous) store.set(id, previous);
      else store.delete(id);
    },
    fileState: (agent, _text, cwd, id, replace) => {
      log.push(`file ${agent} ${cwd} ${id} ${replace ? 'replace' : 'new'}`);
      return over.fileFails
        ? { ok: false, reason: 'disk full' }
        : { ok: true, path: '/state/x', ...(replace ? { backup: '/state/x.before-move' } : {}) };
    },
    unfileState: (path, backup) => {
      log.push(`unfile ${path} ${backup ?? '-'}`);
    },
    start: (id, note) => {
      log.push(`start ${id} ${note}`);
      if (over.startFails) throw new Error('no agent');
    },
    stop: async (id) => {
      log.push(`stop ${id}`);
    },
  };
  return { target: takeOverTarget(ports), log, store };
}

const said = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  return '';
};

export default async () => {
  await describe('the target of a take-over (ADR 0040)', async () => {
    await it('knows the agents it can start', async () => {
      const { target } = rig();
      expect(target.hasAgent('pi')).toBe(true);
      expect(target.hasAgent('claude')).toBe(false);
    });

    await it('rebuilds the record for this device', async () => {
      const record = adoptedRecord(
        withMovedTo(payload().record, { device: 'd', name: 'N', at: AT }),
        '/syn/phone',
      );
      expect(record.principal).toBe('local');
      expect(record.cwd).toBe('/syn/phone');
      expect(record.parent).toBe(undefined);
      expect(record.parentDevice).toBe(undefined);
      expect(record.movedTo).toBe(undefined);
      expect(record.reattach).toBe('load');
    });

    await it('files the state, then the record, then starts the agent with the note', async () => {
      const { target, log, store } = rig();
      await target.adopt(payload(), 'NOTE');
      expect(log).toStrictEqual(['file pi /syn/pc ses_1 new', 'put ses_1 /syn/pc', 'start ses_1 NOTE']);
      expect(store.get('ses_1')?.principal).toBe('local');
    });

    await it('moves the record alone for an agent whose file does not move', async () => {
      const { target, log } = rig();
      await target.adopt(payload({}, false), 'NOTE');
      expect(log.some((line) => line.startsWith('file'))).toBe(false);
    });

    await it('refuses a folder that is not here, unless the person picks another one', async () => {
      const none = rig({ folders: [] });
      expect(await said(() => none.target.adopt(payload(), 'N'))).toContain('/syn/pc is not on this device');
      expect(none.log.some((line) => line.startsWith('put'))).toBe(false);
      const picked = rig({ folders: ['/syn/phone'], choose: '/syn/phone' });
      await picked.target.adopt(payload(), 'N');
      expect(picked.log).toContain('put ses_1 /syn/phone');
      const bad = rig({ folders: [], choose: '/nowhere' });
      expect(await said(() => bad.target.adopt(payload(), 'N'))).toContain('is not on this device');
    });

    await it('refuses a session id this device already holds as its own', async () => {
      const own = newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'T', at: AT });
      const { target } = rig({ existing: own });
      expect(await said(() => target.adopt(payload(), 'N'))).toContain('already has a session');
    });

    await it('takes back a session that was moved away once, and puts the old record back on a failure', async () => {
      const away = withMovedTo(newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'T', at: AT }), {
        device: 'dev_phone',
        name: 'Phone',
        at: AT,
      });
      const { target, log, store } = rig({ existing: away });
      await target.adopt(payload(), 'N');
      expect(log).toContain('file pi /syn/pc ses_1 replace');
      expect(store.get('ses_1')?.movedTo).toBe(undefined);
      await target.discard?.();
      expect(store.get('ses_1')?.movedTo?.name).toBe('Phone');
      expect(log).toContain('unfile /state/x /state/x.before-move');
    });

    await it('leaves nothing behind when filing the state fails', async () => {
      const { target, log, store } = rig({ fileFails: true });
      expect(await said(() => target.adopt(payload(), 'N'))).toBe('disk full');
      await target.discard?.();
      expect(store.size).toBe(0);
      expect(log.some((line) => line.startsWith('stop'))).toBe(false);
    });

    await it('stops the agent, removes the record and the file when the move is not committed', async () => {
      const { target, log, store } = rig();
      await target.adopt(payload(), 'N');
      await target.discard?.();
      expect(store.size).toBe(0);
      expect(log.slice(-3)).toStrictEqual(['stop ses_1', 'unput ses_1 none', 'unfile /state/x -']);
    });

    await it('takes everything back when the agent will not start, and says nothing twice', async () => {
      const { target, log, store } = rig({ startFails: true });
      expect(await said(() => target.adopt(payload(), 'N'))).toBe('no agent');
      await target.discard?.();
      await target.discard?.();
      expect(store.size).toBe(0);
      expect(log.filter((line) => line.startsWith('unput')).length).toBe(1);
    });
  });
};
