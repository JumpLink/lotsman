/** The agent that looks for the cause (ADR 0053): who, when, and what it is told. */
import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  STAGE,
  type MemoryCause,
  type MemoryWatchState,
  type NewSessionSpec,
  type Stage,
} from '@lotsman/core';

import {
  CALM_MS,
  MemoryAgent,
  memorySearchStore,
  parseMemoryAgent,
  parseMemorySearches,
  pickMemoryAgent,
  searchDue,
  searchPrompt,
  type MemoryAgentChoice,
  type MemoryAgentSetting,
  type MemorySearch,
} from '../../../src/core/memory-agent.ts';
import type { MemoryIncident } from '../../../src/core/memory-cause.ts';
import { stagedReport } from '../../../src/core/memory-notice.ts';
import { parseSettings, withMemoryAgent } from '../../../src/core/settings.ts';

const GIB = 1024 ** 3;
const NOW = Date.parse('2026-01-02T12:00:00.000Z');
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const CAUSE: MemoryCause = { kind: 'program', name: 'example-launcher', count: 181, bytes: 21 * GIB };
const SNAPSHOT = stagedReport('cause', [])!.now!;
const incident = (over: Partial<MemoryIncident> = {}): MemoryIncident => ({
  at: ago(1),
  until: ago(0.5),
  stage: STAGE.veryTight,
  idleEnded: 0,
  snapshot: SNAPSHOT,
  ...over,
});
const search = (over: Partial<MemorySearch> = {}): MemorySearch => ({
  at: ago(30),
  incident: ago(31),
  cause: { ...CAUSE, name: 'example-other' },
  byItself: true,
  session: 'example-session',
  ...over,
});
const claude = (models: string[] | null = ['default', 'haiku']): MemoryAgentChoice => ({
  id: 'claude',
  source: 'host',
  label: 'Claude Code',
  options: models && [
    {
      id: 'model',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: models[0]!,
      options: models.map((value) => ({ value, name: value })),
    },
  ],
});
const opencode: MemoryAgentChoice = { id: 'opencode', source: 'host', label: 'OpenCode', options: null };

export default async () => {
  await describe('memory agent — the setting', async () => {
    await it('takes three values, and refuses what it does not know', () => {
      expect(parseMemoryAgent({ start: 'auto', agent: 'claude', model: 'haiku' })).toStrictEqual({
        start: 'auto',
        agent: 'claude',
        model: 'haiku',
      });
      for (const wrong of [
        {},
        { start: 'always' },
        { start: 'off', extra: 1 },
        { start: 'off', agent: '../x' },
        'off',
      ])
        expect(typeof parseMemoryAgent(wrong)).toBe('string');
      const { settings } = parseSettings(
        JSON.stringify({ version: 1, agent: null, memoryAgent: { start: 'off' } }),
      ) as {
        settings: Parameters<typeof withMemoryAgent>[0];
      };
      expect(settings.memoryAgent?.start).toBe('off');
      expect(withMemoryAgent(settings, { start: 'auto' }).memoryAgent?.start).toBe('auto');
    });
  });

  await describe('memory agent — who looks', async () => {
    const pick = (setting: Partial<MemoryAgentSetting>, ...agents: MemoryAgentChoice[]) =>
      pickMemoryAgent({ start: 'offer', ...setting }, agents);

    await it('is one that can be made to ask, on its cheap model', () => {
      const found = pick({}, opencode, claude())!;
      expect([found.agent.id, found.model, found.proven]).toStrictEqual(['claude', 'haiku', true]);
      expect(pick({}, opencode)).toBe(null);
      expect(pick({ agent: 'opencode' }, opencode, claude())).toBe(null);
    });

    await it('is not proven before it answered here, or without the model that is meant', () => {
      expect(pick({}, claude(null))?.proven).toBe(false);
      expect(pick({}, claude(['default', 'opus']))?.proven).toBe(false);
      expect(pick({ model: 'opus' }, claude(['default', 'opus']))?.model).toBe('opus');
    });

    await it('is never a free hosted model', () => {
      expect(pick({ model: 'example/model-free' }, claude(['example/model-free']))).toBe(null);
      expect(pick({ model: 'missing' }, claude(['example/model-free']))).toBe(null);
    });
  });

  await describe('memory agent — when it is due', async () => {
    const due = (incidents: MemoryIncident[], searches: MemorySearch[] = []) =>
      searchDue(incidents, searches, NOW)?.cause ?? null;

    await it('looks at the last time memory ran low, once', () => {
      expect(due([incident()])).toStrictEqual(CAUSE);
      expect(due([incident()], [search({ incident: ago(1), byItself: false })])).toBe(null);
    });

    await it('not when nothing stands out, was measured or is recent', () => {
      const small = {
        ...SNAPSHOT,
        shared: 0,
        sessions: [],
        programs: [{ ...SNAPSHOT.programs[0]!, bytes: GIB }],
      };
      expect(due([incident({ snapshot: small })])).toBe(null);
      expect(due([incident({ snapshot: null })])).toBe(null);
      expect(due([incident({ at: ago(9), until: ago(8) })])).toBe(null);
      expect(due([])).toBe(null);
    });

    await it('twice a day at most, what the person started not counted', () => {
      const today = [search({ at: ago(3) }), search({ at: ago(20) })];
      expect(due([incident()], today)).toBe(null);
      expect(due([incident()], [today[0]!, { ...today[1]!, byItself: false }])).toStrictEqual(CAUSE);
    });

    await it('not again for an explained cause, unless it has grown clearly', () => {
      const explained = (bytes: number) => [search({ cause: { ...CAUSE, bytes } })];
      expect(due([incident()], explained(18 * GIB))).toBe(null);
      expect(due([incident()], explained(14 * GIB))).toStrictEqual(CAUSE);
    });
  });

  await describe('memory agent — starting', async () => {
    const state = (stage: Stage): MemoryWatchState => ({ stage, idleEnded: 0, elsewhere: false });
    const setup = (setting: MemoryAgentSetting = { start: 'auto' }) => {
      const now = { at: NOW, room: true, tight: false };
      const started: { spec: NewSessionSpec; prompt: string }[] = [];
      const searches = memorySearchStore(mkdtempSync(join(tmpdir(), 'lotsman-search-')));
      const agent = new MemoryAgent({
        setting: () => setting,
        agents: () => [claude()],
        incidents: () => [incident()],
        searches,
        report: async () => stagedReport('cause', ['private-session-id'])!,
        leftOvers: async () => [],
        folder: () => '/tmp/example',
        room: () => now.room,
        tooTight: () => now.tight,
        start: async (spec, prompt) => {
          started.push({ spec, prompt });
          return 'new-session';
        },
        log: () => undefined,
        now: () => now.at,
      });
      const follow = async (stage: Stage, after: number): Promise<number> => {
        now.at += after;
        agent.follow(state(stage));
        await new Promise((resolve) => setTimeout(resolve, 5));
        return started.length;
      };
      return { agent, follow, now, searches, started };
    };

    await it('waits until memory was not very tight for a while, and there is room', async () => {
      const h = setup();
      expect(await h.follow(STAGE.fine, 0)).toBe(0);
      expect(await h.follow(STAGE.veryTight, CALM_MS)).toBe(0);
      expect(await h.follow(STAGE.tight, 1000)).toBe(0);
      expect(await h.follow(STAGE.tight, CALM_MS - 1000)).toBe(0);
      h.now.room = false;
      expect(await h.follow(STAGE.tight, 1000)).toBe(0);
      h.now.room = true;
      expect(await h.follow(STAGE.fine, 60_000)).toBe(1);
      expect(await h.follow(STAGE.fine, CALM_MS)).toBe(1);
      expect(h.agent.sessionFor(ago(1))).toBe('new-session');
    });

    await it('starts a supervised session with a title, in Manual, in a folder of its own', async () => {
      const h = setup({ start: 'offer' });
      expect(await h.follow(STAGE.fine, 0)).toBe(0);
      expect(await h.follow(STAGE.fine, CALM_MS)).toBe(0);
      expect(await h.agent.find(null, CAUSE)).toBe('new-session');
      const { spec } = h.started[0]!;
      expect([spec.supervised, spec.mode, spec.model, spec.cwd]).toStrictEqual([
        true,
        'manual',
        'haiku',
        '/tmp/example',
      ]);
      expect((spec.title ?? '') !== '').toBe(true);
      expect(h.searches.read()[0]).toStrictEqual({
        at: new Date(h.now.at).toISOString(),
        incident: null,
        cause: CAUSE,
        byItself: false,
        session: 'new-session',
      });
    });

    await it('never while memory is very tight, and not at all when it is off', async () => {
      const h = setup();
      h.now.tight = true;
      let said = '';
      await h.agent.find(null, CAUSE).catch((error: Error) => (said = error.message));
      expect(said !== '' && h.started.length === 0).toBe(true);
      expect(setup({ start: 'off' }).agent.offered).toBe(false);
    });
  });

  await describe('memory agent — its first message', async () => {
    const text = searchPrompt(stagedReport('cause', ['private-session-id'])!, 169);

    await it('has the report in a marked block, without a session’s id', () => {
      const block = text.slice(text.indexOf('<memory-report>'), text.indexOf('</memory-report>'));
      expect(block).toContain('example-launcher');
      expect(text.split('<memory-report>').length).toBe(2);
      expect(text.includes('private-session-id')).toBe(false);
    });

    await it('asks for the cause and three steps, and points at the button', () => {
      expect(text).toContain('how sure you are');
      expect(text).toContain('at most three steps');
      expect(text).toContain('only names');
      expect(text).toContain('End Left-Over Processes');
      expect(text).toContain('169 processes');
    });
  });

  await describe('memory agent — what is kept', async () => {
    await it('drops what is not a search', () => {
      const good = search();
      expect(
        parseMemorySearches([good, {}, { ...good, at: 'x' }, { ...good, cause: null }, null]),
      ).toStrictEqual([good]);
      expect(parseMemorySearches('x')).toStrictEqual([]);
    });
  });
};
