/**
 * "Send now" sends Claude's running script to the background (ADR 0037, point 9): the lines loaded into the
 * adapter, run by a real Node against small stand-ins for its files, and what the session does with them.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';
import { AcpClient } from '@lotsman/acp';
import {
  AgentSession,
  CLAUDE_COMMAND,
  MOVE_TO_BACKGROUND_MS,
  OPENCODE_COMMAND,
  steerWaitLine,
  withClaudeBackground,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { FixtureAgent } from '../../support/fixture-agent.ts';

/** The adapter's `steer` as far as the lines look at it. */
const KNOWN = `export class ClaudeAcpAgent {
  async initialize() { return { protocolVersion: 1, _meta: { steering: { supported: true } } }; }
  async steer(params, options = {}) { return { priority: options.interrupt ? 'now' : 'next' }; }
}`;

/** Start a stand-in for the adapter with the lines in its environment; what it prints is the answer. */
async function adapter(agentFile: string | null, nodeOptions = ''): Promise<Record<string, unknown>> {
  const root = mkdtempSync(join(tmpdir(), 'lotsman-claude-background-'));
  try {
    mkdirSync(join(root, 'dist', 'v1'), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    if (agentFile !== null) writeFileSync(join(root, 'dist', 'v1', 'acp-agent.js'), agentFile);
    writeFileSync(
      join(root, 'dist', 'index.js'),
      `const { ClaudeAcpAgent } = await import('./v1/acp-agent.js').catch(() => ({}));
       const agent = ClaudeAcpAgent && new ClaudeAcpAgent();
       const steer = (lotsman) => agent?.steer?.({ _meta: { lotsman } });
       console.log(JSON.stringify({
         inherited: process.env.NODE_OPTIONS ?? null,
         initialize: await agent?.initialize?.(),
         plain: await steer(undefined),
         background: await steer({ background: true }),
       }));`,
    );
    const { env } = withClaudeBackground(CLAUDE_COMMAND, { NODE_OPTIONS: nodeOptions || undefined });
    return await new Promise((resolve, reject) => {
      let out = '';
      const child = spawn('node', [join(root, 'dist', 'index.js')], {
        env: { ...process.env, ...env } as Record<string, string>,
      });
      child.stdout?.on('data', (chunk: unknown) => (out += String(chunk)));
      child.on('error', reject);
      child.on('close', () => {
        try {
          resolve(JSON.parse(out) as Record<string, unknown>);
        } catch {
          reject(new Error(`the stand-in printed: ${out}`));
        }
      });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const ID = 'ses_fixture_background';

async function running(steerBackground = true) {
  const agent = new FixtureAgent({ steering: true, steerBackground, holdTurn: true });
  const entries: TranscriptEntry[] = [];
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    events: { onSnapshot: () => undefined, onEntries: (batch) => void entries.push(...batch) },
    open: async (o) => {
      const client = new AcpClient({ transport: agent.transport, gate: o.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
    },
  });
  session.bind({ id: ID, cwd: '/fixture' });
  const turn = session.prompt('first');
  for (let i = 0; i < 1000 && agent.prompts.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
  await new Promise((r) => setTimeout(r, 2));
  const push = async (update: Record<string, unknown>) => {
    agent.pushUpdate(ID, update);
    await new Promise((r) => setTimeout(r, 1));
  };
  const call = (toolCallId: string, kind = 'execute', rawInput: unknown = { command: 'sleep 25' }) =>
    push({ sessionUpdate: 'tool_call', toolCallId, kind, status: 'pending', title: 'sleep 25', rawInput });
  const ended = (toolCallId: string, status: string) =>
    push({ sessionUpdate: 'tool_call_update', toolCallId, status });
  const spawned = (toolCallId: string) =>
    push({
      sessionUpdate: 'async_task_spawned',
      asyncTaskId: 'task',
      taskType: 'shell',
      name: 'Wait a little',
      canStop: true,
      toolCallId,
    });
  const asked = () =>
    agent.steerMetas.map(
      (meta) => (meta as { lotsman?: { background?: boolean } }).lotsman?.background === true,
    );
  const notes = () => entries.filter((e) => e.task).map((e) => e.text);
  const end = async () => {
    agent.releaseTurn();
    await turn;
  };
  return { agent, session, push, call, ended, spawned, asked, notes, end };
}

export default async function run(): Promise<void> {
  await describe('claude background — the lines in the adapter', async () => {
    await it('pass an interrupt only when asked, say that they are there, and leave the environment', async () => {
      const answer = await adapter(KNOWN);
      expect(answer).toStrictEqual({
        inherited: null,
        initialize: {
          protocolVersion: 1,
          _meta: { steering: { supported: true }, lotsman: { background: true } },
        },
        plain: { priority: 'next' },
        background: { priority: 'now' },
      });
    });

    await it('keep the person’s own NODE_OPTIONS', async () => {
      expect((await adapter(KNOWN, '--max-old-space-size=512'))['inherited']).toBe(
        '--max-old-space-size=512',
      );
    });

    await it('do nothing to an adapter that looks different, and never stop it from starting', async () => {
      const older = await adapter(KNOWN.replace("options.interrupt ? 'now' : 'next'", "'next'"));
      expect(older['background']).toStrictEqual({ priority: 'next' });
      expect(older['initialize']).toStrictEqual({
        protocolVersion: 1,
        _meta: { steering: { supported: true } },
      });
      for (const file of [null, 'export const Renamed = 1;'])
        expect((await adapter(file))['inherited']).toBe(null);
    });

    await it('go only to Claude, and not at all when switched off', () => {
      expect(withClaudeBackground(OPENCODE_COMMAND)).toBe(OPENCODE_COMMAND);
      for (const off of ['0', 'false'])
        expect(withClaudeBackground(CLAUDE_COMMAND, { LOTSMAN_CLAUDE_BACKGROUND: off })).toBe(CLAUDE_COMMAND);
      expect(withClaudeBackground(CLAUDE_COMMAND).env?.['NODE_OPTIONS']).toContain('--import=data:');
    });
  });

  await describe('claude background — Send now while a script runs', async () => {
    await it('asks for it, says that it moves, and then that it goes on', async () => {
      const h = await running();
      await h.call('a');
      expect(await h.session.steer('and this', [], null, 'x')).toBe('injected');
      expect(h.asked()).toStrictEqual([true]);
      expect(h.session.snapshot.steerWait).toStrictEqual({
        for: 'background',
        tool: 'sleep 25',
        unread: ['x'],
      });
      expect(steerWaitLine(h.session.snapshot.steerWait)).toBe('Moving to the background: sleep 25');
      await h.spawned('a');
      await h.ended('a', 'completed');
      expect(h.session.snapshot.steerWait).toBe(null);
      expect(h.notes()).toStrictEqual(['The script goes on in the background: Wait a little']);
      expect(h.session.tasks.running[0]?.kind).toBe('script');
      await h.end();
    });

    await it('a script that ended instead is not passed over in silence', async () => {
      const h = await running();
      await h.call('a');
      await h.session.steer('and this');
      await h.ended('a', 'failed');
      expect(h.notes()).toStrictEqual(['The script ended before it could go to the background: sleep 25']);
      await h.end();
    });

    await it('never with two calls open, another kind of tool, or a command still being written', async () => {
      const cases: ((h: Awaited<ReturnType<typeof running>>) => Promise<void>)[] = [
        async (h) => (await h.call('a'), await h.call('b')),
        (h) => h.call('a', 'edit', { file_path: '/fixture/a' }),
        (h) => h.call('a', 'execute', {}),
        async () => undefined,
      ];
      for (const open of cases) {
        const h = await running();
        await open(h);
        expect(await h.session.steer('and this')).toBe('injected');
        expect(h.asked()).toStrictEqual([false]);
        expect(h.session.snapshot.steerWait?.for).not.toBe('background');
        await h.end();
      }
    });

    await it('without the capability the message waits for the script, as before', async () => {
      const h = await running(false);
      await h.call('a');
      await h.session.steer('and this');
      expect(h.asked()).toStrictEqual([false]);
      expect(h.session.snapshot.steerWait?.for).toBe('tool');
      expect(MOVE_TO_BACKGROUND_MS).toBe(10_000);
      await h.end();
    });
  });
}
