/** Agents, models and the other preferences on their way to another device (ADR 0070): what fits, and what never comes in passing. */
import { describe, expect, it } from '@gjsify/unit';

import { fitAgents, mergeMemory, type AgentsHere } from '../../../src/core/copied-agents.ts';
import type { CopyCard, CopyYes } from '../../../src/core/settings-copy-desk.ts';
import { changesOf, inGroup, raisesIn, readOffer, travels } from '../../../src/core/settings-copy.ts';
import type { Settings } from '../../../src/core/settings.ts';
import { outcomeOf, withPair, type Setup } from '../../support/copy-device.ts';

const BASE: Settings = { version: 1, agent: null };
const copied = { state: 'copied', missing: [] };
const yesTo =
  (raises: CopyYes['raises']) =>
  (_card: CopyCard): CopyYes => ({ raises, servers: [], replaceKeys: [] });

/** `claude` with two models, and `opencode`, which never ran here. */
const HERE: AgentsHere = {
  find: (id) => (id === 'claude' || id === 'opencode' ? { id, source: 'bundled' } : null),
  offers: (id, model) => id === 'opencode' || model === 'large' || model === 'small',
};

export default async () => {
  await describe('copied agents: what this device has', async () => {
    await it('takes the agents and models that are here, as they are installed here', async () => {
      const { settings, notHere } = fitAgents(
        {
          agent: { id: 'claude', source: 'host' },
          newChat: {
            agent: { id: 'claude', source: 'host' },
            byAgent: {
              claude: { model: 'large', effort: 'high' },
              opencode: { model: 'some/model' },
              other: { model: 'x' },
            },
          },
          contextLimits: { claude: 200_000, other: 100_000 },
          agentMcp: { other: false },
          naming: { agent: 'claude', model: 'small' },
        },
        HERE,
      );
      expect(settings).toStrictEqual({
        agent: { id: 'claude', source: 'bundled' },
        newChat: {
          agent: { id: 'claude', source: 'bundled' },
          byAgent: { claude: { model: 'large', effort: 'high' }, opencode: { model: 'some/model' } },
        },
        naming: { agent: 'claude', model: 'small' },
        contextLimits: { claude: 200_000 },
      });
      expect(notHere).toStrictEqual(['other']);
    });

    await it('leaves out a model that is not offered, with its effort, and names it', async () => {
      const { settings, notHere } = fitAgents(
        {
          newChat: { byAgent: { claude: { model: 'huge', effort: 'high' } } },
          naming: { agent: 'claude', model: 'tiny' },
          memoryAgent: { start: 'auto', agent: 'gone' },
          readAloud: true,
        } as Partial<Settings>,
        HERE,
      );
      expect(settings as object).toStrictEqual({ readAloud: true });
      expect(notHere.map((name) => name.split(': ').at(-1))).toStrictEqual(['huge', 'tiny', 'gone']);
      expect(fitAgents({ naming: { agent: 'off' } }, HERE).settings).toStrictEqual({
        naming: { agent: 'off' },
      });
    });

    await it('keeps what was chosen here for other agents, and the account of this device', async () => {
      const current = {
        agent: { id: 'claude', source: 'host', account: 'work' },
        byAgent: { opencode: { model: 'mine' } },
      } as const;
      expect(
        mergeMemory(current, {
          agent: { id: 'claude', source: 'host' },
          byAgent: { claude: { model: 'large' } },
        }),
      ).toStrictEqual({
        agent: current.agent,
        byAgent: { opencode: { model: 'mine' }, claude: { model: 'large' } },
      });
    });
  });

  await describe('copied preferences: what travels', async () => {
    await it('no account, no folder, nothing of the main session', async () => {
      const all: Settings = {
        ...BASE,
        newChat: { agent: { id: 'claude', source: 'host', account: 'work' } },
        agentAccounts: { claude: { work: { name: 'Work' } } } as never,
        lastCwd: '/synthetic/a',
        startFolder: '/synthetic/b',
        folderSetup: { '/synthetic/c': 'true' },
        mainSession: { default: { roots: ['/synthetic'] } },
        autoArchiveDays: 30,
      };
      expect(travels(all)).toStrictEqual({
        newChat: { agent: { id: 'claude', source: 'host' } },
        autoArchiveDays: 30,
      });
    });

    await it('reads lists and nested values, and takes an account out that was sent anyway', async () => {
      const read = (settings: object) => readOffer({ ticket: 'a'.repeat(32), settings });
      const sent = {
        channel: { desktop: { mode: 'dialog' }, active: ['desktop'] },
        newChat: {
          agent: { id: 'claude', source: 'host', account: 'work' },
          byAgent: { claude: { model: 'm' } },
        },
      };
      expect(read(sent)?.settings).toStrictEqual({
        ...sent,
        newChat: { ...sent.newChat, agent: { id: 'claude', source: 'host' } },
      });
      expect(read({ autoArchiveDays: 5, sessionTools: 'every', agentUpdates: 1 })?.leftOut).toStrictEqual([
        'autoArchiveDays',
        'sessionTools',
        'agentUpdates',
      ]);
    });

    await it('Auto is no part of its group', async () => {
      const settings = travels({
        ...BASE,
        permissionMode: 'auto',
        autoAfterRestart: true,
        sessionTools: 'main',
      });
      expect(inGroup(settings, 'other')).toStrictEqual({ sessionTools: 'main' });
      expect(raisesIn(settings)).toStrictEqual({ permissionMode: 'auto', autoAfterRestart: true });
      expect(raisesIn({ permissionMode: 'manual' })).toStrictEqual({});
    });

    await it('every setting says in words what would change', async () => {
      const other: Settings = {
        ...BASE,
        agent: { id: 'claude', source: 'host' },
        newChat: { byAgent: { claude: { model: 'large', effort: 'high' } } },
        naming: { agent: 'claude', model: 'small' },
        memoryAgent: { start: 'auto' },
        contextLimits: { claude: 200_000 },
        agentMcp: { claude: false },
        channel: { desktop: { mode: 'dialog' } },
        autoArchiveDays: 0,
        keepArchivedFolders: true,
        agentUpdates: 'auto',
        ownMcp: false,
        sessionTools: 'off',
        agentCalls: { open: false },
        permissionMode: 'auto',
        autoAfterRestart: true,
      };
      const changes = changesOf(BASE, travels(other));
      expect(changes.length).toBe(15);
      for (const { title, from, to } of changes)
        expect([title, from, to].every((words) => words.length > 0) && from !== to).toBe(true);
    });
  });

  await describe('copied preferences: between two devices', async () => {
    const pc: Setup = {
      settings: {
        permissionMode: 'auto',
        autoAfterRestart: true,
        autoArchiveDays: 30,
        agent: { id: 'x', source: 'host' },
      },
      keys: {},
    };

    await it('Auto comes only with a yes of its own', async () => {
      await withPair({ pc, phone: { answer: yesTo([]), agents: {} } }, async ({ pc, phone }) => {
        expect(await outcomeOf(pc)).toStrictEqual(copied);
        const [card] = phone.cards;
        expect(card!.raises.map(({ field }) => field)).toStrictEqual(['permissionMode', 'autoAfterRestart']);
        expect(card!.changes.map(({ field }) => field)).toStrictEqual(['autoArchiveDays']);
        expect(card!.notHere).toStrictEqual(['x']);
        expect(phone.settings()).toStrictEqual({ ...BASE, autoArchiveDays: 30 });
      });
      await withPair({ pc, phone: { answer: yesTo(['permissionMode']) } }, async ({ pc, phone }) => {
        await outcomeOf(pc);
        expect(phone.settings().permissionMode).toBe('auto');
        expect(phone.settings().autoAfterRestart).toBe(undefined);
        await phone.host.page.undo();
        expect(phone.settings()).toStrictEqual(BASE);
      });
    });

    await it('names what is missing when nothing of it can be used', async () => {
      const only: Setup = { settings: { agent: { id: 'x', source: 'host' } }, keys: {} };
      await withPair({ pc: only, phone: { agents: {} } }, async ({ pc }) => {
        expect(await outcomeOf(pc)).toStrictEqual({
          sent: false,
          message: 'Nothing of it can be used on Test Phone. It has not got: x.',
        });
      });
    });
  });
};
