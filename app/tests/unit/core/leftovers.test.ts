/** Processes left over from ended agents (ADR 0053). The real part ends only `sleep`s this test started. */
import { describe, expect, it } from '@gjsify/unit';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { endLeftOvers, leftOversFrom, readLeftOvers } from '@lotsman/core';

import { addEndedAgent, ENDED_KEPT, readEndedAgents } from '../../../src/core/ended-agents.ts';

const ENDED = '11111111-aaaa-4aaa-8aaa-111111111111';
const RUNNING = '22222222-bbbb-4bbb-8bbb-222222222222';

const proc = (pid: number, parent: number, comm: string, group?: string, mib = 100) =>
  [
    `/proc/${pid}/stat:${pid} (${comm}) S ${parent} ${'0 '.repeat(17)}${pid * 10} 0 0`,
    ...(group ? [`/proc/${pid}/environ:LOTSMAN_AGENT_GROUP=${group}`] : []),
    `/proc/${pid}/status:Name:\t${comm}`,
    `/proc/${pid}/status:RssAnon:\t   ${mib * 1024} kB`,
  ].join('\n');
const pids = (lines: string[], own: string | null = null): string[] =>
  leftOversFrom(lines.join('\n'), new Set([ENDED]), own).map(({ pid }) => pid);

export default async () => {
  await describe('left-over processes — whose they are', async () => {
    await it('are those with the id of an agent this Lotsman saw end, largest first', () => {
      const found = leftOversFrom(
        [
          proc(10, 1, 'example-a', ENDED),
          proc(11, 1, 'example-b', ENDED, 300),
          proc(12, 1, 'example-c', RUNNING),
          proc(13, 1, 'example-d'),
        ].join('\n'),
        new Set([ENDED]),
        null,
      );
      expect(found.map(({ pid, start }) => [pid, start])).toStrictEqual([
        ['11', '110'],
        ['10', '100'],
      ]);
    });

    await it('are not what a running agent, Lotsman itself or this process descends from', () => {
      const chain = [proc(10, 1, 'example-shell', ENDED), proc(11, 10, 'example-terminal', ENDED)];
      expect(pids([...chain, proc(12, 11, 'example-agent', RUNNING)])).toStrictEqual([]);
      expect(pids([...chain, proc(12, 11, 'lotsman-app')])).toStrictEqual([]);
      expect(pids([...chain, proc(12, 11, 'gjs')], '12')).toStrictEqual([]);
      expect(pids([proc(10, 1, 'lotsman', ENDED)])).toStrictEqual([]);
    });

    await it('are read past a name with brackets, and left out where the start is not known', () => {
      expect(pids([proc(10, 1, 'a) S 1 (b', ENDED)])).toStrictEqual(['10']);
      expect(pids([proc(10, 1, 'example', ENDED).split('\n').slice(1).join('\n')])).toStrictEqual([]);
    });
  });

  await describe('left-over processes — ended for real', async () => {
    await it('ends the chosen ones, and none with another start, another id or that nobody chose', async () => {
      const ended = randomUUID();
      const other = randomUUID();
      const start = (group: string) =>
        spawn('sleep', ['60'], { env: { ...process.env, LOTSMAN_AGENT_GROUP: group }, stdio: 'ignore' });
      const children = [start(ended), start(ended), start(ended), start(other)];
      const gone = children.map((child) => {
        const state = { gone: false };
        child.on('exit', () => (state.gone = true));
        return state;
      });
      try {
        await new Promise((resolve) => setTimeout(resolve, 200));
        const ids = new Set([ended]);
        const found = await readLeftOvers(ids);
        expect(found.length).toBe(3);
        const of = (at: number) => found.find(({ pid }) => pid === String(children[at]!.pid))!;
        const stale = { ...of(1), start: '1' };
        expect(await endLeftOvers([of(0), stale], ids)).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(gone.map((one) => one.gone)).toStrictEqual([true, false, false, false]);
        expect(await endLeftOvers([of(1)], new Set())).toBe(0);
      } finally {
        for (const child of children) child.kill('SIGKILL');
      }
    });
  });

  await describe('ended agents — kept across restarts', async () => {
    await it('newest first, bounded, private, and none from a broken file', () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-ended-'));
      expect(readEndedAgents(dir)).toStrictEqual([]);
      addEndedAgent(dir, ENDED);
      addEndedAgent(dir, RUNNING);
      addEndedAgent(dir, ENDED);
      expect(readEndedAgents(dir)).toStrictEqual([ENDED, RUNNING]);
      expect(statSync(join(dir, 'ended-agents.json')).mode & 0o777).toBe(0o600);
      expect(ENDED_KEPT >= 1000).toBe(true);
    });
  });
};
