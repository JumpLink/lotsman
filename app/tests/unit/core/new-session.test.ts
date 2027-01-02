/**
 * The new-session value (ADR 0021 stage 1): the memory New chat keeps, the defaults the card starts on,
 * the validation a `lotsman_session_start` argument will go through, and the card's rows. Synthetic
 * agents, paths and model ids only.
 */
import { describe, expect, it } from '@gjsify/unit';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  composerMenu,
  composerSettings,
  configRowInput,
  defaultAgentIndex,
  defaultNewSessionSpec,
  folderName,
  newChatCard,
  NO_MCP_TOGGLES,
  parseNewSessionMemory,
  rememberedFor,
  rememberNewSession,
  specChoices,
  unofferedWanted,
  validateNewSessionSpec,
  wantedFromChoices,
  type NewChatAgent,
  type SpecContext,
} from '@lotsman/core';

const AGENTS: NewChatAgent[] = [
  { id: 'opencode', source: 'bundled', label: 'OpenCode' },
  { id: 'claude', source: 'host', label: 'Claude Code' },
];

const OPTIONS = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'a',
    options: [
      { value: 'a', name: 'Alpha' },
      { value: 'b', name: 'Beta' },
    ],
  },
  {
    id: 'thinking',
    name: 'Thinking',
    category: 'thought_level',
    type: 'select',
    currentValue: 'low',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
  },
] as unknown as SessionConfigOption[];

const context: SpecContext = {
  agents: AGENTS,
  defaultMode: 'manual',
  defaultCwd: '/synthetic/home',
  exists: (path) => path.startsWith('/synthetic/'),
};

export default async () => {
  await describe('new session — memory', async () => {
    await it('reads nothing as empty and refuses unknown or malformed keys', async () => {
      expect(parseNewSessionMemory(undefined)).toStrictEqual({});
      expect(typeof parseNewSessionMemory({ allow: true })).toBe('string');
      expect(typeof parseNewSessionMemory({ agent: { id: 'x', source: 'elsewhere' } })).toBe('string');
      expect(typeof parseNewSessionMemory({ byAgent: { claude: { model: 'm', token: 't' } } })).toBe(
        'string',
      );
      expect(typeof parseNewSessionMemory({ byAgent: { claude: { model: '' } } })).toBe('string');
      expect(
        parseNewSessionMemory({
          agent: { id: 'claude', source: 'host' },
          byAgent: { claude: { model: 'b', effort: 'high' } },
        }),
      ).toStrictEqual({
        agent: { id: 'claude', source: 'host' },
        byAgent: { claude: { model: 'b', effort: 'high' } },
      });
    });

    await it('remembers the agent and its own model and effort, per agent', async () => {
      let memory = rememberNewSession(
        {},
        { agent: { id: 'claude', source: 'host' }, model: 'b', mode: 'manual', cwd: '/synthetic/p' },
      );
      memory = rememberNewSession(memory, {
        agent: { id: 'opencode', source: 'bundled' },
        effort: 'high',
        mode: 'auto',
        cwd: '/synthetic/p',
      });
      expect(memory.agent).toStrictEqual({ id: 'opencode', source: 'bundled' });
      expect(rememberedFor(memory, 'claude')).toStrictEqual({ model: 'b' });
      expect(rememberedFor(memory, 'opencode')).toStrictEqual({ effort: 'high' });
      // The mode and the folder have settings of their own; the memory is no grant.
      expect(JSON.stringify(memory).includes('auto')).toBe(false);
      // A start on the agent's own defaults forgets an earlier pick.
      memory = rememberNewSession(memory, {
        agent: { id: 'claude', source: 'host' },
        mode: 'manual',
        cwd: '/synthetic/p',
      });
      expect(rememberedFor(memory, 'claude')).toStrictEqual({});
    });

    await it('starts on the remembered agent while it is offered, else the default', async () => {
      expect(defaultAgentIndex(AGENTS, {})).toBe(0);
      expect(defaultAgentIndex(AGENTS, { agent: { id: 'claude', source: 'host' } })).toBe(1);
      // The other copy of the same launcher is still the person's choice.
      expect(defaultAgentIndex(AGENTS, { agent: { id: 'claude', source: 'bundled' } })).toBe(1);
      expect(defaultAgentIndex(AGENTS, { agent: { id: 'gone', source: 'host' } })).toBe(0);
      expect(
        defaultNewSessionSpec({
          agents: AGENTS,
          memory: { agent: { id: 'claude', source: 'host' }, byAgent: { claude: { model: 'b' } } },
          mode: 'auto',
          cwd: '/synthetic/p',
        }),
      ).toStrictEqual({
        agent: { id: 'claude', source: 'host' },
        model: 'b',
        mode: 'auto',
        cwd: '/synthetic/p',
      });
      expect(defaultNewSessionSpec({ agents: [], memory: {}, mode: 'manual', cwd: '/synthetic/p' })).toBe(
        null,
      );
    });
  });

  await describe('new session — validation', async () => {
    await it('completes a minimal spec with the defaults', async () => {
      const result = validateNewSessionSpec({ agent: 'claude' }, context);
      expect(result).toStrictEqual({
        ok: true,
        spec: { agent: { id: 'claude', source: 'host' }, mode: 'manual', cwd: '/synthetic/home' },
      });
    });

    await it('takes every field it knows', async () => {
      const result = validateNewSessionSpec(
        {
          agent: { id: 'opencode', source: 'bundled' },
          model: 'b',
          effort: 'high',
          mode: 'auto',
          cwd: '/synthetic/p',
          title: ' Fix it ',
        },
        context,
      );
      expect(result.ok && result.spec).toStrictEqual({
        agent: { id: 'opencode', source: 'bundled' },
        model: 'b',
        effort: 'high',
        mode: 'auto',
        cwd: '/synthetic/p',
        title: 'Fix it',
      });
    });

    await it('switches MCP servers on or off from their defaults, only ones that exist (ADR 0052)', async () => {
      const here = {
        ...context,
        mcpServers: [
          { name: 'files', on: true },
          { name: 'web', on: false },
        ],
      };
      const named = (mcp?: object) => {
        const result = validateNewSessionSpec({ agent: 'claude', ...(mcp ? { mcp } : {}) }, here);
        return result.ok ? (result.spec.mcp ?? null) : result.problems.join();
      };
      expect(named({ web: true })).toStrictEqual(['files', 'web']);
      expect(named({ files: false })).toStrictEqual([]);
      expect(named({ web: false })).toStrictEqual(['files']);
      // Not a word about servers: the ones on by default, which the chat knows itself.
      expect(named()).toBe(null);
      expect(named({ mail: true })).toBe('there is no MCP server "mail" here (there are: files, web)');
      expect(validateNewSessionSpec({ agent: 'claude', mcp: { web: ['search'] } }, here).ok).toBe(false);
      expect(validateNewSessionSpec({ agent: 'claude', mcp: { web: false } }, context).ok).toBe(false);
    });

    await it('takes a worktree as a yes or with a branch and a start, and never what only Lotsman sets', async () => {
      const wish = (worktree: unknown, more: object = { cwd: '/synthetic/p' }) => {
        const result = validateNewSessionSpec({ agent: 'claude', worktree, ...more }, context);
        return result.ok ? (result.spec.worktree ?? null) : result.problems.join();
      };
      expect(wish(true)).toStrictEqual({ branch: null });
      expect(wish({})).toStrictEqual({ branch: null });
      expect(wish({ branch: 'feat/x', from: 'origin/main' })).toStrictEqual({
        branch: 'feat/x',
        from: 'origin/main',
      });
      expect(wish({ from: 'HEAD' })).toStrictEqual({ branch: null, from: 'HEAD' });
      for (const none of [false, undefined]) expect(wish(none)).toBe(null);
      // Which repository is never guessed.
      expect(wish(true, {})).toContain('needs "cwd"');
      expect(wish({ branch: 'a b' })).toContain('worktree.branch');
      for (const from of ['HEAD@{1}', ':/first', 'a..b', '-x', 'a^', 7])
        expect(wish({ from })).toContain('worktree.from');
      expect(wish({ common: '/elsewhere/.git' })).toContain('unknown field "worktree.common"');
      for (const field of ['setup', 'command', 'include'])
        expect(wish({ [field]: 'x' })).toContain(`unknown field "worktree.${field}"`);
      expect(wish('yes')).toContain('must be true');
    });

    await it('refuses what it does not know rather than falling back', async () => {
      const bad = validateNewSessionSpec(
        { agent: 'cursor', mode: 'yolo', cwd: 'relative', model: 3, allow: ['all'] },
        context,
      );
      expect(bad.ok).toBe(false);
      if (bad.ok) return;
      expect(bad.problems.length).toBe(5);
      expect(bad.problems.some((problem) => problem.includes('"allow"'))).toBe(true);
      expect(bad.problems.some((problem) => problem.includes('opencode, claude'))).toBe(true);
      const missing = validateNewSessionSpec({ agent: 'claude', cwd: '/elsewhere' }, context);
      expect(missing.ok).toBe(false);
      // The right launcher from the wrong copy is not available either.
      expect(validateNewSessionSpec({ agent: { id: 'claude', source: 'bundled' } }, context).ok).toBe(false);
      expect(validateNewSessionSpec(null, context).ok).toBe(false);
    });
  });

  await describe('new session — against the agent’s options', async () => {
    await it('finds the model and effort by category, whatever the agent calls the control', async () => {
      expect([...specChoices(OPTIONS, { model: 'b', effort: 'high' })]).toStrictEqual([
        ['model', 'b'],
        ['thinking', 'high'],
      ]);
      expect(specChoices(null, { model: 'b' }).size).toBe(0);
    });

    await it('names every wish the agent does not offer', async () => {
      expect(unofferedWanted(OPTIONS, { model: 'b' })).toStrictEqual([]);
      expect(unofferedWanted(OPTIONS, { model: 'z', effort: 'high' })).toStrictEqual([
        { field: 'model', value: 'z' },
      ]);
      expect(unofferedWanted([], { effort: 'high' })).toStrictEqual([{ field: 'effort', value: 'high' }]);
    });

    await it('reads a pick by control id back as a wish', async () => {
      const picks = new Map<string, string | boolean>([
        ['thinking', 'high'],
        ['other', true],
      ]);
      expect(wantedFromChoices(OPTIONS, picks, { model: 'b' })).toStrictEqual({ model: 'b', effort: 'high' });
    });
  });

  await describe('new session — the card', async () => {
    const settings = (options: SessionConfigOption[] | null) =>
      composerSettings(composerMenu(configRowInput({ options }), NO_MCP_TOGGLES), 'manual');

    await it('lists the folder, then the composer’s rows, and reads as one sentence', async () => {
      const card = newChatCard({ settings: settings(OPTIONS), agentLabel: 'Claude Code', folder: '~/p' });
      expect(card.rows.map((row) => (row.kind === 'page' ? row.page : row.kind))).toStrictEqual([
        'folder',
        'model',
        'effort',
        'mode',
      ]);
      expect(card.summary.startsWith('Claude Code, Alpha, ')).toBe(true);
      expect(card.summary.endsWith('~/p')).toBe(true);
    });

    await it('names the folder by its last part', async () => {
      const names = ['~/p/deep', '/opt/x/', '~', '/'].map(folderName);
      expect(names).toStrictEqual(['deep', 'x', 'Home folder', '/']);
    });

    await it('says quietly that the folder may not last', async () => {
      const card = (lasts: 'temporary' | 'worktree' | null) =>
        newChatCard({
          settings: settings(OPTIONS),
          agentLabel: 'Claude Code',
          folder: '~/p',
          shortLived: lasts,
        });
      const value = (lasts: 'temporary' | 'worktree' | null) =>
        card(lasts).rows.flatMap((row) => (row.kind === 'folder' ? [row.value] : []))[0]!;
      expect(value(null)).toBe('~/p');
      expect(value('temporary').startsWith('~/p\n')).toBe(true);
      expect(value('worktree').includes('worktree')).toBe(true);
    });

    await it('says when the agent has never answered, instead of an empty model row', async () => {
      const held = newChatCard({ settings: settings(null), agentLabel: 'OpenCode', folder: null });
      expect(held.rows.some((row) => row.kind === 'folder')).toBe(false);
      expect(held.summary).not.toContain('in ');
      const card = newChatCard({ settings: settings(null), agentLabel: 'OpenCode', folder: '/synthetic' });
      expect(card.rows.map((row) => (row.kind === 'page' ? row.page : row.kind))).toStrictEqual([
        'folder',
        'pending',
        'mode',
      ]);
    });
  });
};
