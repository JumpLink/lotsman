// Adding, renaming and removing an account (ADR 0056): the settings and synthetic folders only. No login runs.
import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { folderForAccount, newAccountId, signedIn, type RunSignInDeps } from '@lotsman/core';

import {
  accountCommand,
  accountEntries,
  addAccount,
  removeAccount,
  renameAccount,
  type AccountEditPorts,
  type SessionOnAccount,
} from '../../../src/core/account-edit.ts';
import { quotaStore } from '../../../src/core/quota.ts';
import { readSettings } from '../../../src/core/settings.ts';

interface Home extends AccountEditPorts {
  readonly home: string;
  readonly chats: SessionOnAccount[];
}

async function withHome(run: (home: Home) => void | Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'lotsman-account-edit-'));
  const before = process.env['CLAUDE_CONFIG_DIR'];
  process.env['CLAUDE_CONFIG_DIR'] = join(home, '.claude');
  const chats: SessionOnAccount[] = [];
  try {
    mkdirSync(join(home, '.claude'));
    await run({
      home,
      chats,
      settingsFile: join(home, 'settings.json'),
      stateDir: join(home, 'state'),
      sessions: () => chats,
    });
  } finally {
    if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
    else process.env['CLAUDE_CONFIG_DIR'] = before;
    rmSync(home, { recursive: true, force: true });
  }
}

const refusal = (act: () => unknown): string => {
  try {
    act();
    return 'nothing';
  } catch (error) {
    return (error as Error).message;
  }
};
const stored = (home: Home) => readSettings(home.settingsFile).settings.agentAccounts;

export default async () => {
  await describe('account-edit — adding', async () => {
    await it('makes a folder only its owner can read, and stores a name and a folder', async () => {
      await withHome((home) => {
        writeFileSync(home.settingsFile, JSON.stringify({ version: 1, readAloud: true }));
        const made = addAccount(home, { name: ' Büro 2 ', folder: folderForAccount(' Büro 2 ') });
        expect(made).toStrictEqual({ id: 'buro-2', name: 'Büro 2', folder: '~/.claude-buro-2' });
        expect(stored(home)).toStrictEqual({ claude: [made] });
        expect(readSettings(home.settingsFile).settings.readAloud).toBe(true);
        expect(statSync(join(home.home, '.claude-buro-2')).mode & 0o777).toBe(0o700);
      });
    });

    await it('refuses a folder that is not free, and changes nothing', async () => {
      await withHome((home) => {
        const at = (...parts: string[]) => join(home.home, ...parts);
        mkdirSync(at('work'));
        writeFileSync(at('work', 'letter.txt'), 'x');
        writeFileSync(at('file'), 'x');
        symlinkSync(at('.claude'), at('link'));
        addAccount(home, { name: 'One', folder: '~/one' });
        const tries = [
          ['', '~/new', 'name'],
          ['one', '~/new', 'already'],
          ['x'.repeat(41), '~/new', '40'],
          ['Two', 'relative', 'whole path'],
          ['Two', '~/', 'of its own'],
          ['Two', '/', 'of its own'],
          ['Two', '~/one/', 'Claude Code · One'],
          ['Two', '~/link', 'Claude Code'],
          ['Two', '~/work', 'other files'],
          ['Two', '~/file', 'not a folder'],
        ] as const;
        for (const [name, folder, why] of tries)
          expect([folder, refusal(() => addAccount(home, { name, folder })).includes(why)]).toStrictEqual([
            folder,
            true,
          ]);
        expect(stored(home)?.['claude']?.length).toBe(1);
        expect(existsSync(at('new'))).toBe(false);
      });
    });

    await it('takes a folder Claude Code already uses as it is', async () => {
      await withHome((home) => {
        mkdirSync(join(home.home, 'used', 'projects'), { recursive: true });
        writeFileSync(join(home.home, 'used', 'other'), 'x');
        expect(addAccount(home, { name: 'Used', folder: '~/used' }).id).toBe('used');
        expect(existsSync(join(home.home, 'used', 'other'))).toBe(true);
      });
    });

    await it('leaves no folder behind when the settings cannot be written', async () => {
      await withHome((home) => {
        writeFileSync(home.settingsFile, JSON.stringify({ version: 999 }));
        expect(refusal(() => addAccount(home, { name: 'Work', folder: '~/w' }))).not.toBe('nothing');
        expect(existsSync(join(home.home, 'w'))).toBe(false);
      });
    });
  });

  await describe('account-edit — an id is never given to another login', async () => {
    await it('a new account does not get the chats of a removed one', async () => {
      await withHome((home) => {
        const first = addAccount(home, { name: 'Work', folder: '~/first' });
        home.chats.push({ id: 'syn-1', agent: 'claude', agentAccount: first.id });
        const project = join(home.home, 'first', 'projects', '-syn');
        mkdirSync(project, { recursive: true });
        writeFileSync(join(project, 'syn-1.jsonl'), '{}\n');
        removeAccount(home, first.id);
        expect(stored(home)).toBe(undefined);
        // The same name in another folder is another login.
        expect(addAccount(home, { name: 'Work', folder: '~/second' }).id).toBe('work-2');
        // The folder it had is the same login, whatever it is called now.
        expect(addAccount(home, { name: 'Work before', folder: '~/first' }).id).toBe('work');
      });
    });

    await it('counts on while ids are taken', () => {
      expect(newAccountId('Work', new Set(['work', 'work-2']))).toBe('work-3');
      expect(newAccountId('Default', new Set())).toBe('account');
      expect(newAccountId('日本', new Set())).toBe('account');
    });
  });

  await describe('account-edit — the list', async () => {
    await it('renames, removes without touching the folder, and says how many chats are on each', async () => {
      await withHome((home) => {
        const { id } = addAccount(home, { name: 'Work', folder: '~/w' });
        writeFileSync(join(home.home, 'w', '.claude.json'), '{}');
        home.chats.push(
          { id: 'a', agent: 'claude' },
          { id: 'b', agent: 'claude', agentAccount: id },
          { id: 'c', agent: 'claude', agentAccount: id },
          { id: 'd', agent: 'opencode' },
        );
        renameAccount(home, id, 'Office');
        const shown = accountEntries(home).map((one) => [one.label, one.folder, one.chats, one.folderGone]);
        expect(shown).toStrictEqual([
          ['Claude Code', '~/.claude', 1, false],
          ['Claude Code · Office', '~/w', 2, false],
        ]);
        expect(accountCommand(home, id).env).toStrictEqual({ CLAUDE_CONFIG_DIR: join(home.home, 'w') });
        quotaStore(home.stateDir).take({
          kind: 'report',
          report: {
            agent: `claude@${id}`,
            provider: 'anthropic',
            source: 'agent-status',
            observedAt: Date.now(),
            windows: [
              { id: 'seven_day', label: 'Weekly limit', usedPercent: 9, resetsAt: null, state: 'ok' },
            ],
          },
        });
        expect(accountEntries(home)[1]!.allowance).toBe('left');
        removeAccount(home, id);
        expect(existsSync(join(home.home, 'w', '.claude.json'))).toBe(true);
        expect(quotaStore(home.stateDir).read().length).toBe(0);
        expect(refusal(() => accountCommand(home, id))).toContain('not in the settings');
        expect(accountEntries(home).length).toBe(1);
      });
    });

    await it('says when a folder is gone', async () => {
      await withHome((home) => {
        addAccount(home, { name: 'Work', folder: '~/w' });
        rmSync(join(home.home, 'w'), { recursive: true });
        expect(accountEntries(home)[1]!.folderGone).toBe(true);
      });
    });
  });

  await describe('account-edit — whether somebody is signed in', async () => {
    const script = (code: number | string): RunSignInDeps => ({
      spawn: ((program: string, args: string[], options: { env?: Record<string, string> }) => {
        ran.push([program, ...args, options.env?.['CLAUDE_CONFIG_DIR'] ?? '-']);
        const on = new Map<string, (value: unknown) => void>();
        setTimeout(() => {
          if (typeof code === 'number') on.get('exit')?.(code);
          else on.get('error')?.(Object.assign(new Error('no'), { code }));
        }, 1);
        return { on: (name: string, call: (value: unknown) => void) => on.set(name, call), kill: () => {} };
      }) as unknown as NonNullable<RunSignInDeps['spawn']>,
    });
    let ran: string[][] = [];

    await it('is what the agent’s exit code says, on the account’s own folder', async () => {
      await withHome(async (home) => {
        ran = [];
        const command = accountCommand(home, addAccount(home, { name: 'Work', folder: '~/w' }).id);
        expect(await signedIn(command, script(0))).toBe(true);
        expect(await signedIn(command, script(1))).toBe(false);
        expect(await signedIn(command, script(2))).toBe(null);
        expect(await signedIn(command, script('ENOENT'))).toBe(null);
        expect(ran[0]).toStrictEqual(['claude', 'auth', 'status', join(home.home, 'w')]);
      });
    });
  });
};
