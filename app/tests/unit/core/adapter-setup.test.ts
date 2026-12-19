/**
 * An agent whose own program is installed but whose ACP adapter is not (ADR 0038 point 2): shown and
 * set up on request, never hidden. Facts are synthetic; the npm run is a scripted spawn.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  adapterSetupFor,
  adaptersToInstall,
  detectAgents,
  installAdapter,
  type AgentFacts,
} from '@lotsman/core';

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
};
