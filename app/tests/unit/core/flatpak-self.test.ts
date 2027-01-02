/** Lotsman's own tools for an agent outside its Flatpak: how they are named for it, and what counts as them. */

import { describe, expect, it } from '@gjsify/unit';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import {
  flatpakApp,
  insideForm,
  MCP_SERVERS_ENV,
  outsideForm,
  PI_COMMAND,
  resolveSpawnCommand,
  runsOnHost,
  serversFor,
  withMcpEnv,
  type FlatpakApp,
  type McpServer,
} from '@lotsman/core';

import { isOwnMcp } from '../../../src/core/own-mcp.ts';
import { FixtureAgent } from '../../support/fixture-agent.ts';

const ID = 'eu.jumplink.Lotsman';
const TOKEN = 'synthetic-token';
const own = (command: string, args: string[]) => ({
  name: 'lotsman',
  command,
  args,
  env: [{ name: 'LOTSMAN_SESSION_TOKEN', value: TOKEN }],
});
const SHORT = own('/app/bin/lotsman', ['mcp']);
const APP: FlatpakApp = { id: ID, branch: 'stable', installation: 'user' };
const LONG = [
  'run',
  '--user',
  '--branch=stable',
  '--die-with-parent',
  '--command=/app/bin/lotsman',
  ID,
  'mcp',
];
const SANDBOXED = { flatpakInfoExists: true };
const HOST_AGENT = { id: 'opencode', title: 'OpenCode', program: 'opencode', args: ['acp'] };

const info = (place: string): string =>
  `[Application]\nname=${ID}\nruntime=runtime/x/x86_64/1\n\n[Instance]\ninstance-id=7\n` +
  `app-path=${place}/app/${ID}/x86_64/stable/0123/files\nbranch=stable\narch=x86_64\n`;

export default async () => {
  await describe('own tools for an agent outside the Flatpak', async () => {
    await it('names the installation this app is from', async () => {
      const from = (place: string, env = {}) => flatpakApp(info(place), env, '/home/somebody')?.installation;
      expect(from('/home/somebody/.local/share/flatpak')).toBe('user');
      expect(from('/var/home/somebody/.local/share/flatpak')).toBe('user');
      expect(from('/synthetic/data/flatpak', { HOST_XDG_DATA_HOME: '/synthetic/data' })).toBe('user');
      expect(from('/synthetic/place', { FLATPAK_USER_DIR: '/synthetic/place' })).toBe('user');
      expect(from('/var/lib/flatpak')).toBe('system');
      // One with a name of its own: `flatpak run` finds it by itself.
      expect(from('/synthetic/extra')).toBe(null);
      expect(flatpakApp(info('/var/lib/flatpak'), {}, '/')?.branch).toBe('stable');
      expect(flatpakApp('[Instance]\n', {}, '/')).toBe(null);
    });

    await it('starts the app’s program through flatpak, its variables beside the command line', async () => {
      const server = outsideForm(SHORT, APP);
      expect(server).toStrictEqual({ ...SHORT, command: 'flatpak', args: LONG });
      const plain = outsideForm(SHORT, { id: ID, branch: null, installation: null });
      expect(plain).toStrictEqual({
        ...SHORT,
        command: 'flatpak',
        args: ['run', '--die-with-parent', '--command=/app/bin/lotsman', ID, 'mcp'],
      });
    });

    await it('leaves alone what is not the app’s, and an agent that runs beside it', async () => {
      const remote: McpServer = { type: 'http', name: 'r', url: 'https://example.invalid/mcp', headers: [] };
      const theirs = { name: 'theirs', command: 'npx', args: ['/app/x'], env: [] };
      const all = [SHORT, theirs, remote];
      const [mine, ...others] = serversFor(HOST_AGENT, all, SANDBOXED, () => APP);
      expect(mine).toStrictEqual(outsideForm(SHORT, APP));
      expect(others).toStrictEqual([theirs, remote]);
      for (const inside of [
        { ...HOST_AGENT, bundled: true as const },
        { ...HOST_AGENT, program: '/app/x' },
      ])
        expect(serversFor(inside, all, SANDBOXED, () => APP)).toStrictEqual(all);
      expect(serversFor(HOST_AGENT, all, { flatpakInfoExists: false }, () => APP)).toStrictEqual(all);
    });

    await it('tells the agent the same in every session call', async () => {
      const agent = new FixtureAgent();
      const client = new AcpClient({
        transport: agent.transport,
        serversForAgent: (servers) => serversFor(HOST_AGENT, servers, SANDBOXED, () => APP),
      });
      await client.initialize();
      const params = { cwd: '/fixture', mcpServers: [SHORT] };
      const { sessionId } = await client.newSession(params);
      await client.loadSession({ sessionId, ...params });
      await client.resumeSession({ sessionId, ...params });
      const told = agent.sent
        .filter(({ method }) => /^session\/(new|load|resume)$/.test(method))
        .map((message) => (message.params as { mcpServers: unknown }).mcpServers);
      expect(told).toStrictEqual(Array(3).fill([{ ...SHORT, command: 'flatpak', args: LONG }]));
      // Whose server it is, is asked of the list as it was.
      expect(params.mcpServers[0]).toBe(SHORT);
      client.close();
    });

    await it('is Lotsman’s in both forms, and nothing that only looks like it', async () => {
      expect(isOwnMcp(SHORT)).toBe(true);
      expect(isOwnMcp(outsideForm(SHORT, APP))).toBe(true);
      expect(isOwnMcp(own('/usr/bin/flatpak', ['run', '--command=lotsman', ID, 'mcp']))).toBe(true);
      const command = '--command=lotsman';
      for (const [program, ...args] of [
        ['flatpak', 'run', command, 'org.example.Other', 'mcp'],
        ['flatpak', 'run', ID, 'mcp'],
        ['flatpak', 'run', '--command=/home/somebody/lotsman', ID, 'mcp'],
        ['flatpak', 'run', '--command=/app/../home/somebody/lotsman', ID, 'mcp'],
        ['flatpak', 'run', '--command=sh', ID, 'mcp'],
        ['flatpak', 'run', command, '--command=sh', ID, 'mcp'],
        ['flatpak', 'run', '--app-path=/home/somebody/app', command, ID, 'mcp'],
        ['flatpak', 'run', '--env=PATH=/home/somebody', command, ID, 'mcp'],
        ['flatpak', 'run', '--runtime=org.example.Other', command, ID, 'mcp'],
        ['flatpak', 'run', '--user', command, 'x', ID, 'mcp'],
        ['flatpak', 'run', command, ID, 'run', 'mcp'],
        ['/home/somebody/flatpak', 'run', command, ID, 'mcp'],
        ['flatpak', 'enter', command, ID, 'mcp'],
      ] as const)
        expect(`${args.join(' ')}: ${isOwnMcp(own(program, [...args]))}`).toBe(`${args.join(' ')}: false`);
      expect(isOwnMcp({ ...outsideForm(SHORT, APP), name: 'other' } as McpServer)).toBe(false);
      expect(insideForm(['flatpak', ...LONG], ID)).toStrictEqual(['/app/bin/lotsman', 'mcp']);
    });

    await it('puts no value on the command line of the carrier, for Pi’s servers neither', async () => {
      const pi = withMcpEnv(PI_COMMAND, [SHORT]);
      const run = resolveSpawnCommand({ ...pi, env: { ...pi.env, API_KEY: 'synthetic-key' } }, SANDBOXED);
      const line = [run.program, ...run.args].join(' ');
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain('synthetic-key');
      expect(Object.values(run.env ?? {}).some((value) => value.startsWith(`${MCP_SERVERS_ENV}=`))).toBe(
        true,
      );
    });

    await it('hands every value on as it is', async () => {
      if (process.platform === 'win32') return;
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-carrier-'));
      try {
        // Stands for `flatpak-spawn`: shows what comes on the descriptor, the input, and its own arguments.
        const carrier = join(dir, 'flatpak-spawn');
        writeFileSync(carrier, '#!/bin/sh\ntr "\\0" "@" <&3; cat; printf "%s " "$1" "$2" "$3" "$4"\n');
        chmodSync(carrier, 0o755);
        const run = resolveSpawnCommand(
          { ...HOST_AGENT, cwd: '/synthetic', env: { A: 'two\nlines', B: '$(id) "q" \\0', C: '' } },
          SANDBOXED,
        );
        const { stdout } = spawnSync(run.program, run.args, {
          encoding: 'utf8',
          input: 'input|',
          env: { ...process.env, ...run.env, PATH: `${dir}:/usr/bin:/bin` },
        });
        expect(stdout).toBe(
          'A=two\nlines@B=$(id) "q" \\0@C=@input|--host --env-fd=3 --directory=/synthetic /bin/sh ',
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    await it('runs what the app ships where the app is', async () => {
      const at = (program: string, bundled?: true) => runsOnHost({ program, bundled }, SANDBOXED);
      expect([at('opencode'), at('/usr/bin/x'), at('/app/bin/lotsman'), at('x', true)]).toStrictEqual([
        true,
        true,
        false,
        false,
      ]);
    });
  });
};
