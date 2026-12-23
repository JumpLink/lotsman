/** A supervised session (ADR 0053): every act asks, whatever modes, stored answers and servers there are. */
import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  AgentSession,
  boundSession,
  canSupervise,
  mcpHoldMeta,
  specOf,
  type AgentSessionOptions,
  type PermissionQuestion,
} from '@lotsman/core';
import type { SessionRecord } from '@lotsman/session';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

const OPTIONS = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'always', name: 'Always', kind: 'allow_always' as const },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
  { optionId: 'never', name: 'Never', kind: 'reject_always' as const },
];
const modes = (current: string, id = 'example-mode'): SessionConfigOption[] =>
  [
    {
      id,
      name: 'Mode',
      type: 'select',
      category: 'mode',
      currentValue: current,
      options: ['default', 'acceptEdits', 'auto', 'bypassPermissions'].map((value) => ({
        value,
        name: value,
      })),
    },
  ] as SessionConfigOption[];
const server = (name: string) => ({ name, command: 'example', args: [], env: [] });

function open(over: FixtureAgentOptions = {}, options: Partial<AgentSessionOptions> = {}) {
  const agent = new FixtureAgent({ permissionOptions: OPTIONS, configOptions: modes('auto'), ...over });
  const asked: PermissionQuestion[] = [];
  const created: SessionRecord[] = [];
  const session = new AgentSession({
    command: { id: 'claude', title: 'Claude', program: 'example', args: [] },
    permissionMode: 'auto',
    inlinePermissions: true,
    mcpServers: [server('person-server')],
    mcpDefaults: ['person-server'],
    supervisedMcpServers: [server('lotsman')],
    create: (record) => created.push(record),
    events: {
      onSnapshot: () => undefined,
      onEntries: () => undefined,
      onPermission: async (question) => {
        asked.push(question);
        return 'allow';
      },
    },
    open: async ({ gate, mcpHold }) => {
      // As `openAgent` does it.
      const sessionMeta = (sessionId: string | null) => {
        const hold = mcpHold?.({ sessionId });
        return hold && mcpHoldMeta('claude', hold);
      };
      const client = new AcpClient({ transport: agent.transport, gate, sessionMeta });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'Fixture', close: () => client.close() };
    },
    ...options,
  });
  const sent = (method: string) =>
    agent.sent.filter((one) => one.method === method).map(({ params }) => params as Record<string, unknown>);
  return { agent, asked, created, sent, session };
}

const fresh = async (over: FixtureAgentOptions = {}, options: Partial<AgentSessionOptions> = {}) => {
  const h = open(over, options);
  h.session.startConversation('/tmp');
  h.session.superviseNewChat();
  await h.session.prompt('look');
  return h;
};

export default async () => {
  await describe('supervised session — every act needs a person', async () => {
    await it('asks in spite of Auto, and offers this one time only', async () => {
      const h = await fresh();
      expect(h.session.permissionMode).toBe('manual');
      expect(h.asked.length).toBe(1);
      expect(h.asked[0]!.view.options.map(({ kind }) => kind)).toStrictEqual(['reject_once', 'allow_once']);
      expect(h.created[0]?.supervised).toBe(true);
    });

    await it('puts the agent into the mode that asks before the first message', async () => {
      const h = await fresh();
      expect(h.agent.configSets).toStrictEqual([{ configId: 'example-mode', value: 'default' }]);
      const order = h.agent.sent.map(({ method }) => method);
      expect(order.indexOf('session/set_config_option') < order.indexOf('session/prompt')).toBe(true);
    });

    await it('sends nothing to an agent that cannot be made to ask', async () => {
      const noModes = await fresh({ configOptions: [] });
      expect(noModes.sent('session/prompt').length).toBe(0);
      expect(noModes.session.snapshot.attachment.status).toBe('failed');
      // This fixture refuses every value of an option with this id that is not opencode's.
      const refused = await fresh({ configOptions: modes('auto', 'mode') });
      expect(refused.sent('session/set_config_option').length).toBe(1);
      expect(refused.sent('session/prompt').length).toBe(0);
      const other = await fresh({}, { command: { id: 'pi', title: 'Pi', program: 'example', args: [] } });
      expect(other.sent('session/prompt').length).toBe(0);
      expect(canSupervise('opencode')).toBe(false);
    });

    await it('has only the servers its host names, and none of the agent’s own', async () => {
      const h = await fresh();
      const [params] = h.sent('session/new');
      expect((params!['mcpServers'] as { name: string }[]).map(({ name }) => name)).toStrictEqual([
        'lotsman',
      ]);
      const meta = params!['_meta'] as { claudeCode: { options: Record<string, unknown> } };
      expect(meta.claudeCode.options['strictMcpConfig']).toBe(true);
      expect(meta.claudeCode.options['settingSources']).toStrictEqual([]);
      expect(
        (await fresh({}, { supervisedMcpServers: undefined })).sent('session/new')[0]!['mcpServers'],
      ).toStrictEqual([]);
    });

    await it('keeps its strict settings beside the switch for the agent’s own servers', async () => {
      const strict = {
        settingSources: [],
        strictMcpConfig: true,
        allowDangerouslySkipPermissions: false,
        settings: { disableClaudeAiConnectors: true },
      };
      const options = (params: Record<string, unknown> | undefined) =>
        (params?.['_meta'] as { claudeCode: { options: unknown } } | undefined)?.claudeCode.options;
      // Also where the person has those servers on for every session.
      for (const mcpDefaults of [undefined, ['person-server', '@claude'], []]) {
        const files = [{ agent: 'claude', name: 'files', where: 'x', enabled: true }];
        const own = { ...(mcpDefaults ? { mcpDefaults } : {}), ownMcpServers: () => files };
        const h = await fresh({}, own);
        expect(options(h.sent('session/new')[0])).toStrictEqual(strict);
        expect(h.created[0]!.mcp).toStrictEqual(['lotsman']);
        expect(h.session.mcpToggles.toggles.some(({ name }) => name === '@claude')).toBe(false);
        for (const [method, capabilities] of [
          ['session/load', undefined],
          ['session/resume', { loadSession: false, sessionCapabilities: { resume: {} } }],
        ] as const) {
          const again = open(capabilities ? { capabilities } : {}, own);
          again.session.bind(boundSession(h.created[0]!));
          await again.session.prompt('go on');
          expect(options(again.sent(method)[0])).toStrictEqual(strict);
        }
      }
    });

    await it('cannot be moved to Auto, by any of the ways there are', async () => {
      const h = await fresh();
      h.session.setPermissionMode('auto');
      h.session.setSessionMode('auto');
      await h.session.setConfigOption('example-mode', 'bypassPermissions');
      expect(h.session.permissionMode).toBe('manual');
      expect(h.agent.configSets.length).toBe(1);
      await h.session.prompt('again');
      expect(h.asked.length).toBe(2);
      const before = open();
      before.session.startConversation('/tmp');
      before.session.superviseNewChat();
      before.session.chooseNewChatMode('auto');
      expect(before.session.permissionMode).toBe('manual');
    });

    await it('is still one after a restart, from its record', async () => {
      const [record] = (await fresh()).created;
      const h = open();
      h.session.bind(boundSession(record!));
      await h.session.prompt('go on');
      expect(h.session.permissionMode).toBe('manual');
      expect(h.asked.length).toBe(1);
      expect(h.agent.configSets).toStrictEqual([{ configId: 'example-mode', value: 'default' }]);
      const [params] = h.sent('session/load');
      expect((params!['mcpServers'] as { name: string }[]).map(({ name }) => name)).toStrictEqual([
        'lotsman',
      ]);
      expect(params!['_meta'] !== undefined).toBe(true);
    });

    await it('leaves other sessions as they are', async () => {
      const h = open();
      h.session.startConversation('/tmp');
      await h.session.prompt('look');
      expect(h.asked.length).toBe(0);
      expect(h.created[0]!.supervised).toBe(undefined);
      expect(h.sent('session/new')[0]!['_meta']).toBe(undefined);
      expect(h.agent.configSets.length).toBe(0);
      expect(() => h.session.superviseNewChat()).toThrow();
    });

    await it('reaches the host in listen with its own servers', async () => {
      const spec = specOf({
        command: { id: 'claude', title: 'Claude', program: 'example', args: [] },
        supervisedMcpServers: [server('lotsman')],
        events: { onSnapshot: () => undefined, onEntries: () => undefined },
      });
      expect(spec.supervisedMcpServers?.length).toBe(1);
    });
  });
};
