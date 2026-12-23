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

import { FixtureAgent, type FixtureAgentOptions } from '../../support/fixture-agent.ts';

/** The adapter's `steer` as far as the lines look at it. */
const KNOWN = `export class ClaudeAcpAgent {
  async initialize() { return { protocolVersion: 1, _meta: { steering: { supported: true } } }; }
  sessions = { s: { liveBackgroundTasks: new Map([
    ['1', { parentToolUseId: 'runs', isSubagent: false, taskType: 'local_bash', backgrounded: false }],
    ['2', { parentToolUseId: 'moved', isSubagent: false, taskType: 'local_bash', backgrounded: true }],
    ['3', { parentToolUseId: 'agent', isSubagent: true, taskType: 'local_agent', backgrounded: false }],
    ['4', { parentToolUseId: 'over', isSubagent: false, taskType: 'local_bash', backgrounded: false, endedPerLevel: true }],
  ]) } };
  stopped = [];
  children = { nativeSubagentRuntime: { children: new Map([
    ['task-1', { sessionId: 'a0', announced: true }],
    ['task-2', { sessionId: 'a1', announced: true, terminalState: 'completed' }],
    ['task-3', { sessionId: 'a2', announced: false }],
  ]) }, query: { stopTask: async (id) => { this.stopped.push(id); } } };
  async cancelChildSession(id) {
    // As the adapter's: nativeSubagentRuntime.cancelChild with query.stopTask, in the draft's form only.
    return id === 'draft';
  }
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
       const steer = (background, sessionId = 's') => agent?.steer?.({ sessionId, _meta: { lotsman: { background } } });
       console.log(JSON.stringify({
         inherited: process.env.NODE_OPTIONS ?? null,
         initialize: await agent?.initialize?.(),
         stops: agent?.cancelChildSession && await (async () => {
           agent.sessions.p = agent.children;
           const taken = [];
           for (const id of ['draft', 'a0', 'a1', 'a2', 'other']) taken.push(await agent.cancelChildSession(id));
           return [taken, agent.stopped];
         })(),
         plain: await steer(undefined),
         background: await steer('runs'),
         others: [await steer('not started'), await steer('moved'), await steer('agent'), await steer('over'),
           await steer(true), await steer('runs', 'unknown')],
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

async function running(steerBackground = true, options: FixtureAgentOptions = {}, moveWaitMs?: number) {
  const agent = new FixtureAgent({ steering: true, steerBackground, holdTurn: true, ...options });
  const entries: TranscriptEntry[] = [];
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    ...(moveWaitMs === undefined ? {} : { moveWaitMs }),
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
      (meta) => (meta as { lotsman?: { background?: unknown } }).lotsman?.background ?? null,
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
          _meta: { steering: { supported: true }, lotsman: { background: true, stopSubagent: true } },
        },
        // The draft's own, one that works, and three that cannot be stopped: over, not announced, unknown.
        stops: [[true, true, false, false, false], ['task-1']],
        plain: { priority: 'next' },
        background: { priority: 'now', _meta: { lotsman: { background: true } } },
        // Not started, in the background already, a subagent, over, no call named, another session.
        others: Array.from({ length: 6 }, () => ({ priority: 'next' })),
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
      // One of the two looks different: only that one is off.
      expect(older['initialize']).toStrictEqual({
        protocolVersion: 1,
        _meta: { steering: { supported: true }, lotsman: { stopSubagent: true } },
      });
      const renamed = await adapter(KNOWN.replace('nativeSubagentRuntime.cancelChild', 'children.cancel'));
      expect(renamed['initialize']).toStrictEqual({
        protocolVersion: 1,
        _meta: { steering: { supported: true }, lotsman: { background: true } },
      });
      expect((renamed['stops'] as unknown[])[1]).toStrictEqual([]);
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
      expect(h.asked()).toStrictEqual(['a']);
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
      expect(h.notes()).toStrictEqual(['The script failed or was not run to its end: sleep 25']);
      await h.end();
    });

    await it('a command that has not started is left alone, and nothing is claimed about it', async () => {
      const h = await running(true, { steerMoves: false });
      await h.call('a');
      expect(await h.session.steer('and this', [], null, 'x')).toBe('injected');
      expect(h.asked()).toStrictEqual(['a']);
      expect(h.session.snapshot.steerWait).toStrictEqual({ for: 'tool', tool: 'sleep 25', unread: ['x'] });
      await h.ended('a', 'failed');
      expect(h.notes()).toStrictEqual([]);
      await h.end();
    });

    await it('after a while only the line gives up: a late move or loss is still said', async () => {
      for (const late of ['moved', 'lost'] as const) {
        const h = await running(true, {}, 5);
        await h.call('a');
        await h.session.steer('and this');
        expect(h.session.snapshot.steerWait?.for).toBe('background');
        await new Promise((r) => setTimeout(r, 15));
        expect(h.session.snapshot.steerWait?.for).toBe('tool');
        if (late === 'moved') await h.spawned('a');
        await h.ended('a', late === 'moved' ? 'completed' : 'failed');
        expect(h.notes()).toStrictEqual([
          late === 'moved'
            ? 'The script goes on in the background: Wait a little'
            : 'The script failed or was not run to its end: sleep 25',
        ]);
        await h.end();
      }
    });

    await it('a second message on the way there neither stops the line nor says it twice', async () => {
      const h = await running();
      await h.call('a');
      await h.session.steer('and this', [], null, 'x');
      await h.session.steer('and that', [], null, 'y');
      expect(h.session.snapshot.steerWait?.for).toBe('background');
      await h.spawned('a');
      await h.ended('a', 'completed');
      expect(h.notes().length).toBe(1);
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
        expect(h.asked()).toStrictEqual([null]);
        expect(h.session.snapshot.steerWait?.for).not.toBe('background');
        await h.end();
      }
    });

    await it('without the capability the message waits for the script, as before', async () => {
      const h = await running(false);
      await h.call('a');
      await h.session.steer('and this');
      expect(h.asked()).toStrictEqual([null]);
      expect(h.session.snapshot.steerWait?.for).toBe('tool');
      expect(MOVE_TO_BACKGROUND_MS).toBe(10_000);
      await h.end();
    });
  });
}
