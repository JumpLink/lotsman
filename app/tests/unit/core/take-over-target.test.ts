/**
 * `core/take-over-target.ts` (ADR 0040): what the taking device files, starts and takes back.
 * Ports only; no window, no agent, no disk.
 */
import { describe, expect, it } from '@gjsify/unit';

import type { TakeOverPayload } from '@lotsman/core';
import { newSession, withMovedTo, type SessionRecord } from '@lotsman/session';

import {
  adoptedRecord,
  takeOverTarget,
  type TakeOverTargetPorts,
} from '../../../src/core/take-over-target.ts';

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
    known?: string[];
    allow?: boolean;
    servers?: boolean;
    agents?: string[];
    accounts?: string[];
  } = {},
) {
  const log: string[] = [];
  const accounts: (string | undefined)[] = [];
  const store = new Map<string, SessionRecord>();
  if (over.existing) store.set(over.existing.id, over.existing);
  const ports: TakeOverTargetPorts = {
    agents: () => over.agents ?? ['pi'],
    hasAccount: (agent, account) => (over.accounts ?? []).includes(`${agent}@${account}`),
    review: async () => 'accept',
    knownFolder: (path) => (over.known ?? ['/syn/pc', '/syn/phone']).includes(path),
    confirmFolder: async (path) => {
      log.push(`confirm ${path}`);
      return over.allow ?? true;
    },
    servers: () => [
      { name: 'notes', on: true },
      { name: 'mail', on: false },
      { name: '@pi', on: false },
      { name: '@claude', on: true },
    ],
    confirmServers: async (names) => {
      log.push(`servers ${names.join()}`);
      return over.servers ?? false;
    },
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
    fileState: (agent, _text, cwd, id, replace, account) => {
      accounts.push(account);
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
  return { target: takeOverTarget(ports, { agent: 'pi', from: 'dev_phone' }), log, store, accounts };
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
        ['notes'],
      );
      const alien = adoptedRecord(
        {
          ...payload().record,
          agentSource: 'bundled',
          extra: 'x',
          wanted: { effort: 'high', mode: 'bypassPermissions' },
          reported: { model: 'm', mode: 'bypassPermissions' },
          grants: ['all'],
        } as unknown as SessionRecord,
        '/syn/phone',
        ['notes'],
      ) as unknown as Record<string, unknown>;
      expect(alien['agentSource']).toBe(undefined);
      expect('supervised' in alien).toBe(false);
      const strict = { ...payload().record, supervised: false } as unknown as SessionRecord;
      expect(adoptedRecord(strict, '/syn/phone', []).supervised).toBe(true);
      expect(alien['extra']).toBe(undefined);
      // A star comes along (ADR 0067), but not one of a session that another one started, nor any other word.
      const { parent: _parent, parentDevice: _device, ...top } = payload().record;
      const starOf = (one: object): unknown =>
        adoptedRecord(one as SessionRecord, '/syn/phone', []).favouriteAt;
      expect(starOf({ ...top, favouriteAt: AT })).toBe(AT);
      expect(starOf({ ...top, favouriteAt: 'soon' })).toBe(undefined);
      expect(starOf({ ...payload().record, favouriteAt: AT })).toBe(undefined);
      // The person's effort comes along; an agent mode is a permission and does not.
      expect(alien['wanted']).toStrictEqual({ effort: 'high' });
      expect(alien['reported']).toStrictEqual({ model: 'm' });
      expect(alien['mcp']).toStrictEqual(['notes']);
      expect(alien['grants']).toBe(undefined);
      expect(record.principal).toBe('local');
      expect(record.cwd).toBe('/syn/phone');
      expect(record.parent).toBe(undefined);
      expect(record.parentDevice).toBe(undefined);
      expect(record.movedTo).toBe(undefined);
      expect(record.reattach).toBe('load');
    });

    await it('gives it the servers it had, as far as this device and the person allow (ADR 0052)', async () => {
      const move = async (mcp: unknown, servers = false) => {
        const { target, log, store } = rig({ servers });
        const from = payload();
        const record = { ...from.record, ...(mcp === undefined ? {} : { mcp }) } as SessionRecord;
        await target.adopt({ ...from, record }, 'NOTE');
        return { mcp: store.get('ses_1')?.mcp, asked: log.filter((line) => line.startsWith('servers')) };
      };
      expect(await move(['notes'])).toStrictEqual({ mcp: ['notes'], asked: [] });
      expect(await move([])).toStrictEqual({ mcp: [], asked: [] });
      // Off by default here: another device's word is not enough. The move goes on without it after a no.
      expect(await move(['notes', 'mail'])).toStrictEqual({ mcp: ['notes'], asked: ['servers mail'] });
      expect(await move(['notes', 'mail'], true)).toStrictEqual({
        mcp: ['notes', 'mail'],
        asked: ['servers mail'],
      });
      // The agent's own servers are one name among them; another agent's do not come along.
      expect(await move(['@pi', '@claude'], true)).toStrictEqual({ mcp: ['@pi'], asked: ['servers @pi'] });
      // An older Lotsman there names none: this device's defaults, not everything it has.
      expect(await move(undefined)).toStrictEqual({ mcp: ['notes'], asked: [] });
      expect(await move(['unknown-here', { name: 'evil', command: 'sh' }])).toStrictEqual({
        mcp: [],
        asked: [],
      });
    });

    await it('keeps the account of the session, and refuses one this device does not have (ADR 0056)', async () => {
      const from = payload();
      const moved = { ...from, record: { ...from.record, agentAccount: 'work' } };
      const here = rig({ accounts: ['pi@work'] });
      await here.target.adopt(moved, 'NOTE');
      expect(here.store.get('ses_1')?.agentAccount).toBe('work');
      expect(here.accounts).toStrictEqual(['work']);
      const without = rig();
      expect(await said(() => without.target.adopt(moved, 'NOTE'))).toContain('“work”');
      expect(without.log).toStrictEqual([]);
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

    await it('refuses a transfer for another agent, or with another agent’s file', async () => {
      const a = rig();
      expect(await said(() => a.target.adopt(payload({ agent: 'claude' }), 'N'))).toContain(
        'not for the agent',
      );
      const b = rig({ agents: ['pi', 'claude'] });
      const wrong = payload();
      expect(
        await said(() => b.target.adopt({ ...wrong, state: { agent: 'claude', text: 'x' } }, 'N')),
      ).toContain('does not belong');
      expect(b.log.length).toBe(0);
    });

    await it('asks the person before a folder it has never worked in, and stops when they say no', async () => {
      const unknown = rig({ known: [], allow: false });
      expect(await said(() => unknown.target.adopt(payload(), 'N'))).toContain('was not allowed');
      expect(unknown.log).toStrictEqual(['confirm /syn/pc']);
      const allowed = rig({ known: [] });
      await allowed.target.adopt(payload(), 'N');
      expect(allowed.log[0]).toBe('confirm /syn/pc');
      const known = rig();
      await known.target.adopt(payload(), 'N');
      expect(known.log.some((line) => line.startsWith('confirm'))).toBe(false);
    });

    await it('treats a relative folder as one that is not here', async () => {
      const r = rig({ folders: ['.', '/syn/phone'], choose: '/syn/phone' });
      await r.target.adopt(payload({ cwd: '.' }), 'N');
      expect(r.log).toContain('choose .');
      expect(r.log).toContain('put ses_1 /syn/phone');
      const none = rig({ folders: ['.'] });
      expect(await said(() => none.target.adopt(payload({ cwd: '.' }), 'N'))).toContain(
        'is not on this device',
      );
    });

    await it('waits for the agent to start, and takes everything back when that throws later', async () => {
      const r = rig();
      await r.target.adopt(payload(), 'N');
      expect(r.log[r.log.length - 1]).toBe('start ses_1 N');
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

    await it('does not replace a moved record that went to another device', async () => {
      const away = withMovedTo(newSession({ id: 'ses_1', agent: 'pi', cwd: '/syn/pc', title: 'T', at: AT }), {
        device: 'dev_other',
        name: 'Other',
        at: AT,
      });
      const { target, log } = rig({ existing: away });
      expect(await said(() => target.adopt(payload(), 'N'))).toContain('already has a session');
      expect(log.length).toBe(0);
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
