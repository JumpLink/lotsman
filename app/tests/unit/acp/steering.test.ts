/** `_session/steering` on the wire (ADR 0037): the capability, the request, and the four answers. */

import { describe, expect, it } from '@gjsify/unit';
import { AcpClient, offersSteering, steerOutcome, STEER_METHOD } from '@lotsman/acp';

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

async function connected(options: FixtureAgentOptions) {
  const agent = new FixtureAgent(options);
  const client = new AcpClient({ transport: agent.transport });
  await client.initialize();
  return { agent, client };
}
const PROMPT = { sessionId: 'ses_fixture_0001', prompt: [{ type: 'text' as const, text: 'and this' }] };

export default async function run(): Promise<void> {
  await describe('acp — steering a running turn', async () => {
    await it('only the boolean `true` counts as offered', async () => {
      const answer = (steering: unknown) => ({ protocolVersion: 1, _meta: { steering } });
      expect(offersSteering(answer({ supported: true }))).toBe(true);
      for (const other of [{ supported: 'true' }, { supported: 1 }, {}, null, true, 'yes'])
        expect(offersSteering(answer(other))).toBe(false);
      expect(offersSteering({ protocolVersion: 1 })).toBe(false);
      expect(offersSteering(undefined)).toBe(false);
    });

    await it('an agent that did not offer it is never asked', async () => {
      const { agent, client } = await connected({});
      expect(client.supportsSteering).toBe(false);
      let refused = '';
      await client.steer(PROMPT).catch((error: Error) => (refused = error.name));
      expect(refused).toBe('UnsupportedCapabilityError');
      expect(agent.calls(STEER_METHOD).length).toBe(0);
    });

    await it('the request always forbids the agent to start a turn of its own', async () => {
      const { agent, client } = await connected({ steering: true });
      expect(await client.steer(PROMPT)).toBe('promptRequired');
      expect(agent.calls(STEER_METHOD)[0]?.params).toStrictEqual({
        ...PROMPT,
        _meta: { steering: { idleBehavior: 'promptRequired' } },
      });
    });

    await it('an unknown answer is a failure, a turn started anyway is a message taken', () => {
      expect(steerOutcome({ outcome: 'injected' })).toBe('injected');
      expect(steerOutcome({ outcome: 'startedNewTurn', detached: true })).toBe('injected');
      expect(steerOutcome({ outcome: 'promptRequired', reason: 'noRunningTurn' })).toBe('promptRequired');
      for (const other of [{ outcome: 'failed' }, { outcome: 'later' }, {}, null, 'injected'])
        expect(steerOutcome(other)).toBe('failed');
    });
  });
}
