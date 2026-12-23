/**
 * The model and effort a person picked in a chat belong to that chat (ADR 0049): they survive the end of
 * the agent process, wait while no agent runs, and never bring an agent's mode back.
 *
 * Every process is a new `FixtureAgent` on the agent's own defaults, as a real adapter starts.
 */
import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp/client';
import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  AgentSession,
  HostedSession,
  LinkCaller,
  OPENCODE_COMMAND,
  SessionService,
  applyWanted,
  boundSession,
  connectLink,
  listenLink,
  remoteBackends,
  originLine,
  reportedIn,
  serveHostLink,
  type AgentSessionOptions,
  type BoundSession,
} from '@lotsman/core';
import {
  newSession,
  withReported,
  withWanted,
  type SessionRecord,
  type WantedSettings,
} from '@lotsman/session';

import {
  FixtureAgent,
  opencodeConfigOptions,
  type FixtureAgentOptions,
} from '../../support/fixture-agent.ts';

const A: BoundSession = { id: 'ses_fixture_keep_a', cwd: '/fixture' };
const B: BoundSession = { id: 'ses_fixture_keep_b', cwd: '/fixture' };
const SONNET = 'openrouter/anthropic/claude-sonnet-5.5';
const CODEX = 'github-copilot/gpt-5.5-codex';

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 2000 && !done(); i += 1) await new Promise((r) => setTimeout(r, 1));
  if (!done()) throw new Error('the condition never came true');
};

/** `perProcess` gives the options of the first, second… process; the last one repeats. */
function chat(perProcess: FixtureAgentOptions[] = [{}], extra: Partial<AgentSessionOptions> = {}) {
  const agents: FixtureAgent[] = [];
  const saved: { id: string; wanted: WantedSettings }[] = [];
  const reported: { id: string; reported: WantedSettings }[] = [];
  const created: SessionRecord[] = [];
  const open: AgentSessionOptions['open'] = async (o) => {
    const agent = new FixtureAgent(perProcess[Math.min(agents.length, perProcess.length - 1)]);
    agents.push(agent);
    const client = new AcpClient({ transport: agent.transport, gate: o.gate });
    await client.initialize();
    return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
  };
  const options: AgentSessionOptions = {
    command: OPENCODE_COMMAND,
    events: { onSnapshot: () => undefined, onEntries: () => undefined },
    create: (record) => void created.push(record),
    saveWanted: (id, wanted) => void saved.push({ id, wanted }),
    saveReported: (id, values) => void reported.push({ id, reported: values }),
    configCache: { read: () => opencodeConfigOptions(), write: () => undefined },
    open,
    ...extra,
  };
  return { session: new AgentSession(options), options, agents, saved, reported, created };
}

/** What the agent was asked, in order: `effort=high`, then `prompt`. */
const asked = (agent: FixtureAgent | undefined): string[] =>
  (agent?.sent ?? []).flatMap(({ method, params }) => {
    if (method === 'session/prompt') return ['prompt'];
    if (method !== 'session/set_config_option') return [];
    const { configId, value } = params as { configId: string; value: unknown };
    return [`${configId}=${String(value)}`];
  });

/** The value the row shows for a control. */
const shown = (session: AgentSession, id: string): string | undefined => {
  const control = session.configRow.controls.find((candidate) => candidate.id === id);
  return control?.values[control.selected]?.value;
};

const bound = (session: BoundSession, wanted: WantedSettings): BoundSession => ({ ...session, wanted });

export default async () => {
  await describe('kept options — a new agent process', async () => {
    await it('gets the effort the person picked before the prompt goes out', async () => {
      const { session, agents, saved } = chat();
      session.bind(A);
      await session.prompt('one');
      await session.setConfigOption('effort', 'high');
      expect(saved).toStrictEqual([{ id: A.id, wanted: { effort: 'high' } }]);
      await session.restartAgent();
      await session.prompt('two');
      expect(agents.length).toBe(2);
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
      // Sent once per process, not once per prompt.
      await session.prompt('three');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt', 'prompt']);
    });

    await it('a chat opened from its record (idle end, app restart) puts the wish to its agent', async () => {
      const { session, agents, saved } = chat();
      session.bind(bound(A, { effort: 'high' }));
      await session.prompt('hello');
      expect(asked(agents[0])).toStrictEqual(['effort=high', 'prompt']);
      expect(shown(session, 'effort')).toBe('high');
      expect(saved).toStrictEqual([]);
    });

    await it('an agent that died during a turn is replaced by one that gets it as well', async () => {
      const { session, agents } = chat([{ holdTurn: true }, {}]);
      session.bind(bound(A, { effort: 'high' }));
      const turn = session.prompt('one');
      await until(() => asked(agents[0]).includes('prompt'));
      agents[0]!.vanish();
      await turn;
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
    });

    await it('a pick the dying agent never answered waits for the next one', async () => {
      const { session, agents, saved } = chat([{ holdConfigAnswer: true }, {}]);
      session.bind(A);
      await session.prompt('one');
      const pick = session.setConfigOption('effort', 'high');
      await until(() => asked(agents[0]).includes('effort=high'));
      agents[0]!.vanish();
      await pick;
      expect(saved).toStrictEqual([{ id: A.id, wanted: { effort: 'high' } }]);
      await session.restartAgent();
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
    });

    await it('model first: the effort is judged by the levels of the wished model', async () => {
      // The default model has no `ultra`; the wished one does.
      const effortsByModel = { [CODEX]: ['low', 'ultra'] };
      const { session, agents } = chat([{ effortsByModel }]);
      session.bind(bound(A, { model: CODEX, effort: 'ultra' }));
      await session.prompt('hello');
      expect(asked(agents[0])).toStrictEqual([`model=${CODEX}`, 'effort=ultra', 'prompt']);
      expect(session.configRow.error).toBe(null);
    });

    await it('after a pick of another model the wished effort is put to that model again', async () => {
      const effortsByModel = { [CODEX]: ['low', 'high'], [SONNET]: ['low'] };
      const { session, agents, saved } = chat([{ effortsByModel }]);
      session.bind(bound(A, { effort: 'high' }));
      await session.prompt('hello');
      await session.setConfigOption('model', CODEX);
      expect(asked(agents[0])).toStrictEqual(['effort=high', 'prompt', `model=${CODEX}`, 'effort=high']);
      // A model without that level: its own stands, the row says so, and the wish stays on record.
      await session.setConfigOption('model', SONNET);
      expect(shown(session, 'effort')).toBe('default');
      expect(session.configRow.error ?? '').toContain('high');
      expect(saved.at(-1)?.wanted).toStrictEqual({ model: SONNET, effort: 'high' });
    });

    await it('a value no longer offered: the agent’s stands, the row says so, the wish is kept', async () => {
      const { session, agents, saved } = chat();
      session.bind(bound(A, { model: 'vendor/withdrawn', effort: 'high' }));
      await session.prompt('hello');
      expect(asked(agents[0])).toStrictEqual(['effort=high', 'prompt']);
      expect(shown(session, 'model')).toBe('openrouter/openai/gpt-6.1-sol');
      expect(session.configRow.error ?? '').toContain('vendor/withdrawn');
      expect(saved).toStrictEqual([]);
    });

    await it('two chats on one agent do not mix', async () => {
      const { session, agents, saved } = chat();
      session.bind(A);
      await session.prompt('a');
      await session.setConfigOption('effort', 'high');
      session.bind(B);
      await session.prompt('b');
      // B has no wish, so nothing is set for it.
      expect(asked(agents[0])).toStrictEqual(['prompt', 'effort=high', 'prompt']);
      await session.setConfigOption('effort', 'low');
      session.bind(A);
      await session.prompt('a again');
      expect(asked(agents[0]).slice(-2)).toStrictEqual(['effort=high', 'prompt']);
      expect(saved).toStrictEqual([
        { id: A.id, wanted: { effort: 'high' } },
        { id: B.id, wanted: { effort: 'low' } },
      ]);
    });
  });

  await describe('kept options — before the agent runs', async () => {
    await it('an opened chat shows its settings, takes a pick, and starts nothing', async () => {
      const { session, agents, saved } = chat();
      session.bind(bound(A, { effort: 'low' }));
      // Model and effort only: the agent's mode is not known here, and no pick of it may wait.
      expect(session.configRow.controls.map((control) => control.id)).toStrictEqual(['model', 'effort']);
      expect(shown(session, 'effort')).toBe('low');
      await session.setConfigOption('effort', 'high');
      await session.setConfigOption('model', CODEX);
      expect(shown(session, 'effort')).toBe('high');
      expect(shown(session, 'model')).toBe(CODEX);
      expect(agents.length).toBe(0);
      expect(saved.at(-1)?.wanted).toStrictEqual({ model: CODEX, effort: 'high' });
      await session.prompt('go');
      expect(asked(agents[0])).toStrictEqual([`model=${CODEX}`, 'effort=high', 'prompt']);
    });

    await it('shows a wish the cached list does not have, by its id', async () => {
      const { session } = chat();
      session.bind(bound(A, { model: 'vendor/other' }));
      expect(shown(session, 'model')).toBe('vendor/other');
    });

    await it('"default" waits, is sent, and is then forgotten', async () => {
      const wishing: SessionConfigOption[] = opencodeConfigOptions().map((option) =>
        option.id === 'effort' ? ({ ...option, currentValue: 'medium' } as SessionConfigOption) : option,
      );
      const { session, agents, saved } = chat([{ configOptions: wishing }]);
      session.bind(bound(A, { effort: 'high' }));
      await session.setConfigOption('effort', 'default');
      expect(saved.at(-1)?.wanted).toStrictEqual({ effort: 'default' });
      await session.prompt('go');
      expect(asked(agents[0])).toStrictEqual(['effort=default', 'prompt']);
      expect(saved.at(-1)?.wanted).toStrictEqual({});
    });
  });

  await describe('kept options — a chat that comes back on something else', async () => {
    const OWN = 'openrouter/openai/gpt-6.1-sol';
    /** The lines about it, as the transcript gets them. */
    const told = (perProcess: FixtureAgentOptions[] = [{}]) => {
      const lines: string[] = [];
      const made = chat(perProcess, {
        append: (_id, entries) =>
          void lines.push(...entries.flatMap(({ notice }) => (notice?.before ? [notice.title] : []))),
      });
      return { ...made, lines };
    };
    const on = (id: string, value: string): SessionConfigOption[] =>
      opencodeConfigOptions().map((option) =>
        option.id === id ? ({ ...option, currentValue: value } as SessionConfigOption) : option,
      );

    await it('says once what it was and what it is, and sets nothing', async () => {
      const { session, agents, saved, lines } = told();
      session.bind({ ...A, reported: { model: SONNET, effort: 'high' } });
      await session.prompt('one');
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain('claude-sonnet-5.5');
      expect(lines[0]).toContain('gpt-6.1-sol');
      await session.prompt('two');
      await session.restartAgent();
      await session.prompt('three');
      expect(lines.length).toBe(1);
      expect(asked(agents[0])).toStrictEqual(['prompt', 'prompt']);
      expect(saved).toStrictEqual([]);
    });

    await it('says it of the effort when the model is the same', async () => {
      const { session, lines } = told([{ configOptions: on('effort', 'low') }]);
      session.bind({ ...A, reported: { model: OWN, effort: 'high' } });
      await session.prompt('one');
      expect(lines.length).toBe(1);
      expect(lines[0]).toContain('effort');
    });

    await it('says nothing when it is the same, was never known, or a pick decides', async () => {
      const same = told([{ configOptions: on('effort', 'low') }]);
      same.session.bind({ ...A, reported: { model: OWN, effort: 'low' } });
      await same.session.prompt('one');
      const unknown = told();
      unknown.session.bind(A);
      await unknown.session.prompt('one');
      const picked = told();
      picked.session.bind({ ...A, wanted: { model: CODEX }, reported: { model: SONNET, effort: 'high' } });
      await picked.session.prompt('one');
      expect([...same.lines, ...unknown.lines, ...picked.lines]).toStrictEqual([]);
    });

    await it('a pick of "default" while it rested is a pick as well', async () => {
      const { session, lines } = told([{ configOptions: on('effort', 'medium') }]);
      session.bind({ ...A, reported: { model: OWN, effort: 'high' } });
      await session.setConfigOption('effort', 'default');
      await session.prompt('one');
      expect(lines).toStrictEqual([]);
    });

    await it('"default" that stands for the model it ran on is no change', async () => {
      const options = [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default (recommended)', description: 'Large 2' },
            { value: 'large', name: 'Large 2' },
            { value: 'small', name: 'Small 1' },
          ],
        },
      ] as unknown as SessionConfigOption[];
      const same = told([{ configOptions: options }]);
      same.session.bind({ ...A, reported: { model: 'large' } });
      await same.session.prompt('one');
      expect(same.lines).toStrictEqual([]);
      const other = told([{ configOptions: options }]);
      other.session.bind({ ...A, reported: { model: 'small' } });
      await other.session.prompt('one');
      expect(other.lines.length).toBe(1);
      expect(other.lines[0]).toContain('Small 1');
      expect(other.lines[0]).toContain('Large 2');
    });
  });

  await describe('kept options — what a resting chat last ran on', async () => {
    const DEFAULT_MODEL = 'openrouter/openai/gpt-6.1-sol';
    /** What a new chat starts with here: another model and effort than this chat's agent reported. */
    const newChat = (): SessionConfigOption[] =>
      opencodeConfigOptions().map((option) =>
        option.id === 'model'
          ? ({ ...option, currentValue: SONNET } as SessionConfigOption)
          : option.id === 'effort'
            ? ({ ...option, currentValue: 'low' } as SessionConfigOption)
            : option,
      );
    const cached = { configCache: { read: newChat, write: () => undefined } };

    await it('shows what its agent last reported, never what a new chat starts with', async () => {
      const { session, agents } = chat([{}], cached);
      session.bind({ ...A, wanted: { effort: 'high' }, reported: { model: DEFAULT_MODEL, effort: 'low' } });
      expect(shown(session, 'model')).toBe(DEFAULT_MODEL);
      // What the person picked is what the next message is put to, so it wins over the observation.
      expect(shown(session, 'effort')).toBe('high');
      expect(agents.length).toBe(0);
    });

    await it('claims no value when nothing was ever reported, and still takes a pick', async () => {
      const { session, agents } = chat([{}], cached);
      session.bind(bound(A, { effort: 'high' }));
      const model = session.configRow.controls.find((control) => control.id === 'model');
      expect(model?.selected).toBe(-1);
      expect(model?.placeholder).toBe('Not known yet');
      expect(shown(session, 'effort')).toBe('high');
      // Also the value a new chat starts with: it is a pick like any other.
      await session.setConfigOption('model', SONNET);
      expect(shown(session, 'model')).toBe(SONNET);
      await session.prompt('go');
      expect(asked(agents[0])).toStrictEqual([`model=${SONNET}`, 'effort=high', 'prompt']);
    });

    await it('is written once per change, after the wishes were put, and never sent', async () => {
      const { session, agents, saved, reported } = chat([{}, {}], cached);
      session.bind(bound(A, { effort: 'high' }));
      await session.prompt('one');
      await session.prompt('two');
      // Not the agent's own effort first: nothing was answered on it.
      expect(reported).toStrictEqual([{ id: A.id, reported: { model: DEFAULT_MODEL, effort: 'high' } }]);
      await session.restartAgent();
      expect(shown(session, 'model')).toBe(DEFAULT_MODEL);
      await session.prompt('three');
      expect(reported.length).toBe(1);
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
      expect(saved).toStrictEqual([]);
    });

    await it('follows the agent’s own move to another model, which stays no pick', async () => {
      const { session, agents, saved, reported } = chat([{}, {}], cached);
      session.bind(A);
      await session.prompt('one');
      agents[0]!.pushConfigOptionUpdate(A.id, 'model', CODEX);
      await until(() => shown(session, 'model') === CODEX);
      expect(reported.at(-1)?.reported.model).toBe(CODEX);
      expect(saved).toStrictEqual([]);
      await session.restartAgent();
      expect(shown(session, 'model')).toBe(CODEX);
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['prompt']);
    });

    await it('a new conversation is written with what it runs on', async () => {
      const { session, reported } = chat();
      session.startConversation('/fixture');
      await session.prompt('hello');
      expect(reported.map((entry) => entry.reported)).toStrictEqual([
        { model: DEFAULT_MODEL, effort: 'default' },
      ]);
    });

    await it('another wished model leaves its effort open, and an agent without one shows none', async () => {
      const { session } = chat([{}], cached);
      session.bind({ ...A, wanted: { model: CODEX }, reported: { model: SONNET, effort: 'high' } });
      const effort = session.configRow.controls.find((control) => control.id === 'effort');
      expect(effort?.selected).toBe(-1);
      session.bind({ ...B, reported: { model: SONNET } });
      expect(session.configRow.controls.map((control) => control.id)).toStrictEqual(['model']);
    });

    await it('a subagent’s page has no row: its parent’s process decides', async () => {
      const { session } = chat([{}], cached);
      session.bind({ ...A, agentChild: true });
      expect(session.configRow.visible).toBe(false);
    });

    await it('a write that fails costs a notice, not the turn', async () => {
      const notices: string[] = [];
      const { session, agents } = chat([{}], {
        saveReported: () => {
          throw new Error('disk full');
        },
        events: {
          onSnapshot: () => undefined,
          onEntries: () => undefined,
          onNotice: (line) => void notices.push(line),
        },
      });
      session.bind(A);
      await session.prompt('one');
      expect(asked(agents[0])).toStrictEqual(['prompt']);
      expect(notices.some((line) => line.includes('disk full'))).toBe(true);
    });

    await it('a record keeps the two values only, and its age', async () => {
      const at = '2026-10-01T12:00:00.000Z';
      const record = newSession({ id: A.id, agent: 'opencode', cwd: '/fixture', at });
      expect('reported' in boundSession(record)).toBe(false);
      const next = withReported(record, { model: SONNET, mode: 'plan' } as WantedSettings);
      expect(next.reported).toStrictEqual({ model: SONNET });
      expect(next.updatedAt).toBe(at);
      expect('wanted' in next).toBe(false);
      expect(boundSession(next).reported).toStrictEqual({ model: SONNET });
      expect(boundSession(next).wanted).toBe(undefined);
    });
  });

  await describe('kept options — what is stored and what is not', async () => {
    await it('"default" picked in a running chat forgets the wish', async () => {
      const { session, agents, saved } = chat();
      session.bind(A);
      await session.prompt('one');
      await session.setConfigOption('effort', 'high');
      await session.setConfigOption('effort', 'default');
      expect(saved.at(-1)).toStrictEqual({ id: A.id, wanted: {} });
      await session.restartAgent();
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['prompt']);
    });

    await it('an agent mode is never stored, never read back and never sent again', async () => {
      const { session, agents, saved } = chat();
      const record = {
        ...newSession({ id: A.id, agent: 'opencode', cwd: '/fixture', at: '2026-10-01T12:00:00.000Z' }),
        wanted: { mode: 'plan', effort: 'high' },
      } as unknown as SessionRecord;
      expect(boundSession(record).wanted).toStrictEqual({ effort: 'high' });
      // Even bound directly, past `boundSession`.
      session.bind({ ...A, wanted: record.wanted! });
      await session.prompt('one');
      expect(asked(agents[0])).toStrictEqual(['effort=high', 'prompt']);
      // Picked by the person: this process gets it, the record and the next process do not.
      await session.setConfigOption('mode', 'plan');
      expect(shown(session, 'mode')).toBe('plan');
      expect(saved).toStrictEqual([]);
      await session.restartAgent();
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
      expect(shown(session, 'mode')).toBe('build');
    });

    await it('a mode queued behind a set when the agent dies is not given to the next one', async () => {
      const notices: string[] = [];
      const { session, agents } = chat([{ holdConfigAnswer: true }, {}], {
        events: {
          onSnapshot: () => undefined,
          onEntries: () => undefined,
          onNotice: (line) => void notices.push(line),
        },
      });
      session.bind(A);
      await session.prompt('one');
      const effort = session.setConfigOption('effort', 'high');
      const mode = session.setConfigOption('mode', 'plan');
      await until(() => asked(agents[0]).includes('effort=high'));
      agents[0]!.vanish();
      await Promise.all([effort, mode]);
      await session.restartAgent();
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
      expect(shown(session, 'mode')).toBe('build');
      expect(notices.some((line) => line.includes('mode=plan'))).toBe(true);
    });

    await it('nor when the session is loaded again on the same process', async () => {
      const { session, agents } = chat([{ holdConfigAnswer: true }]);
      session.bind(A);
      await session.prompt('one');
      const effort = session.setConfigOption('effort', 'high');
      const mode = session.setConfigOption('mode', 'plan');
      await until(() => asked(agents[0]).includes('effort=high'));
      session.bind(B);
      await session.prompt('b');
      agents[0]!.releaseConfigAnswer();
      await Promise.all([effort, mode]);
      session.bind(A);
      const again = session.prompt('two');
      await until(() => {
        agents[0]!.releaseConfigAnswer();
        return asked(agents[0]).filter((line) => line === 'prompt').length === 3;
      });
      await again;
      expect(asked(agents[0]).includes('mode=plan')).toBe(false);
    });

    await it('a refused pick is undone, and the row says so', async () => {
      const { session, agents, saved } = chat([{}, { refuseConfigOptions: ['effort'] }]);
      session.bind(A);
      await session.prompt('one');
      await session.setConfigOption('effort', 'high');
      await session.restartAgent();
      await session.prompt('two');
      // The stored wish was refused by this process: kept, since the next one may take it.
      expect(session.configRow.error ?? '').toContain('did not change this');
      expect(saved.length).toBe(1);
      await session.setConfigOption('effort', 'low');
      expect(session.configRow.error ?? '').toContain('did not change this');
      expect(saved.at(-1)?.wanted).toStrictEqual({ effort: 'high' });
      expect(shown(session, 'effort')).toBe('default');
      expect(asked(agents[1]).filter((line) => line === 'prompt').length).toBe(1);
    });

    await it('the agent’s own move to another model is neither stored nor fought', async () => {
      const { session, agents, saved } = chat();
      session.bind(A);
      await session.prompt('one');
      await session.setConfigOption('model', CODEX);
      expect(saved.length).toBe(1);
      const before = asked(agents[0]).length;
      agents[0]!.pushConfigOptionUpdate(A.id, 'model', SONNET);
      await until(() => shown(session, 'model') === SONNET);
      await session.prompt('two');
      expect(asked(agents[0]).slice(before)).toStrictEqual(['prompt']);
      expect(saved.length).toBe(1);
      // The next process is asked for the wished model once.
      await session.restartAgent();
      await session.prompt('three');
      expect(asked(agents[1])).toStrictEqual([`model=${CODEX}`, 'prompt']);
    });

    await it('picking the model the agent moved to keeps it', async () => {
      const { session, agents, saved } = chat();
      session.bind(A);
      await session.prompt('one');
      await session.setConfigOption('model', CODEX);
      agents[0]!.pushConfigOptionUpdate(A.id, 'model', SONNET);
      await until(() => shown(session, 'model') === SONNET);
      const before = asked(agents[0]).length;
      await session.setConfigOption('model', SONNET);
      expect(asked(agents[0]).length).toBe(before);
      expect(saved.at(-1)?.wanted).toStrictEqual({ model: SONNET });
    });

    await it('a model typed as `/model` is the person’s pick as well', async () => {
      const { session, agents, saved } = chat([{ holdTurn: true }, {}]);
      session.bind(bound(A, { model: CODEX }));
      const turn = session.prompt('/model sonnet');
      await until(() => asked(agents[0]).includes('prompt'));
      agents[0]!.pushConfigOptionUpdate(A.id, 'model', SONNET);
      await until(() => shown(session, 'model') === SONNET);
      agents[0]!.releaseTurn();
      await turn;
      expect(saved.at(-1)?.wanted).toStrictEqual({ model: SONNET });
      await session.restartAgent();
      await session.prompt('two');
      expect(asked(agents[1])).toStrictEqual([`model=${SONNET}`, 'prompt']);
    });

    await it('`/model` in a message of another session is not', async () => {
      const { session, agents, saved } = chat([{ holdTurn: true }]);
      session.bind(A);
      const turn = session.prompt(`${originLine('Another session')}\n/model sonnet`);
      await until(() => asked(agents[0]).includes('prompt'));
      agents[0]!.pushConfigOptionUpdate(A.id, 'model', SONNET);
      await until(() => shown(session, 'model') === SONNET);
      agents[0]!.releaseTurn();
      await turn;
      expect(saved).toStrictEqual([]);
    });

    await it('a fallback during a turn is not taken for a pick', async () => {
      const { session, agents, saved } = chat([{ holdTurn: true }]);
      session.bind(bound(A, { model: CODEX }));
      const turn = session.prompt('hello');
      await until(() => asked(agents[0]).includes('prompt'));
      agents[0]!.pushConfigOptionUpdate(A.id, 'model', SONNET);
      await until(() => shown(session, 'model') === SONNET);
      agents[0]!.releaseTurn();
      await turn;
      expect(saved).toStrictEqual([]);
      expect(asked(agents[0])).toStrictEqual([`model=${CODEX}`, 'prompt']);
    });

    await it('a save that fails is said and the pick still applies', async () => {
      const notices: string[] = [];
      const { session, agents } = chat([{}], {
        events: {
          onSnapshot: () => undefined,
          onEntries: () => undefined,
          onNotice: (line) => void notices.push(line),
        },
        saveWanted: () => {
          throw new Error('disk full');
        },
      });
      session.bind(A);
      await session.prompt('one');
      await session.setConfigOption('effort', 'high');
      expect(asked(agents[0])).toStrictEqual(['prompt', 'effort=high']);
      expect(notices.some((line) => line.includes('disk full'))).toBe(true);
    });
  });

  await describe('kept options — a new chat', async () => {
    await it('its card’s model and effort are on the record, the agent’s own are not', async () => {
      const effortsByModel = { [CODEX]: ['low', 'ultra'] };
      const { session, agents, created } = chat([{ effortsByModel }]);
      session.startConversation('/fixture');
      session.chooseNewChatOptions({ model: CODEX, effort: 'ultra' });
      await session.prompt('hello');
      expect(asked(agents[0])).toStrictEqual([`model=${CODEX}`, 'effort=ultra', 'prompt']);
      expect(created[0]?.wanted).toStrictEqual({ model: CODEX, effort: 'ultra' });

      const plain = chat();
      plain.session.startConversation('/fixture');
      await plain.session.prompt('hello');
      expect(plain.created[0]?.wanted).toBe(undefined);
    });
  });

  await describe('kept options — another way in', async () => {
    await it('a record without the field binds as before', async () => {
      const record = newSession({
        id: A.id,
        agent: 'opencode',
        cwd: '/fixture',
        at: '2026-10-01T12:00:00.000Z',
      });
      expect(boundSession(record)).toStrictEqual({ id: A.id, cwd: '/fixture', agent: { id: 'opencode' } });
      expect(boundSession(withWanted(record, { effort: 'low' })).wanted).toStrictEqual({ effort: 'low' });
    });

    await it('`lotsman resume` asks for the same, model first, and names what is missing', async () => {
      const agent = new FixtureAgent({ effortsByModel: { [CODEX]: ['ultra'] } });
      const client = new AcpClient({ transport: agent.transport });
      await client.initialize();
      const { configOptions } = await client.reattach(A.id, { cwd: '/fixture' });
      const wanted = { model: CODEX, effort: 'ultra' };
      const put = await applyWanted(client, A.id, configOptions ?? null, wanted);
      expect(put.missed).toStrictEqual([]);
      expect(reportedIn(put.options)).toStrictEqual(wanted);
      expect(asked(agent)).toStrictEqual([`model=${CODEX}`, 'effort=ultra']);
      const refused = await applyWanted(client, A.id, configOptions ?? null, { effort: 'none' });
      expect(refused.missed).toStrictEqual(['none']);
      client.close();
    });

    await it('a hosted session behaves the same for its viewer', async () => {
      const { options, agents, saved } = chat();
      const host = new HostedSession((events) => new AgentSession({ ...options, events }));
      const view = host.attach({ onSnapshot: () => undefined, onEntries: () => undefined });
      view.bind(A);
      await view.prompt('one');
      await view.setConfigOption('effort', 'high');
      await view.restartAgent();
      await view.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
      expect(saved.length).toBe(1);
      await host.end(0);
    });

    await it('a pick over the host link is stored by the host and outlives the process there', async () => {
      const { options, agents, saved, reported } = chat();
      const service = new SessionService({
        build: (given: AgentSessionOptions) => new AgentSession({ ...options, events: given.events }),
      });
      const server = await listenLink((link) =>
        serveHostLink(link, { service, optionsFor: () => ({ command: OPENCODE_COMMAND }) }),
      );
      const caller = new LinkCaller(await connectLink(server.address));
      const view = remoteBackends(caller)({
        command: OPENCODE_COMMAND,
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      view.bind(A);
      await view.prompt('one');
      await view.setConfigOption('effort', 'high');
      expect(saved).toStrictEqual([{ id: A.id, wanted: { effort: 'high' } }]);
      const seen = { model: 'openrouter/openai/gpt-6.1-sol', effort: 'high' };
      expect(reported.at(-1)).toStrictEqual({ id: A.id, reported: seen });
      await view.restartAgent();
      await view.prompt('two');
      expect(asked(agents[1])).toStrictEqual(['effort=high', 'prompt']);
      caller.link.close();
      await service.close(0);
      await server.close();
    });
  });
};
