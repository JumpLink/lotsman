/**
 * Several accounts for one agent (ADR 0056), from the settings to the process: synthetic folders only.
 * What it guards most is that a session of one account never starts on another one.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import {
  accountEnv,
  accountFolder,
  accountsOf,
  agentKey,
  agentOfKey,
  chosenAgent,
  defaultAgentIndex,
  findNewChatAgent,
  needsPicker,
  newChatAgents,
  onAccount,
  parseAgentAccounts,
  parseNewSessionMemory,
  quotaProviderOf,
  rememberNewSession,
  resolveRecorded,
  signInCommandFor,
  validateNewSessionSpec,
  withoutAccounts,
  type AgentAccounts,
  type AgentCommand,
  type AgentDetection,
  type LotsmanPaths,
  type NewSessionSpec,
  type ResolveContext,
} from '@lotsman/core';
import { LOCAL_PRINCIPAL, agentRefOf, createSessionStore, newSession } from '@lotsman/session';

import { folderOfAccount, ownServersOf, stateRootsOf } from '../../../src/core/agent-accounts.ts';
import { defaultStateRoots } from '../../../src/core/agent-state-files.ts';
import { hostSessionOptions } from '../../../src/core/session-host.ts';
import { nameSession, type NamingDeps } from '../../../src/core/session-naming.ts';
import { DEFAULT_SETTINGS, parseSettings, readSettings, saveSettings } from '../../../src/core/settings.ts';

const AT = '2026-01-01T00:00:00.000Z';
const WORK = { id: 'work', name: 'Work', folder: '~/.claude-work' };
const ACCOUNTS: AgentAccounts = { claude: [WORK] };
const CLAUDE: AgentCommand = { id: 'claude', title: 'c', program: '/synthetic/claude', args: [] };

const detected = (id: string, source: 'host' | 'bundled' = 'host'): AgentDetection => ({
  id,
  source,
  path: `/synthetic/${id}`,
  version: null,
});

const context = (over: Partial<ResolveContext> = {}): ResolveContext => ({
  detections: [detected('claude'), detected('opencode')],
  isolationFor: () =>
    ({ config: '/syn/c', data: '/syn/d', cache: '/syn/x', state: '/syn/s' }) as unknown as ReturnType<
      ResolveContext['isolationFor']
    >,
  bundledAvailable: () => false,
  accounts: ACCOUNTS,
  home: '/syn/home',
  ...over,
});

const problemOf = (found: ReturnType<typeof resolveRecorded>): string =>
  'problem' in found ? found.problem : '';
const commandOf = (found: ReturnType<typeof resolveRecorded>): AgentCommand => {
  if ('problem' in found) throw new Error(found.problem);
  return found.agent.command;
};

async function inTemp<T>(body: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-accounts-'));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('agent accounts: the settings (ADR 0056)', async () => {
    await it('reads a name and a folder per account, and says what is wrong with anything else', async () => {
      expect(parseAgentAccounts(undefined)).toBe(null);
      expect(parseAgentAccounts({ claude: [] })).toBe(null);
      expect(parseAgentAccounts({ claude: [WORK] })).toStrictEqual(ACCOUNTS);
      const wrong: [unknown, string][] = [
        [[], 'object of agent ids'],
        [{ opencode: [WORK] }, 'cannot have several accounts'],
        [{ constructor: [WORK] }, 'cannot have several accounts'],
        [{ claude: { work: WORK } }, 'list of accounts'],
        [{ claude: [{ ...WORK, token: 'x' }] }, 'nothing else'],
        [{ claude: [{ ...WORK, id: 'a b' }] }, 'needs an id'],
        [{ claude: [{ ...WORK, id: 'default' }] }, 'needs an id'],
        [{ claude: [WORK, { ...WORK, name: 'Other' }] }, 'twice'],
        [{ claude: [{ ...WORK, name: ' ' }] }, 'name'],
        [{ claude: [{ ...WORK, name: 'x'.repeat(41) }] }, 'name'],
        [{ claude: [{ ...WORK, folder: '.claude-work' }] }, 'absolute path'],
        [{ claude: [{ ...WORK, folder: '~/' }] }, 'absolute path'],
      ];
      for (const [raw, part] of wrong) expect(String(parseAgentAccounts(raw))).toContain(part);
    });

    await it('survives a settings file that is written again', async () => {
      await inTemp((dir) => {
        const file = join(dir, 'settings.json');
        saveSettings(file, { ...DEFAULT_SETTINGS, agentAccounts: ACCOUNTS });
        expect(readSettings(file).settings.agentAccounts).toStrictEqual(ACCOUNTS);
      });
      const parsed = parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, agentAccounts: { claude: 1 } }));
      expect('problem' in parsed ? parsed.problem : '').toContain('list of accounts');
    });

    await it('knows the folder and the name of a login', async () => {
      expect(accountFolder(WORK, '/syn/home')).toBe('/syn/home/.claude-work');
      expect(accountFolder({ ...WORK, folder: '/syn/work' }, '/syn/home')).toBe('/syn/work');
      expect(accountsOf(ACCOUNTS, 'toString')).toStrictEqual([]);
      expect(agentKey('claude')).toBe('claude');
      expect(agentKey('claude', 'work')).toBe('claude@work');
      expect(agentOfKey('claude@work')).toBe('claude');
      expect(quotaProviderOf('claude@work', 'x/y')).toBe(quotaProviderOf('claude', null));
    });
  });

  await describe('agent accounts: which one a session starts on', async () => {
    await it('sets the folder for the account and no variable for the agent’s own login', async () => {
      const own = commandOf(resolveRecorded('claude', 'host', context()));
      expect(own.env?.['CLAUDE_CONFIG_DIR']).toBe(undefined);
      expect(own.account).toBe(undefined);
      const work = commandOf(resolveRecorded('claude', 'host', context(), 'work'));
      expect(work.env?.['CLAUDE_CONFIG_DIR']).toBe('/syn/home/.claude-work');
      expect(work.account).toBe('work');
      expect(work.program).toBe(own.program);
    });

    await it('starts nothing when the account or its folder is gone, and never another login', async () => {
      expect(problemOf(resolveRecorded('claude', 'host', context(), 'gone'))).toContain('“gone”');
      expect(
        problemOf(resolveRecorded('claude', 'host', context({ accounts: undefined }), 'work')),
      ).toContain('“work”');
      expect(problemOf(resolveRecorded('opencode', 'host', context(), 'work'))).toContain('opencode');
      const asked: string[] = [];
      const folderGone = (path: string) => (asked.push(path), true);
      expect(problemOf(resolveRecorded('claude', 'host', context({ folderGone }), 'work'))).toContain(
        '/syn/home/.claude-work',
      );
      expect(asked).toStrictEqual(['/syn/home/.claude-work']);
      // The agent's own login has no folder of the settings to look for.
      expect(problemOf(resolveRecorded('claude', 'host', context({ folderGone })))).toBe('');
    });

    await it('signs in to the account of the chat', async () => {
      const work = onAccount(CLAUDE, WORK, '/syn/work');
      expect(accountEnv(work)).toStrictEqual({ CLAUDE_CONFIG_DIR: '/syn/work' });
      expect(accountEnv(CLAUDE)).toStrictEqual({});
      expect(signInCommandFor(work)?.env).toStrictEqual({ CLAUDE_CONFIG_DIR: '/syn/work' });
      expect(signInCommandFor(CLAUDE)?.env).toBe(undefined);
    });

    await it('names a session on its own account', async () => {
      const asked: unknown[] = [];
      const deps = {
        setting: undefined,
        resolve: async (...agent: unknown[]) => (asked.push(agent), null),
        sessionModel: () => 'small',
      } as unknown as NamingDeps;
      const record = newSession({ id: 's', agent: 'claude', agentAccount: 'work', cwd: '/syn', at: AT });
      record.turns.push(
        { kind: 'user', text: 'question', at: AT, prompt: true },
        { kind: 'agent', text: 'answer', at: AT },
      );
      await nameSession(record, deps);
      expect(asked).toStrictEqual([['claude', undefined, 'work']]);
    });
  });

  await describe('agent accounts: where a new chat offers them', async () => {
    await it('puts each account behind its agent, and changes nothing without one', async () => {
      const list = newChatAgents(context(), null);
      expect(list.map(({ id, label, account }) => [id, label, account])).toStrictEqual([
        ['claude', 'Claude Code', undefined],
        ['claude', 'Claude Code · Work', 'work'],
        ['opencode', 'OpenCode', undefined],
      ]);
      expect(withoutAccounts(list)).toStrictEqual(newChatAgents(context({ accounts: undefined }), null));
      const alone = { detections: [detected('claude')] };
      expect(needsPicker(newChatAgents(context(alone), null))).toBe(true);
      expect(needsPicker(newChatAgents(context({ ...alone, accounts: undefined }), null))).toBe(false);
    });

    await it('finds the account that was asked for, and not another', async () => {
      const list = newChatAgents(context(), null);
      expect(findNewChatAgent(list, { id: 'claude', source: 'host', account: 'work' })).toBe(1);
      expect(findNewChatAgent(list, { id: 'claude' })).toBe(0);
      expect(findNewChatAgent(list, { id: 'claude', account: 'gone' })).toBe(-1);
    });

    await it('remembers the account of the last chat', async () => {
      const list = newChatAgents(context(), null);
      const spec: NewSessionSpec = { agent: chosenAgent(list[1]!), mode: 'manual', cwd: '/syn' };
      const memory = rememberNewSession({}, spec);
      expect(memory.agent).toStrictEqual({ id: 'claude', source: 'host', account: 'work' });
      expect(parseNewSessionMemory(JSON.parse(JSON.stringify(memory)))).toStrictEqual(memory);
      expect(defaultAgentIndex(list, memory)).toBe(1);
      // Taken out of the settings: the agent itself is still what the person used.
      expect(defaultAgentIndex([...withoutAccounts(list)].reverse(), memory)).toBe(1);
      expect(typeof parseNewSessionMemory({ agent: { ...memory.agent, account: '' } })).toBe('string');
    });

    await it('checks the account a start names', async () => {
      const agents = newChatAgents(context(), null);
      const check = (raw: Record<string, unknown>) =>
        validateNewSessionSpec(raw, {
          agents,
          defaultMode: 'manual',
          defaultCwd: '/syn',
          exists: () => true,
        });
      const agentOf = (raw: Record<string, unknown>) => {
        const checked = check(raw);
        return checked.ok ? checked.spec.agent : checked.problems.join();
      };
      expect(agentOf({ agent: 'claude', account: 'work' })).toStrictEqual({
        id: 'claude',
        source: 'host',
        account: 'work',
      });
      expect(agentOf({ agent: 'claude' })).toStrictEqual({ id: 'claude', source: 'host' });
      expect(agentOf({ agent: 'claude', account: 'default' })).toStrictEqual({
        id: 'claude',
        source: 'host',
      });
      expect(agentOf({ agent: 'claude', account: 'gone' })).toContain('it has: default, work');
      expect(agentOf({ agent: 'opencode', account: 'work' })).toContain('it has: default');
      expect(agentOf({ agent: 'claude', account: 7 })).toContain('"account"');
    });
  });

  await describe('agent accounts: a host without a window', async () => {
    await it('opens a session on its account, offers it to a device, and follows the settings', async () => {
      await inTemp((dir) => {
        const bin = join(dir, 'bin');
        const folder = join(dir, 'claude-work');
        mkdirSync(bin);
        mkdirSync(folder);
        writeFileSync(join(bin, 'claude-agent-acp'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const paths = {
          dataDir: dir,
          sessionsFile: join(dir, 'sessions.json'),
          settingsFile: join(dir, 'settings.json'),
        } as LotsmanPaths;
        const settle = (agentAccounts: AgentAccounts | undefined) =>
          writeFileSync(paths.settingsFile, JSON.stringify({ ...DEFAULT_SETTINGS, agentAccounts }));
        const store = createSessionStore(paths.sessionsFile);
        const base = { agent: 'claude', cwd: dir, at: AT, principal: LOCAL_PRINCIPAL } as const;
        store.create(newSession({ ...base, id: 'ses_own' }));
        store.create(newSession({ ...base, id: 'ses_work', agentAccount: 'work' }));
        expect(agentRefOf(store.get('ses_work')!)).toStrictEqual({ id: 'claude', account: 'work' });
        const path = process.env['PATH'];
        process.env['PATH'] = [bin, path].join(delimiter);
        try {
          settle({ claude: [{ ...WORK, folder }] });
          const host = hostSessionOptions(paths);
          const envOf = (id: string) => host.resume(id)?.spec.command.env?.['CLAUDE_CONFIG_DIR'];
          expect(envOf('ses_work')).toBe(folder);
          expect(envOf('ses_own')).toBe(undefined);
          expect(host.info().agents?.some(({ id }) => id === 'claude:host:work')).toBe(true);
          const started = host.startFor({ agent: 'claude:host:work', cwd: dir });
          expect(started.agent).toStrictEqual({ id: 'claude', source: 'host', account: 'work' });
          expect(started.spec.command.env?.['CLAUDE_CONFIG_DIR']).toBe(folder);
          expect(host.startFor({ agent: 'claude:host', cwd: dir }).spec.command.account).toBe(undefined);
          expect(() => host.startFor({ agent: 'claude:host:gone', cwd: dir })).toThrow();
          rmSync(folder, { recursive: true });
          expect(() => host.resume('ses_work')).toThrow();
          settle(undefined);
          expect(() => host.resume('ses_work')).toThrow();
          // Added while this host runs, as Preferences of a window beside `lotsman listen` does.
          const offered = () => host.info().agents?.map(({ id }) => id) ?? [];
          expect(offered().includes('claude:host:work')).toBe(false);
          mkdirSync(folder);
          settle({ claude: [{ id: 'new', name: 'New', folder }] });
          expect(offered().includes('claude:host:new')).toBe(true);
          expect(
            host.startFor({ agent: 'claude:host:new', cwd: dir }).spec.command.env?.['CLAUDE_CONFIG_DIR'],
          ).toBe(folder);
          expect(() => host.resume('ses_work')).toThrow();
          expect(envOf('ses_own')).toBe(undefined);
        } finally {
          if (path === undefined) delete process.env['PATH'];
          else process.env['PATH'] = path;
        }
      });
    });

    await it('looks for the session files and the servers in the folder of the account', async () => {
      await inTemp((dir) => {
        const file = join(dir, 'settings.json');
        const folder = join(dir, 'claude-work');
        mkdirSync(folder);
        writeFileSync(
          join(folder, '.claude.json'),
          JSON.stringify({ mcpServers: { 'synthetic-work': { command: 'true' } } }),
        );
        saveSettings(file, { ...DEFAULT_SETTINGS, agentAccounts: { claude: [{ ...WORK, folder }] } });
        expect(folderOfAccount(file, 'claude', 'work')).toBe(folder);
        expect(folderOfAccount(file, 'claude', 'gone')).toBe(null);
        expect(stateRootsOf(file, 'work').claude).toBe(join(folder, 'projects'));
        expect(stateRootsOf(file, undefined)).toStrictEqual(defaultStateRoots());
        expect(() => stateRootsOf(file, 'gone')).toThrow();
        const names = (command: AgentCommand) => ownServersOf(file)(command, null).map(({ name }) => name);
        expect(names({ ...CLAUDE, account: 'work' })).toContain('synthetic-work');
        expect(names(CLAUDE).includes('synthetic-work')).toBe(false);
      });
    });
  });
};
