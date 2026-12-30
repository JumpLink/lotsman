/**
 * Subagents are Lotsman sessions: every agent learns, in the same words through the tool, the MCP
 * server's instructions and Pi's system prompt, that delegating means `lotsman_session_start` and never
 * an agent CLI started from the shell (an invisible, unstoppable agent without a transcript).
 */

import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createToolServer, SESSION_TMP_RULE } from '@lotsman/core';

import lotsmanPi from '../../../../pi-extension/extension.ts';
import {
  LIST_RULE,
  SHOW_RULE,
  lotsmanInstructions,
  lotsmanTools,
  WORKTREE_RULE,
} from '../../../src/frontends/cli/tools.ts';
import { controlInbox } from '../../../src/core/control-inbox.ts';
import type { ListenPaths } from '../../../src/core/paths.ts';

const SHELL_AGENTS = ['claude -p', 'opencode run', 'pi -p'];

function listenIn(dir: string): ListenPaths {
  return {
    stateDir: join(dir, 'state'),
    configDir: join(dir, 'config'),
  } as unknown as ListenPaths;
}

function mentionsTheRule(text: string): void {
  expect(text).toContain('lotsman_session_start');
  expect(text.toLowerCase()).toContain('subagent');
  for (const cli of SHELL_AGENTS) expect(text).toContain(cli);
}

export default async () => {
  await describe('subagents are lotsman sessions', async () => {
    await it('the start tool says so, with the shell CLIs it replaces', () => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-sub-'));
      const tools = lotsmanTools(
        listenIn(dir),
        undefined,
        controlInbox(join(dir, 'state')),
        {},
        'synthetic-token',
      );
      const start = tools.find((tool) => tool.name === 'lotsman_session_start');
      mentionsTheRule(start!.description);
    });

    await it('the server instructions say so only where the session tools are', async () => {
      mentionsTheRule(lotsmanInstructions('synthetic-token', false)!);
      expect(lotsmanInstructions('synthetic-token', false)!).toContain(WORKTREE_RULE);
      expect(lotsmanInstructions('synthetic-token', false)!).toContain(LIST_RULE);
      expect(lotsmanInstructions(null, false)).toBeNull();
      // Showing data needs no session tools, only a chat.
      expect(lotsmanInstructions('synthetic-token', true)).toBe(SHOW_RULE);
      expect(lotsmanInstructions('synthetic-token', false)!).toContain(SHOW_RULE);
      // What TMPDIR is, wherever Lotsman gave the agent one.
      expect(lotsmanInstructions(null, true, true)).toBe(SESSION_TMP_RULE);
      expect(lotsmanInstructions('synthetic-token', false, true)!.endsWith(SESSION_TMP_RULE)).toBe(true);
      const server = createToolServer({
        name: 'lotsman',
        version: '1',
        tools: [],
        instructions: 'Use the tools.',
      });
      const line = await server.handleLine(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      );
      expect((JSON.parse(line!) as { result: { instructions?: string } }).result.instructions).toBe(
        'Use the tools.',
      );
      const bare = createToolServer({ name: 'lotsman', version: '1', tools: [] });
      const plain = await bare.handleLine(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      );
      expect('instructions' in (JSON.parse(plain!) as { result: object }).result).toBe(false);
    });

    await it("Pi's system prompt says so when its lotsman server holds a session token", async () => {
      // These tests may run in a session of Lotsman's themselves.
      const { TMPDIR, LOTSMAN_TMPDIR } = process.env;
      delete process.env['LOTSMAN_TMPDIR'];
      const run = async (env: Record<string, string>) => {
        const handlers = new Map<string, (event: { systemPrompt: string }) => unknown>();
        process.env['LOTSMAN_MCP_SERVERS'] = JSON.stringify([
          { name: 'lotsman', config: { command: '/synthetic/lotsman', args: ['mcp'], env } },
        ]);
        await lotsmanPi({
          registerMcpServer: () => undefined,
          on: (name, handler) => void handlers.set(name, handler),
        });
        const handler = handlers.get('before_agent_start');
        return handler
          ? (handler({ systemPrompt: 'BASE' }) as { systemPrompt: string } | undefined)
          : undefined;
      };
      const told = await run({ LOTSMAN_SESSION_TOKEN: 'synthetic' });
      expect(told!.systemPrompt.startsWith('BASE')).toBe(true);
      mentionsTheRule(told!.systemPrompt);
      expect(told!.systemPrompt).toContain(WORKTREE_RULE);
      expect(told!.systemPrompt).toContain(LIST_RULE);
      expect(told!.systemPrompt).toContain(SHOW_RULE);
      const asking = await run({ LOTSMAN_SESSION_TOKEN: 'synthetic', LOTSMAN_TOOLS_SCOPE: 'ask' });
      expect(asking!.systemPrompt).toBe(`BASE\n\n${SHOW_RULE}`);
      expect(await run({ LOTSMAN_SESSION_TOKEN: 'synthetic', LOTSMAN_TOOLS_SCOPE: 'read' })).toBeUndefined();
      expect(await run({})).toBeUndefined();
      process.env['TMPDIR'] = process.env['LOTSMAN_TMPDIR'] = '/synthetic/tmp';
      expect((await run({}))!.systemPrompt).toBe(`BASE\n\n${SESSION_TMP_RULE}`);
      process.env['TMPDIR'] = '/synthetic/own';
      expect(await run({})).toBeUndefined();
      expect(process.env['LOTSMAN_MCP_SERVERS']).toBeUndefined();
      for (const [name, value] of Object.entries({ TMPDIR, LOTSMAN_TMPDIR }))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });

    await it('Pi’s extension leaves no token behind when it cannot hold Pi’s own servers', async () => {
      process.env['LOTSMAN_MCP_SERVERS'] = '[]';
      process.env['LOTSMAN_MCP_OWN'] = JSON.stringify({ start: false, without: [] });
      const registered: string[] = [];
      let failed = false;
      // No Pi here, so its MCP support cannot be loaded. Not caught: Pi ends then, with none of them started.
      const loading = lotsmanPi({ registerMcpServer: (name) => void registered.push(name) }).catch(
        () => (failed = true),
      );
      expect(process.env['LOTSMAN_MCP_SERVERS']).toBeUndefined();
      expect(process.env['LOTSMAN_MCP_OWN']).toBeUndefined();
      await loading;
      expect(failed).toBe(true);
    });
  });
};
