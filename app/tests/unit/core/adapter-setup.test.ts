/**
 * An agent whose own program is installed but whose ACP adapter is not (ADR 0038 point 2): shown and
 * set up on request, never hidden. Facts are synthetic; the npm run is a scripted spawn.
 */
import { EventEmitter } from 'node:events';

import { describe, expect, it } from '@gjsify/unit';

import {
  adapterSetupFor,
  adapterOutcomeView,
  adapterQuestionView,
  adapterRowView,
  adaptersToInstall,
  detectAgents,
  installAdapter,
  runAdapterInstall,
  type AdapterOffer,
  type AgentFacts,
} from '@lotsman/core';

const CLAUDE_OFFER: AdapterOffer = {
  id: 'claude',
  label: 'Claude Code',
  command: 'npm install --global @agentclientprotocol/claude-agent-acp',
};

function facts(over: Partial<AgentFacts> & { id: string }): AgentFacts {
  return { hostPath: null, hostVersion: null, bundledExists: false, ...over };
}

export default async () => {
  await describe('adapter setup — detection', async () => {
    await it('claude on PATH without claude-agent-acp is listed as needing its adapter', async () => {
      const detections = detectAgents([facts({ id: 'claude', companionPath: '/usr/bin/claude' })], []);
      expect(detections[0]?.source).toBe('none');
      expect(detections[0]?.needsAdapter).toBe(true);
      const offered = adaptersToInstall(detections);
      expect(offered.map((entry) => entry.id)).toStrictEqual(['claude']);
      expect(offered[0]?.label).toBe('Claude Code');
      expect(offered[0]?.command).toContain('@agentclientprotocol/claude-agent-acp');
    });

    await it('nothing is offered when the adapter is there, or the agent itself is not', async () => {
      const detections = detectAgents(
        [
          facts({ id: 'claude', hostPath: '/usr/bin/claude-agent-acp', companionPath: '/usr/bin/claude' }),
          facts({ id: 'pi' }),
          facts({ id: 'opencode', companionPath: '/usr/bin/whatever' }),
        ],
        [],
      );
      expect(detections.some((entry) => entry.needsAdapter === true)).toBe(false);
      expect(adaptersToInstall(detections)).toStrictEqual([]);
    });

    await it('pi without pi-acp is offered the same way', async () => {
      const offered = adaptersToInstall(
        detectAgents([facts({ id: 'pi', companionPath: '/usr/bin/pi' })], []),
      );
      expect(offered[0]?.command).toContain('pi-acp');
    });

    await it('opencode has no adapter to set up', async () => {
      expect(adapterSetupFor('opencode')).toBe(null);
      expect(adapterSetupFor('claude')?.companion).toBe('claude');
    });
  });

  await describe('adapter setup — the install run', async () => {
    await it('runs npm install --global with the adapter package, and reports the exit', async () => {
      const runs: string[][] = [];
      const ok = await installAdapter('claude', {
        run: async (argv) => {
          runs.push([...argv]);
          return 0;
        },
        sandboxed: false,
      });
      expect(ok).toStrictEqual({ ok: true });
      expect(runs).toStrictEqual([['npm', 'install', '--global', '@agentclientprotocol/claude-agent-acp']]);
    });

    await it('inside a Flatpak it runs on the host, where the agent lives', async () => {
      const runs: string[][] = [];
      await installAdapter('claude', {
        run: async (argv) => {
          runs.push([...argv]);
          return 0;
        },
        sandboxed: true,
      });
      expect(runs[0]?.slice(0, 2)).toStrictEqual(['flatpak-spawn', '--host']);
      expect(runs[0]).toContain('npm');
    });

    await it('a failed run says so by exit code, and a missing npm by kind', async () => {
      const failed = await installAdapter('claude', { run: async () => 1, sandboxed: false });
      expect(failed).toStrictEqual({ ok: false, kind: 'failed', code: 1 });
      const missing = await installAdapter('claude', {
        run: async () => {
          throw Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' });
        },
        sandboxed: false,
      });
      expect(missing).toStrictEqual({ ok: false, kind: 'no-npm', code: null });
      // Inside a Flatpak the host's shell answers 127 for a program it does not have.
      const hostMissing = await installAdapter('claude', { run: async () => 127, sandboxed: true });
      expect(hostMissing).toStrictEqual({ ok: false, kind: 'no-npm', code: 127 });
    });

    await it('refuses an agent with no adapter to set up, without running anything', async () => {
      let ran = false;
      const result = await installAdapter('opencode', {
        run: async () => {
          ran = true;
          return 0;
        },
        sandboxed: false,
      });
      expect(result).toStrictEqual({ ok: false, kind: 'unknown', code: null });
      expect(ran).toBe(false);
    });
  });

  await describe('adapter setup — what the person is shown', async () => {
    await it('the row names the agent and that it needs its adapter, never as startable', async () => {
      const row = adapterRowView(CLAUDE_OFFER);
      expect(row.title).toBe('Claude Code');
      expect(row.subtitle).toBe('Needs its adapter');
      expect(row.button).toBe('Install…');
    });

    await it('the question shows the exact command before anything runs, and Cancel is the default', async () => {
      const question = adapterQuestionView(CLAUDE_OFFER);
      expect(question.heading).toBe('Install the adapter for Claude Code?');
      expect(question.command).toBe(CLAUDE_OFFER.command);
      expect(question.body.includes('npm')).toBe(true);
      expect(question.cancel).toBe('Cancel');
      expect(question.install).toBe('Install');
    });

    await it('a success says a restart is needed, and offers nothing to copy', async () => {
      const done = adapterOutcomeView({ ok: true }, CLAUDE_OFFER);
      expect(done.heading).toBe('Adapter installed');
      expect(done.body.includes('Claude Code')).toBe(true);
      expect(done.body.includes('again')).toBe(true);
      expect(done.command).toBe(null);
    });

    await it('only a success offers the restart, with its two button labels', async () => {
      const done = adapterOutcomeView({ ok: true }, CLAUDE_OFFER);
      expect(done.restart).toStrictEqual({ now: 'Restart now', later: 'Later' });
      expect(adapterOutcomeView({ ok: false, kind: 'no-npm', code: 127 }, CLAUDE_OFFER).restart).toBe(null);
      expect(adapterOutcomeView({ ok: false, kind: 'failed', code: 1 }, CLAUDE_OFFER).restart).toBe(null);
    });

    await it('without npm the command is shown to copy', async () => {
      const view = adapterOutcomeView({ ok: false, kind: 'no-npm', code: 127 }, CLAUDE_OFFER);
      expect(view.heading).toBe('npm was not found');
      expect(view.command).toBe(CLAUDE_OFFER.command);
    });

    await it('a failed run names its exit code and still shows the command', async () => {
      const view = adapterOutcomeView({ ok: false, kind: 'failed', code: 243 }, CLAUDE_OFFER);
      expect(view.heading).toBe('The installation did not finish');
      expect(view.body.includes('243')).toBe(true);
      expect(view.command).toBe(CLAUDE_OFFER.command);
      const noCode = adapterOutcomeView({ ok: false, kind: 'failed', code: null }, CLAUDE_OFFER);
      expect(noCode.body.includes('null')).toBe(false);
      expect(noCode.command).toBe(CLAUDE_OFFER.command);
    });
  });

  await describe('adapter setup — the real run', async () => {
    function scripted(exit: number | null, calls: string[][], kills: string[]) {
      return ((program: string, args: readonly string[]) => {
        calls.push([program, ...args]);
        const child = Object.assign(new EventEmitter(), {
          kill: (signal: string) => {
            kills.push(signal);
            setTimeout(() => child.emit('exit', null), 0);
            return true;
          },
        });
        if (exit !== null) setTimeout(() => child.emit('exit', exit), 0);
        return child;
      }) as never;
    }
    const host = { flatpakInfoExists: false };

    await it('runs npm through the person shell, with no stdio, and reads the exit', async () => {
      const calls: string[][] = [];
      const run = runAdapterInstall('claude', { spawn: scripted(0, calls, []), facts: host });
      expect(await run.done).toStrictEqual({ ok: true });
      expect(calls[0]?.[0]).toBe('/bin/sh');
      expect(calls[0]?.slice(-4)).toStrictEqual([
        'npm',
        'install',
        '--global',
        '@agentclientprotocol/claude-agent-acp',
      ]);
    });

    await it('cancel ends npm and settles as null, not as a failure', async () => {
      const kills: string[] = [];
      const run = runAdapterInstall('claude', { spawn: scripted(null, [], kills), facts: host });
      run.cancel();
      expect(await run.done).toBe(null);
      expect(kills).toStrictEqual(['SIGTERM']);
    });
  });
};
