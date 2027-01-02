import { describe, expect, it } from '@gjsify/unit';

import { AcpClient } from '@lotsman/acp/client';
import { AgentSession, type AgentSnapshot } from '@lotsman/core';

import { FixtureAgent } from '../../support/fixture-agent.ts';

const ID = 'ses_fixture_warm';

interface Harness {
  readonly session: AgentSession;
  readonly agent: FixtureAgent;
  readonly starts: () => number;
  readonly faults: { start: boolean };
  readonly notices: string[];
  readonly status: () => AgentSnapshot['attachment']['status'];
}

/** A chat whose agent runs nowhere yet. */
async function withChat(run: (h: Harness) => Promise<void>): Promise<void> {
  const agent = new FixtureAgent({});
  const faults = { start: false };
  const notices: string[] = [];
  let starts = 0;
  const session = new AgentSession({
    command: { id: 'fixture', title: 'Fixture', program: 'fixture', args: [] },
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onPermission: () => new Promise(() => {}),
      onNotice: (message) => notices.push(message),
    },
    create: () => {},
    append: () => {},
    open: async (open) => {
      starts++;
      if (faults.start) throw new Error('no such program');
      const client = new AcpClient({ transport: agent.transport, gate: open.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent', close: () => client.close() };
    },
  });
  try {
    await run({
      session,
      agent,
      faults,
      notices,
      starts: () => starts,
      status: () => session.snapshot.attachment.status,
    });
  } finally {
    await session.shutdown(0);
  }
}

export default async () => {
  await describe('The agent starts with the conversation, not with its first words (ADR 0069)', async () => {
    await it('loads the open session and sends nothing', async () => {
      await withChat(async ({ session, agent, starts }) => {
        session.bind({ id: ID, cwd: '/fixture' });
        await session.warmUp();
        expect(starts()).toBe(1);
        expect(agent.calls('session/load').length).toBe(1);
        expect(agent.calls('session/prompt').length).toBe(0);
        await session.warmUp();
        await session.prompt('hello');
        expect(starts()).toBe(1);
        expect(agent.calls('session/load').length).toBe(1);
        expect(agent.calls('session/prompt').length).toBe(1);
      });
    });

    await it('is waited for by words that come before it is done', async () => {
      await withChat(async ({ session, agent, starts }) => {
        session.bind({ id: ID, cwd: '/fixture' });
        const warm = session.warmUp();
        await session.prompt('hello');
        await warm;
        expect(starts()).toBe(1);
        expect(agent.calls('session/load').length).toBe(1);
        expect(agent.calls('session/prompt').length).toBe(1);
      });
    });

    await it('starts the process of a new chat, whose session waits for the first message', async () => {
      await withChat(async ({ session, agent, starts }) => {
        session.startConversation('/fixture');
        const warm = session.warmUp();
        await session.prompt('hello');
        await warm;
        expect(starts()).toBe(1);
        expect(agent.calls('session/new').length).toBe(1);
        expect(agent.calls('session/prompt').length).toBe(1);
      });
      await withChat(async ({ session, agent, starts }) => {
        session.startConversation('/fixture');
        await session.warmUp();
        expect(starts()).toBe(1);
        expect(agent.calls('session/new').length).toBe(0);
        expect(session.snapshot.startsConversation).toBe(true);
      });
    });

    await it('leaves a failure to the message, and one on screen alone', async () => {
      await withChat(async ({ session, faults, notices, starts, status }) => {
        session.bind({ id: ID, cwd: '/fixture' });
        faults.start = true;
        await session.warmUp();
        expect(status()).toBe('none');
        expect(notices.length).toBe(0);
        await session.prompt('hello');
        expect(status()).toBe('failed');
        const tried = starts();
        await session.warmUp();
        expect(starts()).toBe(tried);
        expect(status()).toBe('failed');
      });
    });
  });
};
