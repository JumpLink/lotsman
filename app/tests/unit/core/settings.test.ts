/**
 * The settings file: the pure parse, the read that never throws on a bad file, and the write that is
 * atomic and private. Synthetic temp paths only.
 */

import { describe, expect, it } from '@gjsify/unit';
import { HEARING_VENDORS } from '@lotsman/core';

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AUTO_ARCHIVE_DAYS,
  autoAfterRestart,
  autoArchiveDays,
  withAutoArchive,
  DEFAULT_SETTINGS,
  defaultFolder,
  desktopMode,
  parseChoiceSpec,
  backupPath,
  parseSettings,
  withAgentMcp,
  readSettings,
  saveDecision,
  saveSettings,
  writeSettings,
  type Settings,
  type SettingsProblemKind,
  withAgent,
  withAutoAfterRestart,
  keepsArchivedFolders,
  withArchivedFoldersKept,
  withDesktopMode,
  withLastCwd,
  withStartFolder,
  withNewChatMemory,
  withPermissionMode,
  withDictationAutoSend,
  withReadAloud,
  dictationAgreed,
  hearingSetting,
  withDictationAgreed,
  speechSetting,
  withHearing,
  withSpeech,
  conversationPatienceSetting,
  offersFastModel,
  saysFillerWords,
  promisedNoticesSetting,
  withFastModelOffer,
  withFillerWords,
  withPromisedNotices,
  withMainFace,
  withTextOnly,
  withConversationPatience,
  namingSetting,
  withNamingSetting,
} from '../../../src/core/settings.ts';

async function withTempDir(run: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-settings-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BUNDLED: Settings = { version: 1, agent: { id: 'opencode', source: 'bundled' } };

function kindOf(raw: string): SettingsProblemKind {
  const parsed = parseSettings(raw);
  if (!('problem' in parsed)) throw new Error(`expected a problem, got ${JSON.stringify(parsed)}`);
  return parsed.kind;
}

function problemOf(raw: string): string {
  const parsed = parseSettings(raw);
  if (!('problem' in parsed)) throw new Error(`expected a problem, got ${JSON.stringify(parsed)}`);
  return parsed.problem;
}

export default async () => {
  await describe('parseSettings', async () => {
    await it('reads a valid choice, host and bundled apart', async () => {
      expect(parseSettings('{"version":1,"agent":{"id":"opencode","source":"bundled"}}')).toStrictEqual({
        settings: BUNDLED,
      });
      expect(parseSettings('{"version":1,"agent":{"id":"opencode","source":"host"}}')).toStrictEqual({
        settings: { version: 1, agent: { id: 'opencode', source: 'host' } },
      });
    });

    await it('a missing or null agent is the defaults', async () => {
      expect(parseSettings('{"version":1}')).toStrictEqual({ settings: DEFAULT_SETTINGS });
      expect(parseSettings('{"version":1,"agent":null}')).toStrictEqual({ settings: DEFAULT_SETTINGS });
    });

    await it('corrupt text is a problem, not a throw', async () => {
      expect(problemOf('{"version":1,')).toContain('not valid JSON');
      expect(problemOf('[]')).toContain('not a settings object');
      expect(problemOf('null')).toContain('not a settings object');
    });

    await it('an unknown version is a problem naming it', async () => {
      expect(problemOf('{"version":2,"agent":null}')).toContain('version 2');
      expect(problemOf('{"agent":null}')).toContain('version undefined');
    });

    await it('an extra key is a problem naming it, at both levels', async () => {
      expect(problemOf('{"version":1,"theme":"dark"}')).toContain('"theme"');
      expect(problemOf('{"version":1,"agent":{"id":"a","source":"host","path":"/x"}}')).toContain(
        '"agent.path"',
      );
    });

    await it('a malformed choice is a problem', async () => {
      expect(problemOf('{"version":1,"agent":"opencode"}')).toContain('"agent"');
      expect(problemOf('{"version":1,"agent":{"id":"","source":"host"}}')).toContain('agent.id');
      expect(problemOf('{"version":1,"agent":{"id":"../x","source":"host"}}')).toContain('agent.id');
      expect(problemOf('{"version":1,"agent":{"id":"a","source":"flatpak"}}')).toContain('agent.source');
    });

    await it('a secret-looking key is reported even when the version is wrong', async () => {
      expect(problemOf('{"version":2,"token":"x"}')).toContain('secret-looking');
      expect(problemOf('{"token":"x"}')).toContain('"token"');
    });

    await it('no key could hold a secret: every secret-looking key is refused, at both levels', async () => {
      const keys = [
        'token',
        'accessToken',
        'apiKey',
        'api_key',
        'key',
        'password',
        'secret',
        'auth',
        'credentials',
      ];
      for (const key of keys) {
        const top = problemOf(JSON.stringify({ version: 1, [key]: 'x' }));
        expect(top).toContain(`"${key}"`);
        expect(top).toContain('secret-looking');
        const nested = problemOf(
          JSON.stringify({ version: 1, agent: { id: 'a', source: 'host', [key]: 'x' } }),
        );
        expect(nested).toContain(`"agent.${key}"`);
        expect(nested).toContain('secret-looking');
      }
    });

    await it('a parsed value carries only version and the choice', async () => {
      const parsed = parseSettings('{"version":1,"agent":{"id":"opencode","source":"host"}}');
      if (!('settings' in parsed)) throw new Error('expected settings');
      expect(Object.keys(parsed.settings).sort()).toStrictEqual(['agent', 'version']);
      expect(Object.keys(parsed.settings.agent!).sort()).toStrictEqual(['id', 'source']);
    });
  });

  await describe('permissionMode', async () => {
    await it('keeps a known default for new chats and rejects anything else', async () => {
      const parsed = parseSettings('{"version":1,"permissionMode":"auto"}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings.permissionMode).toBe('auto');
      expect('problem' in parseSettings('{"version":1,"permissionMode":"bypass"}')).toBe(true);
      expect(withPermissionMode(parsed.settings, 'manual').permissionMode).toBe('manual');
    });
  });

  await describe('conversation timings', async () => {
    await it('reads the idle seconds (0 = never) and the end-of-turn ms', async () => {
      const parsed = parseSettings(
        '{"version":1,"conversationIdleSeconds":0,"conversationEndOfTurnMs":1500}',
      );
      if (!('settings' in parsed)) throw new Error('rejected');
      expect(parsed.settings.conversationIdleSeconds).toBe(0);
      expect(parsed.settings.conversationEndOfTurnMs).toBe(1500);
    });

    await it('rejects a negative or non-numeric value', async () => {
      expect('problem' in parseSettings('{"version":1,"conversationIdleSeconds":-1}')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"conversationEndOfTurnMs":"x"}')).toBe(true);
    });
  });

  await describe('what is said after a conversation', async () => {
    await it('nothing unless switched on, and never at night', async () => {
      const bare = parseSettings('{"version":1}');
      if (!('settings' in bare)) throw new Error('rejected');
      expect(promisedNoticesSetting(bare.settings)).toStrictEqual({
        aloud: false,
        quiet: { from: 22, to: 7 },
      });
      const next = withTextOnly(
        withPromisedNotices(bare.settings, { aloud: true, quiet: { from: 20, to: 9 } }),
        true,
      );
      const read = parseSettings(JSON.stringify(next));
      if (!('settings' in read)) throw new Error('rejected');
      expect(promisedNoticesSetting(read.settings)).toStrictEqual({
        aloud: true,
        quiet: { from: 20, to: 9 },
      });
      expect(read.settings.textOnly).toBe(true);
      for (const wrong of ['"textOnly":1', '"speakPromised":"yes"', '"quietHours":{"from":22}'])
        expect('problem' in parseSettings(`{"version":1,${wrong}}`)).toBe(true);
    });

    await it('offer a faster model until the person wants no more of it', async () => {
      const bare = parseSettings('{"version":1}');
      if (!('settings' in bare)) throw new Error('rejected');
      expect(offersFastModel(bare.settings)).toBe(true);
      const read = parseSettings(JSON.stringify(withFastModelOffer(bare.settings, false)));
      expect('settings' in read && offersFastModel(read.settings)).toBe(false);
      expect('problem' in parseSettings('{"version":1,"offerFastModel":"no"}')).toBe(true);
    });

    await it('say filler words until they are switched off', async () => {
      const bare = parseSettings('{"version":1}');
      if (!('settings' in bare)) throw new Error('rejected');
      expect(saysFillerWords(bare.settings)).toBe(true);
      const read = parseSettings(JSON.stringify(withFillerWords(bare.settings, false)));
      expect('settings' in read && saysFillerWords(read.settings)).toBe(false);
      expect('problem' in parseSettings('{"version":1,"fillerWords":"no"}')).toBe(true);
    });

    await it('keep how the main session was shown, and refuse another word for it', async () => {
      const bare = parseSettings('{"version":1}');
      if (!('settings' in bare)) throw new Error('rejected');
      const read = parseSettings(JSON.stringify(withMainFace(bare.settings, 'text')));
      expect('settings' in read && read.settings.mainFace).toBe('text');
      expect('problem' in parseSettings('{"version":1,"mainFace":"page"}')).toBe(true);
    });
  });

  await describe('conversation patience', async () => {
    await it('is normal unless the file says otherwise, and refuses a value it does not know', async () => {
      const bare = parseSettings('{"version":1}');
      if (!('settings' in bare)) throw new Error('rejected');
      expect(conversationPatienceSetting(bare.settings)).toBe('normal');
      for (const patience of ['short', 'normal', 'long'] as const) {
        const parsed = parseSettings(`{"version":1,"conversationPatience":"${patience}"}`);
        if (!('settings' in parsed)) throw new Error('rejected');
        expect(conversationPatienceSetting(parsed.settings)).toBe(patience);
      }
      expect('problem' in parseSettings('{"version":1,"conversationPatience":"endless"}')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"conversationPatience":3}')).toBe(true);
    });

    await it('changes that one key and keeps the rest', async () => {
      const parsed = parseSettings('{"version":1,"conversationIdleSeconds":0}');
      if (!('settings' in parsed)) throw new Error('rejected');
      const next = withConversationPatience(parsed.settings, 'long');
      expect(conversationPatienceSetting(next)).toBe('long');
      expect(next.conversationIdleSeconds).toBe(0);
    });
  });

  await describe('voiceMode (written through 2026-12-09)', async () => {
    await it('is accepted from an older file and carried nowhere: a restart never listens', async () => {
      const parsed = parseSettings('{"version":1,"voiceMode":"hands-free"}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect('voiceMode' in parsed.settings).toBe(false);
      expect(JSON.stringify(parsed.settings).includes('hands-free')).toBe(false);
    });
  });

  await describe('the switches over the agents’ own servers (ADR 0052 point 8)', async () => {
    await it('stores only the ones that are off, and refuses what is no switch', async () => {
      const base = { version: 1, agent: null } as const;
      expect(withAgentMcp(base, { claude: true })).toStrictEqual(base);
      const off = withAgentMcp(base, { claude: false, pi: true });
      expect(off.agentMcp).toStrictEqual({ claude: false });
      const parsed = parseSettings(JSON.stringify(off));
      expect('problem' in parsed ? parsed.problem : parsed.settings.agentMcp).toStrictEqual({
        claude: false,
      });
      expect('problem' in parseSettings('{"version":1,"agentMcp":{"claude":"no"}}')).toBe(true);
      expect(withAgentMcp(off, {}).agentMcp).toBeUndefined();
    });
  });

  await describe('a file written while the messenger existed (through 2026-12-20)', async () => {
    const OLD = JSON.stringify({
      version: 1,
      ownMcp: false,
      lastCwd: '/synthetic/project',
      channel: {
        desktop: { mode: 'notification' },
        active: ['desktop', 'messenger'],
        messenger: {
          command: 'messenger-server',
          args: ['mcp'],
          account: 'synthetic-account',
          peer: 'person@example.test',
          sendTool: 'send',
          waitTool: 'wait',
          requests: { enabled: true, prefix: '/ask', profile: 'p' },
        },
      },
    });

    await it('stays valid, keeps every other setting and drops the messenger', async () => {
      const parsed = parseSettings(OLD);
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings.ownMcp).toBe(false);
      expect(parsed.settings.lastCwd).toBe('/synthetic/project');
      expect(desktopMode(parsed.settings)).toBe('notification');
      expect(parsed.settings.channel?.active).toStrictEqual(['desktop']);
      expect(JSON.stringify(parsed.settings).includes('messenger')).toBe(false);
    });

    await it('is not read as a broken file, so the next save does not replace it with defaults', async () => {
      expect('problem' in parseSettings(OLD)).toBe(false);
      expect('problem' in parseSettings('{"version":1,"channel":{"active":["messenger"]}}')).toBe(false);
    });
  });

  await describe('dictationAutoSend', async () => {
    await it('is absent by default, and remembered as a boolean and nothing else', async () => {
      const bare = parseSettings('{"version":1}');
      if ('problem' in bare) throw new Error(bare.problem);
      expect(bare.settings.dictationAutoSend).toBeUndefined();
      const parsed = parseSettings('{"version":1,"dictationAutoSend":false}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings.dictationAutoSend).toBe(false);
      expect(withDictationAutoSend(parsed.settings, true).dictationAutoSend).toBe(true);
      expect('problem' in parseSettings('{"version":1,"dictationAutoSend":"yes"}')).toBe(true);
    });
  });

  await describe('readAloud', async () => {
    await it('is remembered as a boolean and nothing else', async () => {
      const parsed = parseSettings('{"version":1,"readAloud":true}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings.readAloud).toBe(true);
      expect(withReadAloud(parsed.settings, false).readAloud).toBe(false);
      expect('problem' in parseSettings('{"version":1,"readAloud":"yes"}')).toBe(true);
    });
  });

  await describe('naming (ADR 0039)', async () => {
    await it("defaults to the session's own agent, and that default leaves no entry", async () => {
      expect(namingSetting(DEFAULT_SETTINGS)).toStrictEqual({ agent: 'session' });
      const off = withNamingSetting(DEFAULT_SETTINGS, { agent: 'off' });
      expect(namingSetting(off)).toStrictEqual({ agent: 'off' });
      expect('naming' in withNamingSetting(off, { agent: 'session' })).toBe(false);
    });
    await it('keeps a chosen agent and model, and drops an empty model', async () => {
      const chosen = withNamingSetting(DEFAULT_SETTINGS, {
        agent: 'opencode',
        model: 'ollama-local/qwen4-local',
      });
      expect(chosen.naming).toStrictEqual({ agent: 'opencode', model: 'ollama-local/qwen4-local' });
      expect(withNamingSetting(DEFAULT_SETTINGS, { agent: 'pi', model: '  ' }).naming).toStrictEqual({
        agent: 'pi',
      });
      const parsed = parseSettings(JSON.stringify(chosen));
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(namingSetting(parsed.settings)).toStrictEqual(chosen.naming);
    });
  });

  await describe('speech', async () => {
    await it('keeps a provider with its plain fields and defaults to the local voice', async () => {
      const parsed = parseSettings(
        '{"version":1,"speech":{"provider":"pocket","url":"http://127.0.0.1:8020","voice":"juergen"}}',
      );
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(speechSetting(parsed.settings).url).toBe('http://127.0.0.1:8020');
      expect(speechSetting(DEFAULT_SETTINGS).provider).toBe('local');
      expect('speech' in withSpeech(parsed.settings, { provider: 'local' })).toBe(false);
      expect(withSpeech(DEFAULT_SETTINGS, { provider: 'mistral' }).speech?.provider).toBe('mistral');
    });
    await it('keeps the chosen ElevenLabs voice with its name', async () => {
      const text = '{"version":1,"speech":{"provider":"elevenlabs","voice":"v1","voiceName":"Anna"}}';
      const parsed = parseSettings(text);
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(speechSetting(parsed.settings).voiceName).toBe('Anna');
      expect(speechSetting(parsed.settings).provider).toBe('elevenlabs');
      // A choice made for the voice turns no microphone over.
      expect(hearingSetting(parsed.settings)).toBe(null);
    });
    await it('keeps who hears as a choice of its own', async () => {
      const hearing = (value: unknown) => {
        const file = parseSettings(JSON.stringify({ version: 1, hearing: value }));
        return 'settings' in file ? hearingSetting(file.settings) : 'refused';
      };
      for (const vendor of HEARING_VENDORS) expect(hearing({ provider: vendor })).toBe(vendor);
      expect(hearing(undefined)).toBe(null);
      expect(hearing({ provider: 'local' })).toBe(null);
      expect(hearing({ provider: 'pocket' })).toBe('refused');
      expect(hearing({ provider: 'elbic', apiKey: 'x' })).toBe('refused');
      expect(hearing({ provider: 'elbic', dictation: 'yes' })).toBe('refused');
      // The yes to dictating belongs to the service it was given to.
      const agreed = withDictationAgreed(withHearing(DEFAULT_SETTINGS, 'elbic'), 'elbic');
      expect(dictationAgreed(agreed)).toBe('elbic');
      expect(hearing(agreed.hearing)).toBe('elbic');
      expect(dictationAgreed(withHearing(agreed, 'elbic'))).toBe('elbic');
      expect(dictationAgreed(withHearing(agreed, 'mistral'))).toBe(null);
      expect(dictationAgreed(withDictationAgreed(withHearing(agreed, 'mistral'), 'elbic'))).toBe(null);
      const chosen = withHearing(DEFAULT_SETTINGS, 'elbic');
      expect(chosen.hearing).toStrictEqual({ provider: 'elbic' });
      expect('hearing' in withHearing(chosen, null)).toBe(false);
      expect(speechSetting(chosen).provider).toBe('local');
    });
    await it('refuses an API key and an unknown provider', async () => {
      const keyed = parseSettings('{"version":1,"speech":{"provider":"mistral","apiKey":"x"}}');
      expect('problem' in keyed && keyed.problem.includes('secret-looking')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"speech":{"provider":"cloud"}}')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"speech":{"provider":"pocket","url":3}}')).toBe(true);
    });
  });

  await describe('autoArchiveDays (ADR 0067)', async () => {
    await it('is a week by itself, one of the choices else, and nothing else at all', async () => {
      const of = (text: string) => parseSettings(`{"version":1${text}}`);
      const plain = of('');
      expect('settings' in plain && autoArchiveDays(plain.settings)).toBe(7);
      for (const days of AUTO_ARCHIVE_DAYS) {
        const parsed = of(`,"autoArchiveDays":${days}`);
        expect('settings' in parsed && autoArchiveDays(parsed.settings)).toBe(days);
      }
      for (const wrong of ['1', '-7', '"7"', 'true', 'null', '7.5'])
        expect('problem' in of(`,"autoArchiveDays":${wrong}`)).toBe(true);
      const never = withAutoArchive({ version: 1, agent: null }, 0);
      expect(never.autoArchiveDays).toBe(0);
      expect('autoArchiveDays' in withAutoArchive(never, 7)).toBe(false);
    });
  });

  await describe('autoAfterRestart', async () => {
    await it('is off unless the person switched it on, and off leaves no key', async () => {
      const parsed = parseSettings('{"version":1,"autoAfterRestart":true}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(autoAfterRestart(parsed.settings)).toBe(true);
      expect(autoAfterRestart(withAutoAfterRestart(parsed.settings, false))).toBe(false);
      expect('autoAfterRestart' in withAutoAfterRestart(parsed.settings, false)).toBe(false);
      expect(autoAfterRestart(withAutoAfterRestart({ version: 1, agent: null }, true))).toBe(true);
    });

    await it('refuses anything but true or false', async () => {
      expect('problem' in parseSettings('{"version":1,"autoAfterRestart":"yes"}')).toBe(true);
    });
  });

  await describe('keepArchivedFolders', async () => {
    await it('is off unless the person chose it, and off leaves no key', async () => {
      const parsed = parseSettings('{"version":1,"keepArchivedFolders":true}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(keepsArchivedFolders(parsed.settings)).toBe(true);
      expect('keepArchivedFolders' in withArchivedFoldersKept(parsed.settings, false)).toBe(false);
      expect(keepsArchivedFolders({ version: 1, agent: null })).toBe(false);
      expect(keepsArchivedFolders(withArchivedFoldersKept({ version: 1, agent: null }, true))).toBe(true);
      expect('problem' in parseSettings('{"version":1,"keepArchivedFolders":"yes"}')).toBe(true);
    });
  });

  await describe('lastCwd', async () => {
    const all = () => true;
    const none = () => false;

    await it('keeps an absolute folder and writes it back unchanged', async () => {
      const parsed = parseSettings('{"version":1,"lastCwd":"/synthetic/project"}');
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings.lastCwd).toBe('/synthetic/project');
      expect(withLastCwd(parsed.settings, '/synthetic/other').lastCwd).toBe('/synthetic/other');
    });

    await it('remembers a few folders before it, each once, the newest first', async () => {
      let settings: Settings = DEFAULT_SETTINGS;
      for (const name of ['a', 'b', 'a', 'c', 'c']) settings = withLastCwd(settings, `/synthetic/${name}`);
      expect(settings.lastCwd).toBe('/synthetic/c');
      expect(settings.earlierCwds).toStrictEqual(['/synthetic/a', '/synthetic/b']);
      for (let i = 0; i < 20; i++) settings = withLastCwd(settings, `/synthetic/${i}`);
      expect(settings.earlierCwds!.length).toBe(5);
      expect(settings.earlierCwds![0]).toBe('/synthetic/18');
      const parsed = parseSettings(JSON.stringify(settings));
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings).toStrictEqual(settings);
    });

    await it('a default that is gone gives way to the newest one that is still there', async () => {
      const settings: Settings = {
        ...DEFAULT_SETTINGS,
        lastCwd: '/synthetic/gone',
        earlierCwds: ['/synthetic/gone-too', '/synthetic/there', '/synthetic/older'],
      };
      const there = (path: string) => path === '/synthetic/there' || path === '/synthetic/older';
      expect(defaultFolder(settings, there, none)).toBe('/synthetic/there');
      expect(defaultFolder(settings, all, none)).toBe('/synthetic/gone');
      expect(defaultFolder(settings, none, none)).toBe(null);
      expect(defaultFolder(DEFAULT_SETTINGS, all, none)).toBe(null);
    });

    await it('a worktree that an older version remembered is passed over', async () => {
      const settings = { ...DEFAULT_SETTINGS, lastCwd: '/tree', earlierCwds: ['/tree-2', '/main'] };
      const isTree = (path: string) => path.startsWith('/tree');
      expect(defaultFolder(settings, all, isTree)).toBe('/main');
      expect(defaultFolder(settings, all, all)).toBe(null);
    });

    await it('one folder for all new chats wins, also a worktree, until it is gone', async () => {
      const settings = withStartFolder({ ...DEFAULT_SETTINGS, lastCwd: '/last' }, '/hub');
      expect(defaultFolder(settings, all, all)).toBe('/hub');
      expect(defaultFolder(withLastCwd(settings, '/other'), all, none)).toBe('/hub');
      expect(defaultFolder(settings, (path) => path !== '/hub', none)).toBe('/last');
      const parsed = parseSettings(JSON.stringify(settings));
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings).toStrictEqual(settings);
      expect('startFolder' in withStartFolder(settings, null)).toBe(false);
      expect('problem' in parseSettings('{"version":1,"startFolder":"hub"}')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"startFolder":true}')).toBe(true);
    });

    await it('refuses earlier folders that are no absolute paths', async () => {
      expect('problem' in parseSettings('{"version":1,"earlierCwds":["a"]}')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"earlierCwds":"/a"}')).toBe(true);
    });

    await it('rejects a relative or non-string folder', async () => {
      expect('problem' in parseSettings('{"version":1,"lastCwd":"project"}')).toBe(true);
      expect('problem' in parseSettings('{"version":1,"lastCwd":3}')).toBe(true);
    });
  });

  await describe('newChat', async () => {
    await it('keeps the remembered agent and per-agent options, and drops an empty memory', async () => {
      const parsed = parseSettings(
        '{"version":1,"newChat":{"agent":{"id":"claude","source":"host"},"byAgent":{"claude":{"model":"m"}}}}',
      );
      if ('problem' in parsed) throw new Error(parsed.problem);
      expect(parsed.settings.newChat?.byAgent?.['claude']?.model).toBe('m');
      expect('newChat' in withNewChatMemory(parsed.settings, {})).toBe(false);
      expect('problem' in parseSettings('{"version":1,"newChat":{"grants":[]}}')).toBe(true);
    });
  });

  await describe('channel.desktop.mode', async () => {
    await it('reads either mode next to an agent, or alone', async () => {
      expect(
        parseSettings(
          '{"version":1,"agent":{"id":"opencode","source":"bundled"},"channel":{"desktop":{"mode":"dialog"}}}',
        ),
      ).toStrictEqual({ settings: { ...BUNDLED, channel: { desktop: { mode: 'dialog' } } } });
      expect(parseSettings('{"version":1,"channel":{"desktop":{"mode":"notification"}}}')).toStrictEqual({
        settings: { version: 1, agent: null, channel: { desktop: { mode: 'notification' } } },
      });
    });

    await it('an absent or empty channel is the default, notification', async () => {
      for (const raw of [
        '{"version":1}',
        '{"version":1,"channel":{}}',
        '{"version":1,"channel":{"desktop":{}}}',
      ]) {
        const parsed = parseSettings(raw);
        if ('problem' in parsed) throw new Error(parsed.problem);
        expect(desktopMode(parsed.settings)).toBe('notification');
      }
    });

    await it('refuses an unknown mode and unknown keys, naming the path', async () => {
      expect(problemOf('{"version":1,"channel":{"desktop":{"mode":"popup"}}}')).toContain(
        '"channel.desktop.mode"',
      );
      expect(problemOf('{"version":1,"channel":{"mail":{}}}')).toContain('mail');
      expect(problemOf('{"version":1,"channel":{"desktop":{"mode":"dialog","sound":true}}}')).toContain(
        'sound',
      );
      expect(problemOf('{"version":1,"channel":"dialog"}')).toContain('"channel"');
    });

    await it('a secret-looking key under channel is refused as one', async () => {
      expect(problemOf('{"version":1,"channel":{"desktop":{"token":"x"}}}')).toContain('secret-looking');
    });

    await it('saving one part keeps the other', async () => {
      const both = withDesktopMode(BUNDLED, 'dialog');
      expect(both).toStrictEqual({ ...BUNDLED, channel: { desktop: { mode: 'dialog' } } });
      expect(withAgent(both, null)).toStrictEqual({
        version: 1,
        agent: null,
        channel: { desktop: { mode: 'dialog' } },
      });
      expect(withDesktopMode(withAgent(both, null), 'notification').channel).toStrictEqual({
        desktop: { mode: 'notification' },
      });
    });

    await it('survives a write and a read', async () => {
      await withTempDir((dir) => {
        const file = join(dir, 'settings.json');
        writeSettings(file, withDesktopMode(BUNDLED, 'dialog'));
        expect(desktopMode(readSettings(file).settings)).toBe('dialog');
      });
    });
  });

  await describe('parseChoiceSpec', async () => {
    const known = ['opencode'];

    await it('a bare id is the host install', async () => {
      expect(parseChoiceSpec('opencode', known)).toStrictEqual({
        choice: { id: 'opencode', source: 'host' },
      });
    });

    await it('reads both source suffixes and "none"', async () => {
      expect(parseChoiceSpec('opencode:bundled', known)).toStrictEqual({
        choice: { id: 'opencode', source: 'bundled' },
      });
      expect(parseChoiceSpec('opencode:host', known)).toStrictEqual({
        choice: { id: 'opencode', source: 'host' },
      });
      expect(parseChoiceSpec('none', known)).toStrictEqual({ choice: null });
    });

    await it('refuses an unknown id, an unknown source and extra parts', async () => {
      expect('problem' in parseChoiceSpec('ghost', known)).toBe(true);
      expect('problem' in parseChoiceSpec('opencode:flatpak', known)).toBe(true);
      expect('problem' in parseChoiceSpec('opencode:host:x', known)).toBe(true);
    });
  });

  await describe('readSettings', async () => {
    await it('a missing file is the defaults and no problem', async () => {
      await withTempDir(async (dir) => {
        expect(readSettings(join(dir, 'nope.json'))).toStrictEqual({
          settings: DEFAULT_SETTINGS,
          problem: null,
          problemKind: null,
        });
      });
    });

    await it('a corrupt file is the defaults plus a problem naming the file — not a throw', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        writeFileSync(file, '{ not json');
        const read = readSettings(file);
        expect(read.settings).toStrictEqual(DEFAULT_SETTINGS);
        expect(read.problem).toContain(file);
        expect(read.problem).toContain('using defaults');
      });
    });

    await it('an unreadable path (a directory) is reported, not thrown', async () => {
      await withTempDir(async (dir) => {
        const read = readSettings(dir);
        expect(read.settings).toStrictEqual(DEFAULT_SETTINGS);
        expect(read.problem).toContain('could not be read');
      });
    });

    await it('an unknown version and a secret-looking key fall back and are reported', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        writeFileSync(file, '{"version":9}');
        expect(readSettings(file).problem).toContain('version 9');
        writeFileSync(file, '{"version":1,"token":"x"}');
        const read = readSettings(file);
        expect(read.settings).toStrictEqual(DEFAULT_SETTINGS);
        expect(read.problem).toContain('secret-looking');
      });
    });
  });

  await describe('writeSettings', async () => {
    await it('round-trips through readSettings', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        writeSettings(file, BUNDLED);
        expect(readSettings(file)).toStrictEqual({ settings: BUNDLED, problem: null, problemKind: null });
        writeSettings(file, DEFAULT_SETTINGS);
        expect(readSettings(file).settings).toStrictEqual(DEFAULT_SETTINGS);
      });
    });

    await it('the file is 0600 and a directory it creates is 0700', async () => {
      await withTempDir(async (dir) => {
        const sub = join(dir, 'fresh', 'lotsman');
        const file = join(sub, 'settings.json');
        writeSettings(file, BUNDLED);
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(statSync(sub).mode & 0o777).toBe(0o700);
      });
    });

    await it('is 0600 even when the process umask is open, and rewriting keeps it', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        const before = process.umask(0);
        try {
          writeSettings(file, BUNDLED);
          writeSettings(file, DEFAULT_SETTINGS);
        } finally {
          process.umask(before);
        }
        expect(statSync(file).mode & 0o777).toBe(0o600);
      });
    });

    await it("leaves an existing directory's mode alone", async () => {
      await withTempDir(async (dir) => {
        const shared = join(dir, 'shared');
        mkdirSync(shared, { mode: 0o755 });
        // mkdir's mode is cut by the umask, so set it explicitly.
        chmodSync(shared, 0o755);
        writeSettings(join(shared, 'settings.json'), BUNDLED);
        expect(statSync(shared).mode & 0o777).toBe(0o755);
      });
    });

    await it('writes through a temp file: only the target remains, and it is complete JSON', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        writeSettings(file, BUNDLED);
        expect(readdirSync(dir)).toStrictEqual(['settings.json']);
        expect(JSON.parse(readFileSync(file, 'utf8'))).toStrictEqual(BUNDLED);
      });
    });

    await it('a failed write throws and leaves no temp file behind', async () => {
      await withTempDir(async (dir) => {
        const target = join(dir, 'settings.json');
        mkdirSync(join(target, 'occupied'), { recursive: true });
        let threw = false;
        try {
          writeSettings(target, BUNDLED);
        } catch {
          threw = true;
        }
        expect(threw).toBe(true);
        expect(readdirSync(dir)).toStrictEqual(['settings.json']);
      });
    });
  });

  await describe('the problem kind', async () => {
    await it('a higher version number is newer-version, even with keys this lotsman lacks', async () => {
      expect(kindOf('{"version":2,"agent":null}')).toBe('newer-version');
      expect(kindOf('{"version":9,"theme":"dark"}')).toBe('newer-version');
      expect(kindOf('{"version":9,"token":"x"}')).toBe('newer-version');
    });

    await it('every other problem is invalid', async () => {
      expect(kindOf('{ nope')).toBe('invalid');
      expect(kindOf('[]')).toBe('invalid');
      expect(kindOf('{"agent":null}')).toBe('invalid');
      expect(kindOf('{"version":"2"}')).toBe('invalid');
      expect(kindOf('{"version":0}')).toBe('invalid');
      expect(kindOf('{"version":1,"token":"x"}')).toBe('invalid');
      expect(kindOf('{"version":1,"agent":{"id":"a","source":"flatpak"}}')).toBe('invalid');
    });

    await it('readSettings carries the kind; unreadable is its own', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        writeFileSync(file, '{"version":9,"agent":null}');
        expect(readSettings(file).problemKind).toBe('newer-version');
        writeFileSync(file, '{ not json');
        expect(readSettings(file).problemKind).toBe('invalid');
        expect(readSettings(dir).problemKind).toBe('unreadable');
      });
    });
  });

  await describe('saveDecision', async () => {
    await it('writes over a clean file, backs up an invalid one, refuses the rest', async () => {
      expect(saveDecision(null)).toBe('write');
      expect(saveDecision('invalid')).toBe('backup-then-write');
      expect(saveDecision('newer-version')).toBe('refuse');
      expect(saveDecision('unreadable')).toBe('refuse');
    });
  });

  await describe('saveSettings', async () => {
    await it('a clean or missing file is written with no backup', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        expect(saveSettings(file, BUNDLED)).toStrictEqual({ backup: null });
        expect(saveSettings(file, DEFAULT_SETTINGS)).toStrictEqual({ backup: null });
        expect(readdirSync(dir)).toStrictEqual(['settings.json']);
      });
    });

    await it('a newer-version file is refused and left byte for byte as it was', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        const text = '{"version":9,"agent":null,"theme":"dark"}\n';
        writeFileSync(file, text);
        let message = '';
        try {
          saveSettings(file, BUNDLED);
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(message).toContain('not overwriting');
        expect(readFileSync(file, 'utf8')).toBe(text);
        expect(readdirSync(dir)).toStrictEqual(['settings.json']);
      });
    });

    await it('an invalid file is moved to .bak (0600, replacing an older one), then the choice is written', async () => {
      await withTempDir(async (dir) => {
        const file = join(dir, 'settings.json');
        const bak = backupPath(file);
        expect(bak).toBe(`${file}.bak`);
        writeFileSync(bak, 'an older copy');
        writeFileSync(file, '{"version":1,"token":"x"}', { mode: 0o644 });
        expect(saveSettings(file, BUNDLED)).toStrictEqual({ backup: bak });
        expect(readFileSync(bak, 'utf8')).toBe('{"version":1,"token":"x"}');
        expect(statSync(bak).mode & 0o777).toBe(0o600);
        expect(readSettings(file)).toStrictEqual({ settings: BUNDLED, problem: null, problemKind: null });
        expect(readdirSync(dir).sort()).toStrictEqual(['settings.json', 'settings.json.bak']);
      });
    });
  });
};
