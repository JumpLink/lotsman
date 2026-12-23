/** What an agent's own files name, never a header or an argument, and the rule that keeps them off (ADR 0052). */

import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CLAUDE_COMMAND,
  claudeFolderMcp,
  claudeMcp,
  mcpHoldOf,
  OPENCODE_COMMAND,
  opencodeMcp,
  ownMcpServers,
  parseJsonc,
  PI_COMMAND,
  piHasExtension,
  serverEntries,
  sessionMeta,
  withMcpHold,
  type McpHold,
} from '@lotsman/core';

import { ownServers } from '../../../../pi-extension/extension.ts';
import {
  mcpHoldFor,
  mcpSwitchesOf,
  recordedNames,
  withDefaultsFrom,
} from '../../../src/core/mcp-switches.ts';

/** Files by path; every other one is missing. */
const disk =
  (files: Record<string, unknown>) =>
  (path: string): string => {
    if (!(path in files)) throw new Error(`ENOENT ${path}`);
    return JSON.stringify(files[path]);
  };
const local = (...names: string[]) => ({
  mcpServers: Object.fromEntries(names.map((name) => [name, { command: 'x' }])),
});
const HOME = '/synthetic/home';

export default async () => {
  await describe('agent-owned MCP servers', async () => {
    await it('reads JSONC with comments and trailing commas, keeping // inside strings', async () => {
      const value = parseJsonc('{\n // c\n "a": "http://x", /* b */ "b": [1,],\n}');
      expect(value).toStrictEqual({ a: 'http://x', b: [1] });
    });

    await it('lists opencode servers by host or program, without headers', async () => {
      const entries = opencodeMcp({
        mcp: {
          docs: { type: 'remote', url: 'https://mcp.example.test/v1', headers: { Authorization: 'SECRET' } },
          tool: { type: 'local', command: ['/usr/bin/tool', '--token', 'SECRET'], enabled: false },
        },
      });
      expect(entries).toStrictEqual([
        { agent: 'opencode', name: 'docs', where: 'mcp.example.test', enabled: true },
        { agent: 'opencode', name: 'tool', where: 'tool', enabled: false },
      ]);
      expect(JSON.stringify(entries).includes('SECRET')).toBe(false);
    });

    await it('lists Claude Code user servers', async () => {
      expect(
        claudeMcp({ mcpServers: { a: { command: 'npx', args: ['x'] }, b: { url: 'https://h.test/m' } } }),
      ).toStrictEqual([
        { agent: 'claude', name: 'a', where: 'npx', enabled: true },
        { agent: 'claude', name: 'b', where: 'h.test', enabled: true },
      ]);
    });

    await it('names what belongs to one folder, and no other folder', async () => {
      const config = {
        mcpServers: { a: { command: 'npx' } },
        projects: {
          '/synthetic/one': { mcpServers: { b: { command: '/bin/tool', env: { TOKEN: 'SECRET' } } } },
          '/synthetic/two': { mcpServers: { c: { command: 'x' } } },
        },
      };
      expect(claudeMcp(config, '/synthetic/one')).toStrictEqual([
        { agent: 'claude', name: 'a', where: 'npx', enabled: true },
        { agent: 'claude', name: 'b', where: 'tool', enabled: true, folder: '/synthetic/one' },
      ]);
      expect(claudeMcp(config, '/synthetic/three').length).toBe(1);
      const file = { mcpServers: { d: { url: 'https://h.test/m', headers: { Authorization: 'SECRET' } } } };
      expect(claudeFolderMcp(file, '/synthetic/one')).toStrictEqual([
        { agent: 'claude', name: 'd', where: 'h.test', enabled: true, folder: '/synthetic/one' },
      ]);
      expect(opencodeMcp({ mcp: { e: { type: 'local', command: ['e'] } } }, '/synthetic/one')).toStrictEqual([
        { agent: 'opencode', name: 'e', where: 'e', enabled: true, folder: '/synthetic/one' },
      ]);
      expect(serverEntries('pi', file)).toStrictEqual([
        { agent: 'pi', name: 'd', where: 'h.test', enabled: true },
      ]);
    });
  });

  await describe('own-mcp — what an agent loads for a folder', async () => {
    const found = (id: string, files: Record<string, unknown>, cwd: string | null, env = {}) =>
      ownMcpServers({ id }, cwd, { HOME, ...env }, disk(files)).map(
        ({ name, folder }) => `${name} ${folder ?? '-'}`,
      );

    await it('Claude: every folder above, the nearest first, and only this folder of the person’s file', async () => {
      const files = {
        '/syn/work/.mcp.json': local('one', 'both'),
        '/syn/work/a/.mcp.json': local('both'),
        [`${HOME}/.claude.json`]: {
          ...local('mine'),
          projects: { '/syn/work/a/b': local('here'), '/syn/work': local('not-inherited') },
        },
      };
      expect(found('claude', files, '/syn/work/a/b')).toStrictEqual([
        'here /syn/work/a/b',
        'both /syn/work/a',
        'one /syn/work',
        'mine -',
      ]);
      expect(found('claude', files, null)).toStrictEqual(['mine -']);
    });

    await it('opencode: both spellings, a hidden folder, and the person’s config', async () => {
      const files = {
        '/syn/work/opencode.json': { mcp: { flat: { type: 'local', command: ['x'] } } },
        '/syn/work/.opencode/opencode.jsonc': {
          mcp: { servers: { nested: { type: 'local', command: ['x'], disabled: true } } },
        },
        '/syn/config/opencode/opencode.json': { mcp: { mine: { type: 'remote', url: 'https://h.test' } } },
      };
      const env = { XDG_CONFIG_HOME: '/syn/config' };
      expect(found('opencode', files, '/syn/work/a', env)).toStrictEqual([
        'nested /syn/work',
        'flat /syn/work',
        'mine -',
      ]);
      const all = ownMcpServers({ id: 'opencode' }, '/syn/work', { HOME, ...env }, disk(files));
      expect(all[0]?.enabled).toBe(false);
    });

    await it('Pi: a project’s file only where the project is trusted, and never a parent’s', async () => {
      const files = (trust: object) => ({
        [`${HOME}/.pi/agent/mcp.json`]: local('mine'),
        [`${HOME}/.pi/agent/trust.json`]: trust,
        '/syn/work/.pi/mcp.json': local('project'),
      });
      expect(found('pi', files({}), '/syn/work')).toStrictEqual(['mine -']);
      expect(found('pi', files({ '/syn': true }), '/syn/work')).toStrictEqual([
        'project /syn/work',
        'mine -',
      ]);
      expect(found('pi', files({ '/syn': true, '/syn/work': false }), '/syn/work')).toStrictEqual(['mine -']);
      expect(found('pi', files({ '/syn': true }), '/syn/work/sub')).toStrictEqual(['mine -']);
    });

    await it('knows whether Pi has Lotsman’s extension', async () => {
      const has = (packages: unknown) =>
        piHasExtension({ HOME }, disk({ [`${HOME}/.pi/agent/settings.json`]: { packages } }));
      expect(has(['npm:other', '/syn/lotsman/pi-extension'])).toBe(true);
      expect(has([{ source: '../pi-extension/' }])).toBe(true);
      expect(has(['npm:other'])).toBe(false);
      expect(piHasExtension({ HOME }, disk({}))).toBe(false);
    });
  });

  await describe('own-mcp — the rule for a session', async () => {
    const known = [
      { name: 'mail', offered: true },
      { name: 'notes', offered: true },
      { name: 'retired', offered: false },
    ];
    const hold = (on: string[] | null, list: string[], agentId = 'claude') =>
      mcpHoldOf({ agentId, on: on && new Set(on), list, known, named: () => ['files', 'mail'] });

    await it('off here is off, whatever the file says; handed out is never off', async () => {
      expect(hold(['notes', '@claude'], ['notes'])).toStrictEqual({
        own: true,
        off: ['mail', 'retired'],
        ours: ['notes', 'mail', 'retired'],
        named: [],
      });
      expect(hold(['@claude'], ['mail']).off).toStrictEqual(['notes', 'retired']);
      expect(hold([], []).own).toBe(false);
      expect(hold([], []).named).toStrictEqual(['files', 'mail']);
      // From before the field: everything but what is switched off for good.
      expect(hold(null, ['mail', 'notes']).off).toStrictEqual(['retired']);
      expect(hold(null, []).own).toBe(true);
      // An agent Lotsman cannot hold does as it likes.
      expect(hold([], [], 'other').own).toBe(true);
    });

    const OFF: McpHold = { own: false, ours: ['notes'], off: [], named: ['files'] };
    const SOME: McpHold = { own: true, ours: ['notes', 'mail'], off: ['mail'], named: [] };

    await it('reaches Claude in _meta and no other agent there', async () => {
      const meta = (id: string, hold: McpHold) => sessionMeta(id, { hold });
      // Never `settingSources`: the person's rules, hooks and skills still load.
      expect(meta('claude', OFF)).toStrictEqual({
        _meta: {
          claudeCode: { options: { strictMcpConfig: true, settings: { disableClaudeAiConnectors: true } } },
        },
      });
      expect(meta('claude', SOME)).toStrictEqual({
        _meta: { claudeCode: { options: { settings: { deniedMcpServers: [{ serverName: 'mail' }] } } } },
      });
      expect(meta('claude', { ...SOME, off: [] })).toStrictEqual({});
      expect(meta('opencode', OFF)).toStrictEqual({});
      expect(sessionMeta('claude', {})).toStrictEqual({});
      expect(withMcpHold(CLAUDE_COMMAND, OFF, {})).toBe(CLAUDE_COMMAND);
    });

    await it('reaches opencode as a config layer that keeps the person’s own', async () => {
      const layer = (rule: McpHold, before?: object) =>
        JSON.parse(
          withMcpHold(
            OPENCODE_COMMAND,
            rule,
            before ? { OPENCODE_CONFIG_CONTENT: JSON.stringify(before) } : {},
          ).env!['OPENCODE_CONFIG_CONTENT']!,
        ) as Record<string, unknown>;
      const off = { type: 'local', command: ['true'], enabled: false };
      expect(layer(SOME)).toStrictEqual({ mcp: { notes: off, mail: off } });
      expect(layer(OFF)).toStrictEqual({
        mcp: { notes: off, files: off },
        policies: [
          { action: 'mcp.use', resource: '*', effect: 'deny' },
          { action: 'mcp.use', resource: 'notes', effect: 'allow' },
        ],
      });
      const kept = layer(SOME, { theme: 'x', mcp: { servers: { mine: { type: 'local', command: ['m'] } } } });
      expect(kept['theme']).toBe('x');
      expect(Object.keys((kept['mcp'] as { servers: object }).servers)).toStrictEqual([
        'mine',
        'notes',
        'mail',
      ]);
    });

    await it('reaches Pi as a variable, and its extension leaves those names out', async () => {
      const rule = withMcpHold(PI_COMMAND, SOME, {}).env!['LOTSMAN_MCP_OWN']!;
      expect(JSON.parse(rule)).toStrictEqual({ start: true, without: ['notes', 'mail'] });
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-own-mcp-'));
      try {
        const path = join(dir, 'mcp.json');
        writeFileSync(path, JSON.stringify(local('mail', 'files', 'my-notes')));
        // Pi takes `-` and `_` for the same.
        const got = ownServers(
          [
            { path, scope: 'global' },
            { path: join(dir, 'missing.json'), scope: 'global' },
          ],
          ['mail', 'my_notes'],
        );
        expect(got.servers.map(({ name }) => name)).toStrictEqual(['files']);
        expect(got.skipped).toStrictEqual(['mail', 'my-notes']);
        expect(got.errors).toStrictEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  await describe('mcp-switches — the page’s switches for a command or a task', async () => {
    const settings = {
      agentMcp: { pi: false },
      mcpServers: [
        { name: 'mail', command: 'x', args: [], defaultOn: false },
        { name: 'notes', command: 'x', args: [] },
        { name: 'retired', command: 'x', args: [], enabled: false },
      ],
    };
    const switches = mcpSwitchesOf(settings, []);

    await it('names the defaults with the agents’ marks', async () => {
      expect(switches.defaults).toStrictEqual(['notes', 'lotsman', '@claude', '@opencode']);
      expect(recordedNames(switches, 'claude', ['lotsman'])).toStrictEqual(['lotsman', '@claude']);
      expect(recordedNames(switches, 'pi', ['lotsman'])).toStrictEqual(['lotsman']);
    });

    await it('holds back what is off by default, but not what a task names itself', async () => {
      const claude = (list: string[], on?: string[] | null) =>
        mcpHoldFor(switches, CLAUDE_COMMAND, '/syn/none', list, on);
      expect(claude([]).off).toStrictEqual(['mail', 'retired']);
      expect(claude(['mail']).off).toStrictEqual(['retired']);
      expect(claude(['lotsman'], ['lotsman']).own).toBe(false);
      expect(claude(['lotsman'], ['lotsman']).off).toStrictEqual(['mail', 'notes', 'retired']);
      expect(claude([], null).off).toStrictEqual(['retired']);
      expect(mcpHoldFor(switches, PI_COMMAND, '/syn/none', []).own).toBe(false);
    });

    await it('takes the new-chat card’s switches as the defaults, and only what they name', async () => {
      const on = (name: string) => ({ name, on: true });
      const off = (name: string) => ({ name, on: false });
      const whole = { version: 1 as const, agent: null, ...settings };
      // Lotsman's own server has no default to set: switched off here, it is on in the next chat.
      const same = [off('mail'), on('notes'), off('lotsman'), on('@claude')];
      expect(withDefaultsFrom(whole, [], same)).toBe(whole);
      const next = withDefaultsFrom(whole, [], [on('mail'), off('notes'), on('lotsman'), off('@claude')]);
      expect(mcpSwitchesOf(next, []).defaults).toStrictEqual(['mail', 'lotsman', '@opencode']);
      expect(next.mcpServers?.map((server) => server.name)).toStrictEqual(['mail', 'notes', 'retired']);
      expect(next.agentMcp).toStrictEqual({ pi: false, claude: false });
      expect(mcpSwitchesOf(withDefaultsFrom(next, [], same), []).defaults).toStrictEqual(switches.defaults);
      // One that a package brings gets a note of the person's own.
      const system = [{ name: 'packaged', command: 'x', args: [] }];
      expect(withDefaultsFrom(whole, system, [off('packaged')]).mcpServers?.at(-1)).toStrictEqual({
        name: 'packaged',
        defaultOn: false,
      });
    });
  });
};
