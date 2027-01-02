import { describe, expect, it } from '@gjsify/unit';
import { spawnSync } from 'node:child_process';

import {
  AgentOutOfMemoryError,
  failureKind,
  failureText,
  memoryText,
  memTotalFrom,
  nextAgentScope,
  parseScopeEnd,
  plainFilesEnv,
  scopedCommand,
  scopeOrPlain,
  scopesWork,
  sessionLimits,
  StdioChannel,
  strictScopeArgv,
  userUnitFrom,
  type AgentScope,
  type ScopeSettings,
} from '@lotsman/core';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Small enough that hitting it is no pressure on the machine that runs the test. */
const SMALL: ScopeSettings = {
  slice: 'app-lotsmantest.slice',
  limits: {
    session: { memoryHigh: 62 * MIB, memoryMax: 64 * MIB, swapMax: 0, tasksMax: 20 },
    all: { memoryMax: 256 * MIB, swapMax: 0, tasksMax: 100 },
  },
};

function channel(program: string, args: string[], scope: AgentScope | null) {
  let out = '';
  const opened = new StdioChannel({ command: { id: 'fake', title: 'fake', program, args }, scope });
  opened.onData((chunk) => (out += chunk));
  const ended = new Promise<Error | undefined>((resolve) => opened.onEnd(resolve));
  const said = async (text: string): Promise<void> => {
    for (let look = 0; look < 100 && !out.includes(text); look++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    expect(out).toContain(text);
  };
  return { opened, ended, said, out: () => out };
}

export default async () => {
  await describe('session limits', async () => {
    await it('leave a fifth of a desktop free and give one session a quarter', () => {
      const { session, all } = sessionLimits(64 * GIB);
      expect(session.memoryMax).toBe(16 * GIB);
      expect(all.memoryMax).toBe(Math.floor((64 * 0.8 * GIB) / MIB) * MIB);
    });

    await it('stay useful on a phone, with at least 2 GB left over', () => {
      for (const total of [6 * GIB, 8 * GIB]) {
        const { session, all } = sessionLimits(total);
        expect(total - all.memoryMax).toBe(2 * GIB);
        expect(session.memoryMax).toBe(3 * GIB);
      }
    });

    await it('hold their order on every size: slow, then stop, below the limit of all', () => {
      for (const total of [1, 2, 3, 4, 6, 8, 16, 32, 64, 128].map((size) => size * GIB)) {
        const { session, all } = sessionLimits(total);
        expect(session.memoryHigh < session.memoryMax).toBe(true);
        expect(session.memoryMax < all.memoryMax).toBe(true);
        expect(all.memoryMax < total).toBe(true);
        expect(session.memoryHigh > 0).toBe(true);
      }
    });

    await it('read the device and name an amount', () => {
      expect(memTotalFrom('MemTotal:       65697000 kB\nMemFree: 1 kB\n')).toBe(65697000 * 1024);
      expect(memTotalFrom('nothing here')).toBe(null);
      expect(memoryText(14 * GIB)).toBe('14 GB');
      expect(memoryText(15.7 * GIB)).toBe('15.7 GB');
      expect(memoryText(300 * MIB)).toBe('300 MB');
    });
  });

  await describe('agent scope', async () => {
    await it('binds to the user unit lotsman runs in, and to nothing outside the user manager', () => {
      const user = '0::/user.slice/user-1000.slice/user@1000.service/app.slice';
      expect(userUnitFrom(`${user}/lotsman-listen.service\n`)).toBe('lotsman-listen.service');
      expect(userUnitFrom(`${user}/app-gnome-x\\x2dy-1.scope/sub\n`)).toBe('app-gnome-x\\x2dy-1.scope');
      expect(userUnitFrom('0::/user.slice/user-1000.slice/session-3.scope\n')).toBe(null);
      expect(userUnitFrom('')).toBe(null);
    });

    await it('escapes the owner once more, for systemd reads it unescaped', () => {
      const scope: AgentScope = { ...SMALL, unit: 'u.scope', owner: 'app-x\\x2dy.scope' };
      const [, script] = scopedCommand({ id: 'a', title: 'a', program: 'agent', args: ['acp'] }, scope).args;
      expect(script).toContain('BindsTo=app-x\\\\x2dy.scope');
      expect(script).toContain('StopPropagatedFrom=app-x\\\\x2dy.scope');
    });

    await it('puts all agents behind the desktop when the processor is full', () => {
      const scope: AgentScope = { ...SMALL, unit: 'u.scope', owner: null };
      const [, script] = scopedCommand({ id: 'a', title: 'a', program: 'agent', args: [] }, scope).args;
      expect(script).toMatch(/set-property --runtime 'app-lotsmantest\.slice'[^;]* CPUWeight=50 /);
    });

    await it('is off until the app sets it', () => {
      expect(nextAgentScope()).toBe(null);
      expect(nextAgentScope(SMALL)?.unit === nextAgentScope(SMALL)?.unit).toBe(false);
    });

    await it('reads the end from systemd, never from words', () => {
      const oom = parseScopeEnd('ActiveState=failed\nResult=oom-kill\nMemoryPeak=209715200\n');
      expect(oom).toStrictEqual({ over: true, outOfMemory: true, peakBytes: 209715200 });
      const running = parseScopeEnd('ActiveState=active\nResult=success\nMemoryPeak=[not set]\n');
      expect(running).toStrictEqual({ over: false, outOfMemory: false, peakBytes: null });
    });

    await it('is a failure of its own kind, before and after the prompt', () => {
      const error = new Error('session/prompt did not finish', {
        cause: new AgentOutOfMemoryError('fake', 14 * GIB),
      });
      expect(failureKind(error, { promptSent: true })).toBe('memory');
      expect(failureKind(error, { promptSent: false })).toBe('memory');
      expect(failureText({ kind: 'memory', bytes: 14 * GIB }).title).toContain('(14 GB)');
    });

    await it('starts the program plainly where there is no user manager', () => {
      const script = scopeOrPlain(['--slice=x.slice']);
      const result = spawnSync('sh', ['-c', script, 'sh', 'echo', 'a b', 'c'], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', XDG_RUNTIME_DIR: '/nonexistent' },
      });
      expect(result.stdout).toBe('a b c\n');
    });

    await it('starts nothing there when the limit is a must', () => {
      const [program, ...args] = strictScopeArgv(['echo', 'ran'], {
        unit: 'u.scope',
        description: 'test',
        owner: null,
        limit: SMALL.limits.all,
      });
      const result = spawnSync(program!, args, {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', XDG_RUNTIME_DIR: '/nonexistent' },
      });
      expect(result.status === 0).toBe(false);
      expect(result.stdout ?? '').toBe('');
    });
  });

  // The real thing, where there is a user manager (not in a container).
  if (process.platform !== 'linux' || !scopesWork(SMALL)) return;
  await describe('an agent and gvfs', async () => {
    await it('starts with plain local files, and keeps a value the person set', () => {
      expect(plainFilesEnv({})).toStrictEqual({ GIO_USE_VFS: 'local' });
      expect(plainFilesEnv({ GIO_USE_VFS: 'gvfs' })).toStrictEqual({});
      expect(plainFilesEnv({ GIO_USE_VFS: '' })).toStrictEqual({});
    });

    await it('reaches the program itself', async () => {
      if (process.platform === 'win32') return;
      const { ended, said } = channel('/bin/sh', ['-c', 'echo "vfs=$GIO_USE_VFS."'], null);
      await said(`vfs=${process.env.GIO_USE_VFS ?? 'local'}.`);
      await ended;
    });

    // `gjsify run` ended Lotsman because a test below an agent wrote into the file meant for Lotsman's own runner.
    await it('does not hand down the file by which gjsify ends a program that hangs', async () => {
      if (process.platform === 'win32') return;
      const before = process.env.GJSIFY_UNIT_HEARTBEAT;
      process.env.GJSIFY_UNIT_HEARTBEAT = '/nonexistent/unit.heartbeat';
      try {
        const { ended, said } = channel(
          '/bin/sh',
          ['-c', 'echo "beat=${GJSIFY_UNIT_HEARTBEAT-none}."'],
          null,
        );
        await said('beat=none.');
        await ended;
      } finally {
        if (before === undefined) delete process.env.GJSIFY_UNIT_HEARTBEAT;
        else process.env.GJSIFY_UNIT_HEARTBEAT = before;
      }
    });
  });

  await describe('agent scope — real', async () => {
    await it('keeps the pid, the pipes and the process group', async () => {
      const agent = channel(
        'sh',
        ['-c', 'echo "pid=$$"; cat /proc/self/cgroup; read x; echo "got $x"; sleep 60 & wait'],
        nextAgentScope(SMALL),
      );
      await agent.said('.scope');
      expect(agent.out()).toContain(`pid=${agent.opened.pid}\n`);
      expect(agent.out()).toContain('/app-lotsmantest.slice/lotsman-agent-');
      agent.opened.send('hello');
      await agent.said('got hello');
      agent.opened.terminate();
      const reason = await agent.ended;
      expect(reason instanceof AgentOutOfMemoryError).toBe(false);
    });

    await it('ends the one that runs out of memory, with the reason, and not the other', async () => {
      const other = channel('sh', ['-c', 'echo up; read x; echo "still $x"'], nextAgentScope(SMALL));
      await other.said('up');
      // `tail` keeps an endless line in memory; the child has a session of its own and must go too.
      const greedy = channel(
        'sh',
        ['-c', 'setsid sleep 60 & tail /dev/zero; echo survived'],
        nextAgentScope(SMALL),
      );
      const reason = await greedy.ended;
      expect(reason instanceof AgentOutOfMemoryError).toBe(true);
      expect((reason as AgentOutOfMemoryError).peakBytes! > 32 * MIB).toBe(true);
      expect(greedy.out()).toBe('');
      other.opened.send('here');
      await other.said('still here');
      expect(await other.ended).toBe(undefined);
    });

    await it('reports a program that is not there as it does without a scope', async () => {
      // `not-installed` on Node; GJS starts a detached child through `setsid`, which answers 127.
      const kindOf = async (scope: AgentScope | null) =>
        failureKind(await channel('/nonexistent/agent', [], scope).ended, { promptSent: false });
      expect(await kindOf(nextAgentScope(SMALL))).toBe(await kindOf(null));
    });

    spawnSync('systemctl', ['--user', 'revert', SMALL.slice], { stdio: 'ignore' });
  });
};
