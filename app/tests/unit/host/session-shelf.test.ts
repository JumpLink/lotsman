/** Archiving and deleting in the process that holds the sessions (ADR 0055). Synthetic only. */

import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp';
import {
  LinkCaller,
  OPENCODE_COMMAND,
  SessionShelf,
  agentCopies,
  callShelf,
  connectLink,
  listenLink,
  mayCall,
  parseArchived,
  parseDeleteAnswers,
  parseDeleted,
  serveHostLink,
  type AgedNews,
  type AgentCopies,
  type AgentCopiesPorts,
  type FolderAtStake,
  type Principal,
  type ShelfFolders,
} from '@lotsman/core';
import {
  archivedIds,
  createSessionStore,
  isFavourite,
  newSession,
  withParent,
  withTouched,
  type SessionHead,
  type TranscriptEntry,
} from '@lotsman/session';

import { FixtureAgent } from '../../support/fixture-agent.ts';
import { CHILD, ROOT, host } from '../../support/subagent-host.ts';

const AT = '2026-12-01T10:00:00.000Z';
const NOW = '2026-12-20T10:00:00.000Z';
const PROMPT: TranscriptEntry = { kind: 'user', text: 'go on', at: NOW, prompt: true };

/** A shelf over a store in a directory of its own, with nothing live unless `live` says so. */
async function withShelf(
  run: (h: {
    readonly shelf: SessionShelf;
    readonly store: ReturnType<typeof createSessionStore>;
    readonly order: string[];
    readonly forgotten: string[];
    readonly add: (id: string, parent?: string) => void;
    readonly archived: () => string[];
  }) => Promise<void>,
  more: {
    readonly asks?: (id: string) => boolean;
    readonly agents?: Partial<AgentCopies>;
    readonly folders?: ShelfFolders;
    readonly aged?: AgedNews;
  } = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-shelf-'));
  const store = createSessionStore(join(dir, 'sessions.json'));
  const order: string[] = [];
  const forgotten: string[] = [];
  const shelf = new SessionShelf({
    service: {
      find: () => undefined,
      end: async (id) => (order.push(`end ${id}`), false),
      restIdle: async (id) => (order.push(`rest ${id}`), 0),
    },
    store,
    flush: () => undefined,
    mine: (record) => record.principal === 'local',
    ...(more.asks ? { asks: more.asks } : {}),
    agents: {
      deletes: async () => true,
      remove: async (records) => {
        for (const { id } of records) order.push(`agent ${id} ${store.get(id) ? 'listed' : 'gone'}`);
        return new Map();
      },
      ...more.agents,
    },
    forget: (ids) => (forgotten.push(...ids), []),
    ...(more.folders ? { folders: more.folders } : {}),
    ...(more.aged ? { aged: more.aged } : {}),
    now: () => NOW,
  });
  try {
    await run({
      shelf,
      store,
      order,
      forgotten,
      add: (id, parent) => {
        const record = newSession({ id, agent: 'opencode', cwd: '/fixture', at: AT });
        store.create(parent === undefined ? record : withParent(record, parent));
      },
      archived: () => [...archivedIds(store.heads())].sort(),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const STAKE: FolderAtStake = { what: 'saved', commits: 1, files: 2 };

/** Worktrees that write down what they are asked for. */
function shelfFolders(stake: () => FolderAtStake | null = () => STAKE) {
  const log: unknown[] = [];
  const folders: ShelfFolders = {
    changes: 0,
    about: () => ({ what: 'saved' }),
    answer: async (id, key, remove) => (log.push([id, key, remove]), { what: remove ? 'saved' : 'kept' }),
    atStake: async () => stake(),
    forget: (gone, told) => void log.push([...gone].map((id) => [id, told(id)])),
  };
  return { folders, log };
}

export default async () => {
  await describe('session shelf — archiving', async () => {
    await it('puts a session away with what it started, and undo brings back exactly that', async () => {
      await withShelf(async ({ shelf, store, add, archived, order }) => {
        add('top');
        add('mid', 'top');
        add('low', 'mid');
        add('other');
        expect(shelf.archive(['low']).done).toStrictEqual(['low']);
        expect(shelf.archive(['top', 'low', 'nobody'])).toStrictEqual({ done: ['top'], busy: [] });
        expect(archived()).toStrictEqual(['low', 'mid', 'top']);
        expect(store.get('top')?.updatedAt).toBe(AT);
        expect(order).toStrictEqual(['rest low', 'rest top', 'rest mid', 'rest low']);
        shelf.unarchive(['top']);
        expect(archived()).toStrictEqual(['low']);
      });
    });

    await it('counts what changed, so that a window knows when to look again', async () => {
      await withShelf(async ({ shelf, store, add, archived }) => {
        add('a');
        shelf.archive(['nobody']);
        expect(await callShelf(shelf, { kind: 'person' }, 'shelf.changes', {})).toBe(0);
        shelf.archive(['a']);
        shelf.unarchive(['a']);
        expect(shelf.changes).toBe(2);
        shelf.archive(['a']);
        store.append('a', [PROMPT]);
        expect(archived()).toStrictEqual([]);
        expect(shelf.changes).toBe(4);
        await shelf.delete(['a'], false);
        expect(shelf.changes).toBe(5);
      });
    });

    await it('brings back what a session hangs under, or it would stay hidden', async () => {
      await withShelf(async ({ shelf, add, archived }) => {
        add('top');
        add('low', 'top');
        shelf.archive(['top']);
        expect(shelf.unarchive(['low']).done).toStrictEqual(['top']);
        expect(archived()).toStrictEqual([]);
      });
    });

    await it('leaves a tree in the list while a question in it is open', async () => {
      await withShelf(
        async ({ shelf, add, archived }) => {
          add('top');
          add('low', 'top');
          add('free');
          expect(shelf.archive(['top', 'free'])).toStrictEqual({ done: ['free'], busy: ['top'] });
          expect(archived()).toStrictEqual(['free']);
        },
        { asks: (id) => id === 'low' },
      );
    });
  });

  await describe('session shelf — favourites (ADR 0067)', async () => {
    const PERSON: Principal = { kind: 'person' };
    const starred = (store: ReturnType<typeof createSessionStore>): string =>
      store
        .heads()
        .filter(isFavourite)
        .map(({ id }) => id)
        .join();

    await it('marks what nobody started, once, and leaves its time alone', async () => {
      await withShelf(async ({ shelf, store, add }) => {
        add('top');
        add('low', 'top');
        expect(shelf.favourite(['top', 'low', 'nobody'], true)).toStrictEqual({ done: ['top'], busy: [] });
        expect(shelf.changes).toBe(1);
        expect(store.get('top')?.favouriteAt).toBe(NOW);
        expect(store.get('top')?.updatedAt).toBe(AT);
        expect(shelf.favourite(['top'], true).done).toStrictEqual([]);
        expect(shelf.changes).toBe(1);
        expect(shelf.favourite(['top'], false).done).toStrictEqual(['top']);
        expect(starred(store)).toBe('');
      });
    });

    await it('an archive takes the star and says so, and only an undo brings it back', async () => {
      await withShelf(async ({ shelf, store, add }) => {
        for (const id of ['star', 'plain']) add(id);
        shelf.favourite(['star'], true);
        const outcome = shelf.archive(['star', 'plain']);
        expect(outcome).toStrictEqual({ done: ['star', 'plain'], busy: [], favourites: ['star'] });
        expect(parseArchived(JSON.parse(JSON.stringify(outcome)))).toStrictEqual(outcome);
        expect(shelf.favourite(['star'], true).done).toStrictEqual([]);
        shelf.unarchive(['star', 'plain']);
        expect(starred(store)).toBe('');
        shelf.favourite(outcome.favourites!, true);
        expect(starred(store)).toBe('star');
        // So does a message: it was put away on purpose.
        shelf.archive(['star']);
        store.append('star', [PROMPT]);
        expect([starred(store), store.get('star')?.archivedAt]).toStrictEqual(['', undefined]);
      });
    });

    await it('no agent sets one, and a device only with the right to change sessions', async () => {
      await withShelf(async ({ shelf, store, add }) => {
        add('a');
        const set = (
          who: Principal,
          args: Record<string, unknown> = { ids: ['a'], on: true },
        ): Promise<string> =>
          Promise.resolve()
            .then(() => callShelf(shelf, who, 'favourite', args))
            .then(
              () => starred(store),
              () => 'refused',
            );
        const device = (...rights: ('view' | 'grant' | 'start')[]): Principal => ({
          kind: 'device',
          id: 'd',
          rights,
        });
        const barred: Principal[] = [
          { kind: 'agent', device: 'd', session: 'a', rights: ['view', 'start'] },
          { kind: 'session', id: 'a' },
          device('view'),
        ];
        for (const who of barred) expect(await set(who)).toBe('refused');
        expect(await set(PERSON, { ids: ['a'] })).toBe('refused');
        expect(await set(device('view', 'start'))).toBe('a');
        expect(await set(PERSON, { ids: ['a'], on: false })).toBe('');
      });
    });
  });

  await describe('session shelf — chats that archive themselves (ADR 0067)', async () => {
    const PERSON: Principal = { kind: 'person' };
    const news = (): AgedNews & { told: boolean } => ({
      told: false,
      isTold() {
        return this.told;
      },
      setTold() {
        this.told = true;
      },
    });

    await it('go by the same check, and carry the mark that nobody decided it', async () => {
      await withShelf(
        async ({ shelf, store, add }) => {
          for (const id of ['old', 'asks', 'hand']) add(id);
          expect(shelf.archiveAged(['old', 'asks'])).toStrictEqual({ done: ['old'], busy: ['asks'] });
          expect(store.get('old')?.archivedBy).toBe('age');
          shelf.archive(['hand']);
          expect(store.get('hand')?.archivedBy).toBe(undefined);
          store.append('old', [PROMPT]);
          expect(store.get('old')?.archivedBy).toBe(undefined);
        },
        { asks: (id) => id === 'asks' },
      );
    });

    await it('are told of until the person has read it, and come back in one go', async () => {
      await withShelf(
        async ({ shelf, store, add, archived }) => {
          for (const id of ['a', 'b', 'hand']) add(id);
          shelf.archiveAged(['a', 'b']);
          shelf.archive(['hand']);
          expect(await callShelf(shelf, PERSON, 'aged', {})).toBe(2);
          const undone = parseArchived(await callShelf(shelf, PERSON, 'aged.undo', {}));
          expect([...undone.done].sort()).toStrictEqual(['a', 'b']);
          expect(archived()).toStrictEqual(['hand']);
          // Wanted back: their time begins anew.
          expect(store.get('a')?.touchedAt).toBe(NOW);
          shelf.archiveAged(['a']);
          expect(await callShelf(shelf, PERSON, 'aged', {})).toBe(0);
          await callShelf(shelf, PERSON, 'aged.undo', {});
          expect(archived()).toStrictEqual(['a', 'hand']);
        },
        { aged: news() },
      );
    });

    await it('no device and no agent asks that, and none puts one away as old', async () => {
      await withShelf(
        async ({ shelf, add }) => {
          add('a');
          shelf.archiveAged(['a']);
          const device: Principal = { kind: 'device', id: 'd', rights: ['view', 'grant', 'start'] };
          for (const op of ['aged', 'aged.told', 'aged.undo'] as const) {
            const refused = await Promise.resolve()
              .then(() => callShelf(shelf, device, op, {}))
              .then(
                () => false,
                () => true,
              );
            expect(refused).toBe(true);
          }
          expect(shelf.agedNews()).toBe(1);
        },
        { aged: news() },
      );
    });

    await it('one the person has open is noted, seldom, and only by who may read it', async () => {
      await withShelf(async ({ shelf, store, add }) => {
        for (const id of ['a', 'away']) add(id);
        shelf.archive(['away']);
        const { changes } = shelf;
        const open = async (who: Principal): Promise<string> => {
          try {
            await callShelf(shelf, who, 'opened', { ids: ['a', 'away'] });
            return 'ok';
          } catch {
            return 'refused';
          }
        };
        expect(await open({ kind: 'agent', device: 'd', session: 'a', rights: ['view', 'start'] })).toBe(
          'refused',
        );
        expect(await open({ kind: 'session', id: 'a' })).toBe('refused');
        expect(await open({ kind: 'device', id: 'd', rights: [] })).toBe('refused');
        expect(store.get('a')?.touchedAt).toBe(undefined);
        expect(await open({ kind: 'device', id: 'd', rights: ['view'] })).toBe('ok');
        expect(store.get('a')?.touchedAt).toBe(NOW);
        expect(store.get('a')?.updatedAt).toBe(AT);
        expect(store.get('away')?.touchedAt).toBe(undefined);
        // No list shows it, so none has to look again.
        expect(shelf.changes).toBe(changes);
        const soon = new Date(Date.parse(NOW) - 5 * 60_000).toISOString();
        store.updateHead('a', (record) => withTouched(record, soon));
        await open(PERSON);
        expect(store.get('a')?.touchedAt).toBe(soon);
      });
    });
  });

  await describe('session shelf — deleting', async () => {
    await it('ends the agent, deletes there, then here, then everything else', async () => {
      await withShelf(async ({ shelf, store, add, order, forgotten }) => {
        add('a');
        add('b');
        const outcome = await shelf.delete(['a'], false);
        expect(outcome).toStrictEqual({ done: ['a'], busy: [], kept: [], left: [] });
        expect(order.slice(0, 2)).toStrictEqual(['end a', 'agent a listed']);
        expect(forgotten).toStrictEqual(['a']);
        expect(store.all().map(({ id }) => id)).toStrictEqual(['b']);
        // A late write finds no record, and makes none.
        expect(store.appendMany(new Map([['a', [PROMPT]]])).missing).toStrictEqual(['a']);
        expect(store.get('a')).toBe(undefined);
      });
    });

    await it('keeps what it started, archived when it was, and deletes it when named too', async () => {
      await withShelf(async ({ shelf, store, add, archived }) => {
        add('top');
        add('kept', 'top');
        add('under', 'kept');
        add('named', 'top');
        shelf.archive(['top']);
        expect((await shelf.delete(['top', 'named'], false)).done.length).toBe(2);
        expect(store.get('kept')?.parent).toBe(undefined);
        expect(store.get('under')?.parent).toBe('kept');
        expect(archived()).toStrictEqual(['kept', 'under']);
      });
    });

    await it('says which copies the agent kept, and why', async () => {
      await withShelf(
        async ({ shelf, store, add }) => {
          add('a');
          expect((await shelf.delete(['a'], false)).kept).toStrictEqual([
            { id: 'a', agent: 'opencode', why: 'no such call' },
          ]);
          expect(store.get('a')).toBe(undefined);
        },
        { agents: { remove: async () => new Map([['a', 'no such call']]) } },
      );
    });

    await it('refuses to open a session while it goes', async () => {
      let during: () => void = () => undefined;
      await withShelf(async ({ shelf, add }) => {
        add('a');
        during = () => shelf.assertThere('a');
        let refused = '';
        const watched = { ...shelf };
        void watched;
        const going = shelf.delete(['a'], false);
        try {
          during();
        } catch (error) {
          refused = (error as Error).message;
        }
        await going;
        expect(refused).toBe('this session is being deleted');
        during();
      }, {});
    });
  });

  await describe('session shelf — on a live host', async () => {
    await it('a session that works is not archived, and only deleted when it may be stopped', async () => {
      const h = await host();
      await h.start();
      const shelf = new SessionShelf({
        service: h.service,
        store: h.store,
        flush: () => undefined,
        agents: { deletes: async () => null, remove: async () => new Map() },
        forget: () => [],
      });
      expect(shelf.archive([ROOT])).toStrictEqual({ done: [], busy: [ROOT] });
      expect((await shelf.delete([ROOT], false)).busy).toStrictEqual([ROOT]);
      expect(h.store.get(ROOT) !== undefined).toBe(true);

      const outcome = await shelf.delete([ROOT], true);
      expect(outcome.done).toStrictEqual([ROOT]);
      expect(h.service.find(ROOT)).toBe(undefined);
      // The subagent it ran went with it, and nothing its agent still says makes a new record.
      await h.says('A late word.').catch(() => undefined);
      expect([h.store.get(ROOT), h.store.get(CHILD)]).toStrictEqual([undefined, undefined]);
      await h.close();
    });
  });

  await describe('session shelf — the worktrees of its sessions (ADR 0060)', async () => {
    const PERSON: Principal = { kind: 'person' };

    await it('a delete takes one along only when its question said so', async () => {
      const { folders, log } = shelfFolders();
      await withShelf(
        async ({ shelf, add }) => {
          for (const id of ['told', 'unasked', 'older']) add(id);
          const [answer] = parseDeleteAnswers(
            await callShelf(shelf, PERSON, 'delete.ask', { ids: ['told'] }),
          );
          expect(answer?.folder).toStrictEqual(STAKE);
          await callShelf(shelf, PERSON, 'delete', { ids: ['told'], folders: true });
          await callShelf(shelf, PERSON, 'delete', { ids: ['unasked'], folders: true });
          // A window from before there was the sentence asks too, but its person has not read it.
          await callShelf(shelf, PERSON, 'delete.ask', { ids: ['older'] });
          await callShelf(shelf, PERSON, 'delete', { ids: ['older'] });
          expect(log).toStrictEqual([[['told', STAKE]], [['unasked', null]], [['older', null]]]);
        },
        { folders },
      );
    });

    await it('what cannot be looked at is not promised, and a failure there undoes no delete', async () => {
      const { folders } = shelfFolders(() => {
        throw new Error('no git here');
      });
      const failing: ShelfFolders = {
        ...folders,
        forget: () => {
          throw new Error('/state/note.json');
        },
      };
      await withShelf(
        async ({ shelf, add, store }) => {
          add('a');
          const [answer] = await shelf.ask(['a']);
          expect([answer?.id, answer?.folder]).toStrictEqual(['a', undefined]);
          expect(await shelf.delete(['a'], false, true)).toStrictEqual({
            done: ['a'],
            busy: [],
            kept: [],
            left: ['/state/note.json'],
          });
          expect(store.get('a')).toBe(undefined);
        },
        { folders: failing },
      );
    });

    await it('the answer about ignored files needs the right to delete, and names the files', async () => {
      const { folders, log } = shelfFolders();
      const device = (...rights: ('view' | 'start')[]): Principal => ({ kind: 'device', id: 'd', rights });
      await withShelf(
        async ({ shelf, add }) => {
          add('a');
          const answer = (who: Principal, more: Record<string, unknown> = {}): Promise<unknown> =>
            callShelf(shelf, who, 'archive.folder.answer', {
              ids: ['a'],
              key: 'k',
              remove: true,
              ...more,
            }).catch(() => 'refused');
          for (const who of [
            device('view'),
            { kind: 'session', id: 'ses_x' },
            { kind: 'agent', device: 'd', session: 'ses_x', rights: ['view', 'start'] },
          ] as const)
            expect(await answer(who)).toBe('refused');
          expect(await answer(PERSON, { key: undefined })).toBe('refused');
          expect(await answer(PERSON, { remove: 'yes' })).toBe('refused');
          expect(await answer(PERSON, { ids: ['nobody'] })).toBe(null);
          expect(log).toStrictEqual([]);
          expect(await answer(device('view', 'start'))).toStrictEqual({ what: 'saved' });
          expect(await answer(PERSON, { remove: false })).toStrictEqual({ what: 'kept' });
          expect(log).toStrictEqual([
            ['a', 'k', true],
            ['a', 'k', false],
          ]);
          expect(await callShelf(shelf, PERSON, 'archive.folder', { ids: ['a'] })).toStrictEqual({
            what: 'saved',
          });
          expect(await callShelf(shelf, PERSON, 'archive.folder', { ids: ['nobody'] })).toBe(null);
        },
        { folders },
      );
    });
  });

  await describe('session shelf — who may', async () => {
    const served = async (
      principal: Principal,
      call: (caller: LinkCaller) => Promise<void>,
    ): Promise<void> => {
      const h = await host();
      const shelf = new SessionShelf({
        service: h.service,
        store: h.store,
        flush: () => undefined,
        agents: { deletes: async () => false, remove: async () => new Map([[ROOT, 'no']]) },
        forget: () => [],
      });
      const server = await listenLink((link) =>
        serveHostLink(link, {
          service: h.service,
          optionsFor: () => ({ command: OPENCODE_COMMAND }),
          principal: () => principal,
          shelf,
        }),
      );
      const caller = new LinkCaller(await connectLink(server.address));
      try {
        await call(caller);
      } finally {
        caller.link.close();
        await server.close();
        await h.close();
      }
    };
    const refusalOf = (promise: Promise<unknown>): Promise<string> =>
      promise.then(
        () => '',
        (error: Error) => error.message,
      );

    await it('a device with start does all of it over the link', async () => {
      await served({ kind: 'device', id: 'dev_fixture', rights: ['view', 'start'] }, async (caller) => {
        const ids = [ROOT];
        await caller.call('opened', { ids });
        expect(parseArchived(await caller.call('favourite', { ids, on: true })).done).toStrictEqual(ids);
        expect(parseArchived(await caller.call('archive', { ids })).favourites).toStrictEqual(ids);
        expect(parseArchived(await caller.call('unarchive', { ids })).done).toStrictEqual(ids);
        expect(parseArchived(await caller.call('archive', { ids })).done).toStrictEqual(ids);
        expect(parseArchived(await caller.call('unarchive', { ids })).done).toStrictEqual(ids);
        expect(parseDeleteAnswers(await caller.call('delete.ask', { ids }))).toStrictEqual([
          { id: ROOT, agent: 'opencode', agentDeletes: false },
        ]);
        expect(parseDeleted(await caller.call('delete', { ids }))).toStrictEqual({
          done: ids,
          busy: [],
          kept: [{ id: ROOT, agent: 'opencode', why: 'no' }],
          left: [],
        });
      });
    });

    await it('a device that may only look, and every agent, are refused', async () => {
      await served({ kind: 'device', id: 'dev_fixture', rights: ['view'] }, async (caller) => {
        for (const op of ['archive', 'unarchive', 'favourite', 'delete.ask', 'delete'])
          expect(await refusalOf(caller.call(op, { ids: [ROOT], on: true }))).toBe(
            'this device may not drive sessions here',
          );
        // That a person has it open there it may say.
        expect(await refusalOf(caller.call('opened', { ids: [ROOT] }))).toBe('');
      });
      const agents: Principal[] = [
        { kind: 'session', id: 'ses_fixture_asker' },
        { kind: 'agent', device: 'dev_fixture', session: 'ses_there', rights: ['view', 'start'] },
      ];
      for (const agent of agents)
        for (const op of ['archive', 'delete'] as const) expect(mayCall(agent, op).ok).toBe(false);
    });
  });

  await describe('the agents’ own copies', async () => {
    const record = (id: string, agent = 'opencode'): SessionHead =>
      newSession({ id, agent, cwd: '/fixture', at: AT });
    const portsOf = (agents: FixtureAgent[], capable: boolean): AgentCopiesPorts => ({
      resolve: ({ id, account }) =>
        id === 'opencode'
          ? {
              agent: {
                command: { ...OPENCODE_COMMAND, ...(account ? { account } : {}) },
                source: 'host',
                version: null,
                isolation: null,
              },
            }
          : { problem: `no ${id} here` },
      open: async (options) => {
        const agent = new FixtureAgent({
          capabilities: { loadSession: true, sessionCapabilities: capable ? { delete: {} } : {} },
        });
        agents.push(agent);
        // What the real `openAgent` does with these options: nothing here may announce an AIR client.
        expect(options.airExtensions).toBe(undefined);
        const client = new AcpClient({ transport: agent.transport, gate: options.gate });
        options.onSpawn?.(() => client.close());
        await client.initialize();
        return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
      },
    });

    await it('go in one go per agent, and the agent is asked once what it can', async () => {
      const agents: FixtureAgent[] = [];
      const copies = agentCopies(portsOf(agents, true));
      expect(await copies.deletes(record('a'))).toBe(true);
      expect(await copies.deletes(record('b'))).toBe(true);
      expect(agents.length).toBe(1);
      expect((await copies.remove([record('a'), record('b')])).size).toBe(0);
      expect(agents.length).toBe(2);
      expect(agents[1]!.deletedSessions).toStrictEqual(['a', 'b']);
    });

    await it('go at the account that holds the session, each asked on its own', async () => {
      const agents: FixtureAgent[] = [];
      const asked: string[] = [];
      const ports = portsOf(agents, true);
      const copies = agentCopies({
        ...ports,
        resolve: (agent) => {
          asked.push(agent.account ?? 'own');
          return ports.resolve(agent);
        },
      });
      const work = { ...record('b'), agentAccount: 'work' };
      await copies.remove([record('a'), work]);
      expect(asked.sort()).toStrictEqual(['own', 'work']);
      expect(agents.map((agent) => agent.deletedSessions.join()).sort()).toStrictEqual(['a', 'b']);
    });

    await it('go at every account that has a file of the session', async () => {
      const agents: FixtureAgent[] = [];
      const asked: string[] = [];
      const ports = portsOf(agents, true);
      const copies = agentCopies({
        ...ports,
        resolve: (agent) => {
          asked.push(agent.account ?? 'own');
          return ports.resolve(agent);
        },
        alsoOn: ({ id, agent }) => (id === 'b' ? [{ id: agent, source: 'host' }] : []),
      });
      const moved = { ...record('b'), agentAccount: 'work' };
      expect((await copies.remove([record('a'), moved])).size).toBe(0);
      expect(asked.sort()).toStrictEqual(['own', 'work']);
      expect(agents.map((agent) => agent.deletedSessions.join()).sort()).toStrictEqual(['a,b', 'b']);
    });

    await it('stay where the agent cannot delete or is not here, with the reason', async () => {
      const copies = agentCopies(portsOf([], false));
      expect(await copies.deletes(record('a'))).toBe(false);
      expect(await copies.deletes(record('a', 'gone'))).toBe(null);
      const kept = await copies.remove([record('a'), record('c', 'gone')]);
      expect(kept.get('c')).toBe('it is not installed here');
      expect(kept.get('a')?.includes('session/delete')).toBe(true);
    });
  });
};
