/**
 * The main session's own facts (ADR 0021 stage 3): the pin file, the token in the MCP entry, the role,
 * the folder, the agent's mode, the notice delivery, the roots entry, the settings write, and the desk's
 * stage-3 additions (limits read per call, the main session never held by itself). Synthetic only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { McpServer } from '@lotsman/acp';
import type { SessionConfigOption } from '@lotsman/acp/types';
import { modelInUse } from '@lotsman/core';
import { newSession } from '@lotsman/session';

import { MAIN_TOKEN_ENV, proofOf, SESSION_TOKEN_ENV } from '../../../src/core/control-inbox.ts';
import {
  agentModeOf,
  formatRoots,
  MAIN_PIN_FILE,
  MAIN_SESSION_ROLE,
  mainSessionCwd,
  mainTurnContext,
  mintMainToken,
  noticeDelivery,
  parseMainPins,
  parseRootsText,
  readMainPins,
  withMainToken,
  withSessionToken,
  writeMainPin,
} from '../../../src/core/main-session.ts';
import { SessionDesk, type MainSessionLimits, type SessionHost } from '../../../src/core/session-desk.ts';
import { DEFAULT_SETTINGS, parseSettings, withMainSession } from '../../../src/core/settings.ts';
import { sourceOf } from '../../support/session-source.ts';

const AT = '2026-12-01T10:00:00.000Z';

function temp<T>(body: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-main-'));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const own = (env: { name: string; value: string }[] = []): McpServer => ({
  name: 'lotsman',
  command: '/synthetic/lotsman',
  args: ['mcp'],
  env,
});

const select = (id: string, category: string, current: string, values: string[]): SessionConfigOption =>
  ({
    id,
    name: id,
    type: 'select',
    category,
    currentValue: current,
    options: values.map((value) => ({ value, name: value })),
  }) as unknown as SessionConfigOption;

/** A host with nothing in it: the desk tests here only reach the parts that read no session. */
function emptyHost(records: ReturnType<typeof newSession>[] = []): SessionHost {
  return {
    ...sourceOf(() => records),
    record: (id) => records.find((candidate) => candidate.id === id),
    live: () => null,
    specContext: () => ({
      agents: [{ id: 'alpha', source: 'host', label: 'Alpha' }],
      defaultMode: 'manual',
      defaultCwd: '/synthetic',
      exists: () => true,
    }),
    start: async () => null,
    send: () => 'sent',
    cancel: () => false,
    end: async () => {},
    room: () => ({ enough: true, available: 4 * 1024 ** 3 }),
    agentMode: () => null,
    mainModel: () => null,
    dataTier: () => null,
    offered: () => null,
    rename: () => {},
    reset: () => {},
  };
}

export default async () => {
  await describe('main session: the pin', async () => {
    await it('writes one session per profile, 0600, and reads it back', async () => {
      temp((dir) => {
        const file = join(dir, 'state', MAIN_PIN_FILE);
        expect(Object.keys(readMainPins(file)).length).toBe(0);
        writeMainPin(file, 'default', 'ses_main_1');
        writeMainPin(file, 'work', 'ses_main_2');
        expect(readMainPins(file)['default']).toBe('ses_main_1');
        expect(readMainPins(file)['work']).toBe('ses_main_2');
        expect(statSync(file).mode & 0o777).toBe(0o600);
        writeMainPin(file, 'default', null);
        expect(readMainPins(file)['default']).toBe(undefined);
        expect(readMainPins(file)['work']).toBe('ses_main_2');
      });
    });

    await it('holds only ids: nothing that could read as a grant', async () => {
      temp((dir) => {
        const file = join(dir, MAIN_PIN_FILE);
        writeMainPin(file, 'default', 'ses_main_1');
        const text = readFileSync(file, 'utf8');
        expect(/allow|permission|grant|token|capabilit|policy/i.test(text)).toBe(false);
      });
    });

    await it('reads a corrupt or odd file as no pins, and drops entries that are not ids', async () => {
      expect(Object.keys(parseMainPins(null)).length).toBe(0);
      expect(Object.keys(parseMainPins({ sessions: [] })).length).toBe(0);
      const pins = parseMainPins({ version: 1, sessions: { default: 'ses_1', bad: 7, empty: '' } });
      expect(Object.keys(pins).join()).toBe('default');
      temp((dir) => expect(Object.keys(readMainPins(join(dir, 'missing.json'))).length).toBe(0));
    });
  });

  await describe('main session: the token', async () => {
    await it('is 256 random bits, different every time', async () => {
      const one = mintMainToken();
      expect(/^[0-9a-f]{64}$/.test(one)).toBe(true);
      expect(mintMainToken() === one).toBe(false);
    });

    await it("goes into Lotsman's own server only, replacing an older one", async () => {
      const other: McpServer = { name: 'curlew', command: '/synthetic/curlew', args: [], env: [] };
      const servers = withMainToken(
        [
          other,
          own([
            { name: 'LOTSMAN_STATE_DIR', value: '/synthetic/state' },
            { name: MAIN_TOKEN_ENV, value: 'old' },
          ]),
        ],
        'synthetic-token',
      );
      expect(servers[0]).toBe(other);
      const mine = servers[1] as { env: { name: string; value: string }[] };
      expect(mine.env.filter((variable) => variable.name === MAIN_TOKEN_ENV).length).toBe(1);
      expect(mine.env.find((variable) => variable.name === MAIN_TOKEN_ENV)?.value).toBe('synthetic-token');
      expect(mine.env[0]?.name).toBe('LOTSMAN_STATE_DIR');
    });

    await it("a session's own token replaces a main token in Lotsman's server (ADR 0023)", async () => {
      const servers = withSessionToken([own([{ name: MAIN_TOKEN_ENV, value: 'old' }])], 'synthetic-session');
      const mine = servers[0] as { env: { name: string; value: string }[] };
      expect(mine.env).toStrictEqual([{ name: SESSION_TOKEN_ENV, value: 'synthetic-session' }]);
    });

    await it('is not added when the list has no server of Lotsman', async () => {
      const servers = withMainToken(
        [{ type: 'http', name: 'lotsman', url: 'http://synthetic', headers: [] }],
        'x',
      );
      expect(JSON.stringify(servers).includes(MAIN_TOKEN_ENV)).toBe(false);
      expect(withMainToken([], 'x').length).toBe(0);
    });
  });

  await describe('main session: role, folder, agent facts', async () => {
    await it('puts the role first and the voice instruction after it', async () => {
      expect(mainTurnContext(null)).toBe(MAIN_SESSION_ROLE);
      expect(mainTurnContext('Speak.')).toBe(`${MAIN_SESSION_ROLE}\n\nSpeak.`);
      expect(MAIN_SESSION_ROLE.includes('one or two sentences')).toBe(true);
    });

    await it('works in its own folder unless settings name one', async () => {
      expect(mainSessionCwd(undefined, '/synthetic/data')).toBe('/synthetic/data/main');
      expect(mainSessionCwd({ cwd: '/synthetic/elsewhere' }, '/synthetic/data')).toBe('/synthetic/elsewhere');
    });

    await it("reads the agent's mode and model from its options, or says it cannot", async () => {
      const options = [
        select('model', 'model', 'big-model', ['big-model', 'small-model']),
        select('mode', 'mode', 'default', ['default', 'bypassPermissions']),
      ];
      expect(agentModeOf(options)).toBe('default');
      expect(modelInUse(options)).toBe('big-model');
      expect(agentModeOf(null)).toBe(null);
      expect(modelInUse(null)).toBe(null);
      expect(agentModeOf([options[0]!])).toBe(null);
    });
  });

  await describe('main session: notices', async () => {
    await it('are sent when it is idle, wait while it works, and wake it when retired', async () => {
      expect(noticeDelivery({ status: 'idle' })).toBe('send');
      expect(noticeDelivery({ status: 'failed', failure: 'start' })).toBe('send');
      expect(noticeDelivery({ status: 'running' })).toBe('wait');
      expect(noticeDelivery({ status: 'waiting' })).toBe('wait');
      expect(noticeDelivery(null)).toBe('wake');
    });
  });

  await describe('main session: settings', async () => {
    await it('parses the roots entry and refuses a relative path', async () => {
      expect((parseRootsText(' /a : /b/c ::') as string[]).join()).toBe('/a,/b/c');
      expect((parseRootsText('') as string[]).length).toBe(0);
      expect((parseRootsText('/a:rel') as { problem: string }).problem).toBe('rel');
      expect(formatRoots(['/a', '/b'])).toBe('/a:/b');
    });

    await it('writes one entry, removes an empty one, and reads back what it wrote', async () => {
      const set = withMainSession(DEFAULT_SETTINGS, 'default', { roots: ['/synthetic'], maxChildren: 3 });
      const parsed = parseSettings(JSON.stringify(set));
      expect('settings' in parsed && parsed.settings.mainSession?.['default']?.maxChildren).toBe(3);
      const cleared = withMainSession(set, 'default', {});
      expect(cleared.mainSession).toBe(undefined);
    });
  });

  await describe('session desk: what the voice is told (ADR 0061)', async () => {
    await it('each event as a fact, whom it concerns, and what still works for whom', async () => {
      const at = (id: string, parent?: string) => ({
        ...newSession({ id, agent: 'alpha', cwd: '/synthetic', title: id, at: AT }),
        ...(parent ? { parent } : {}),
      });
      const now = new Map<string, string>();
      const events: string[] = [];
      const desk = new SessionDesk({
        host: {
          ...emptyHost([at('main'), at('child', 'main'), at('grandchild', 'child'), at('own')]),
          live: (id) => {
            const status = now.get(id);
            return status === undefined ? null : ({ status } as ReturnType<SessionHost['live']>);
          },
        },
        token: 't',
        mainId: () => 'main',
        limits: { roots: [], maxChildren: 2, askBeforeStart: false },
        onEvent: (holder, id, title, event) => events.push(`${holder}: ${id} ${title} ${event.type}`),
      });
      const go = (id: string, status: string) => {
        now.set(id, status);
        desk.observe(id);
      };
      for (const id of ['child', 'grandchild', 'own']) go(id, 'running');
      expect(desk.workingFor('main')).toStrictEqual(['child']);
      expect(desk.workingFor('child')).toStrictEqual(['grandchild']);
      go('grandchild', 'waiting');
      expect(desk.workingFor('child')).toStrictEqual(['grandchild']);
      for (const id of ['child', 'grandchild', 'own']) go(id, 'idle');
      expect(desk.workingFor('main').length).toBe(0);
      expect(events).toStrictEqual([
        'child: grandchild grandchild waiting',
        'main: child child finished',
        'child: grandchild grandchild finished',
      ]);
      // The person answered before the holder was told that it waits: nothing is left to tell.
      desk.takeNotices('main');
      go('child', 'running');
      go('child', 'waiting');
      expect(desk.noticeHolders().includes('main')).toBe(true);
      go('child', 'running');
      expect(desk.noticeHolders().includes('main')).toBe(false);
      expect(desk.isBelow('grandchild', 'main')).toBe(true);
      expect(desk.isBelow('child', 'grandchild')).toBe(false);
      expect(desk.isBelow('own', 'main')).toBe(false);
    });
  });

  await describe('session desk: what a restart must not lose (ADR 0045)', async () => {
    const parent = newSession({
      id: 'ses_parent',
      agent: 'alpha',
      cwd: '/synthetic',
      title: 'Parent',
      at: AT,
    });
    const child = {
      ...newSession({ id: 'ses_child', agent: 'alpha', cwd: '/synthetic', title: 'Child', at: AT }),
      parent: 'ses_parent',
    };
    const desk = (status: 'running' | null) =>
      new SessionDesk({
        host: {
          ...emptyHost([parent, child]),
          live: () => (status === null ? null : ({ status } as ReturnType<SessionHost['live']>)),
        },
        token: 't',
        limits: { roots: [], maxChildren: 2, askBeforeStart: false },
      });

    await it('names the sub-sessions a parent waits for', async () => {
      const running = desk('running');
      expect(running.state.awaited).toStrictEqual([]);
      running.observe('ses_child');
      expect(running.state).toStrictEqual({ awaited: ['ses_child'], notices: {} });
    });

    await it('the end of one that worked under the last window still reaches its parent', async () => {
      const next = desk(null);
      next.awaitEnd('ses_child');
      next.awaitEnd('ses_parent');
      next.observe('ses_child');
      next.observe('ses_parent');
      expect(next.noticeHolders()).toStrictEqual(['ses_parent']);
      expect(next.takeNotices('ses_parent')).toContain('Child');
    });

    await it('messages for a session that waits to be continued are kept, each of them', async () => {
      const next = desk(null);
      next.holdMessage('ses_parent', 'First synthetic message.');
      next.holdMessage('ses_parent', 'Second synthetic message.');
      expect(next.state.notices['ses_parent']?.length).toBe(2);
      const text = next.takeNotices('ses_parent') ?? '';
      expect(text).toContain('First');
      expect(text).toContain('Second');
    });

    await it('a parent learns that the folder is gone and that a question was open, not which', async () => {
      const next = desk(null);
      next.notContinued('ses_child', { folder: '/synthetic/tree', asked: true });
      const text = next.takeNotices('ses_parent') ?? '';
      expect(text).toContain('ses_child');
      expect(text).toContain('/synthetic/tree');
      expect(text).toContain('was not answered');
      for (const way of ['create the folder again', 'new session']) expect(text).toContain(way);
      next.notContinued('ses_child', { asked: true });
      expect((next.takeNotices('ses_parent') ?? '').includes('folder')).toBe(false);
    });

    await it('undelivered notices come back beside newer ones', async () => {
      const next = desk(null);
      next.restoreNotices({ ses_parent: ['Synthetic notice.'] });
      next.notContinued('ses_child');
      next.notContinued('ses_parent');
      expect(next.state.notices['ses_parent']?.length).toBe(2);
      const text = next.takeNotices('ses_parent') ?? '';
      expect(text).toContain('Synthetic notice.');
      expect(text).toContain('is not being continued');
      expect(next.noticesPending).toBe(false);
    });
  });

  await describe('main session: the desk', async () => {
    await it('reads the limits on every call', async () => {
      let limits: MainSessionLimits = { roots: [], maxChildren: 0, askBeforeStart: false };
      const desk = new SessionDesk({ host: emptyHost(), token: 't', limits: () => limits });
      const start = (id: string) =>
        desk.handle({
          id,
          kind: 'session_start',
          at: 0,
          args: { settings: { agent: 'alpha', cwd: '/synthetic' }, prompt: 'Hi.' },
          proof: proofOf('t', id),
        });
      expect((await start('r1')).text.includes('limit of 0')).toBe(true);
      limits = { roots: [], maxChildren: 1, askBeforeStart: false };
      expect((await start('r2')).text.includes('limit of')).toBe(false);
    });

    await it('never hands the main session over or subscribes it to itself', async () => {
      const main = newSession({ id: 'ses_main', agent: 'alpha', cwd: '/synthetic', title: 'Main', at: AT });
      const desk = new SessionDesk({
        host: emptyHost([main]),
        token: 't',
        limits: { roots: [], maxChildren: 2, askBeforeStart: false },
        mainId: () => 'ses_main',
      });
      desk.handOver('ses_main');
      desk.subscribe('ses_main');
      expect(desk.interest('ses_main')).toBe(null);
      desk.subscribe('ses_other');
      expect(desk.interest('ses_other')).toBe('subscribed');
      desk.handOver('ses_other');
      expect(desk.interest('ses_other')).toBe('held');
      desk.subscribe('ses_other');
      expect(desk.interest('ses_other')).toBe('held');
      expect(desk.noticesPending).toBe(false);
    });
  });
};
