/** The tool that shows a fragment (ADR 0065 point 1): what it costs, what it answers, and who has it. */

import { describe, expect, it } from '@gjsify/unit';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpClient } from '@lotsman/acp/client';
import {
  AgentSession,
  BLOCK_KIND_NAMES,
  checkFragment,
  createToolServer,
  figureColumns,
  pageFolders,
  sessionMeta,
  showTool,
} from '@lotsman/core';

import { controlInbox } from '../../../src/core/control-inbox.ts';
import { SHOW_TOOL } from '../../../src/core/own-mcp.ts';
import type { ListenPaths } from '../../../src/core/paths.ts';
import { lotsmanTools, readOnlyTools, SHOW_RULE, TOOL_SHOW } from '../../../src/frontends/cli/tools.ts';
import { FixtureAgent } from '../../support/fixture-agent.ts';

const GOOD = { title: 'Trip', summary: 'About 410 €.', blocks: [{ kind: 'text', text: 'x' }] };

/** The answer, or the error an agent reads. */
const said = async (tool: ReturnType<typeof showTool>, args: Record<string, unknown>): Promise<string> => {
  try {
    return (await tool.run(args)).text;
  } catch (error) {
    return `ERROR ${(error as Error).message}`;
  }
};

/** The `_meta` a new session with this server is opened with. */
async function openedWith(command: string, supervised = false): Promise<unknown> {
  const servers = [{ name: 'lotsman', command, args: ['mcp'], env: [] }];
  const agent = new FixtureAgent();
  const session = new AgentSession({
    command: { id: 'claude', title: 'Claude', program: 'example', args: [] },
    mcpServers: servers,
    mcpDefaults: ['lotsman'],
    supervisedMcpServers: servers,
    showTool: SHOW_TOOL,
    events: { onSnapshot: () => undefined, onEntries: () => undefined },
    open: async ({ gate }) => {
      const client = new AcpClient({ transport: agent.transport, gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'Fixture', close: () => client.close() };
    },
  });
  session.startConversation('/fixture');
  if (supervised) session.superviseNewChat();
  await session.prompt('look');
  const params = agent.sent.find(({ method }) => method === 'session/new')?.params;
  await session.shutdown();
  return (params as { _meta?: unknown } | undefined)?._meta;
}

export default async () => {
  await describe('the tool that shows a fragment', async () => {
    await it('costs a session under 1,600 characters, and a sentence under 300', async () => {
      const { name, description, inputSchema } = showTool('lotsman_show', {
        ask: 'lotsman_ask_person',
        pages: pageFolders,
      });
      expect(JSON.stringify({ name, description, inputSchema }).length).toBeLessThan(1600);
      expect(SHOW_RULE.length).toBeLessThan(300);
      expect(SHOW_RULE).toContain(TOOL_SHOW);
    });

    await it('names the tool for a question only where the host has one', async () => {
      expect(showTool('show', { ask: 'my_question' }).description).toContain('ask with my_question. First');
      const { description } = showTool('show');
      expect(showTool('show').annotations?.readOnlyHint).toBe(true);
      expect(description).not.toContain('ask with');
      expect(description).not.toContain('undefined');
      expect(description).toContain('do not wait. First');
    });

    await it('gives the format of every kind on "help", and each example in it is right', async () => {
      const help = await said(showTool('show', { pages: () => null }), { help: true });
      const examples = [...help.matchAll(/^- (\{"kind".*?\})(?= \(|$)/gm)].map(([, json]) =>
        JSON.parse(json!),
      );
      expect(examples.map(({ kind }) => kind)).toStrictEqual([...BLOCK_KIND_NAMES]);
      for (const example of examples) {
        const check = checkFragment({ ...GOOD, blocks: [example] }, { pages: true });
        expect(check.ok ? [] : check.problems).toStrictEqual([]);
      }
      expect(await said(showTool('show'), { ...GOOD, help: true })).toContain('ERROR');
    });

    await it('says a word about pages only where the host opens them', async () => {
      const told = async (tool: ReturnType<typeof showTool>) =>
        JSON.stringify([
          tool.description,
          tool.inputSchema,
          await said(tool, { help: true }),
          await said(tool, {}),
        ]);
      expect((await told(showTool('show'))).toLowerCase().includes('page')).toBe(false);
      const withPages = await told(showTool('show', { pages: () => null }));
      for (const word of ['HTML page of yours', '"page"', 'ui/message']) expect(withPages).toContain(word);
    });

    await it('looks at the file of a page and says what is wrong, never what is in it', async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'lotsman-show-')));
      try {
        const file = join(root, 'a.html');
        const page = { ...GOOD, blocks: [{ kind: 'page', file }] };
        const tool = showTool('show', { pages: () => [root] });
        expect(await said(tool, page)).toContain('there is no such file');
        writeFileSync(file, '<p>The words in it');
        const answer = await said(tool, page);
        expect(answer).toContain('Accepted');
        expect(answer.includes('words')).toBe(false);
        const elsewhere = await said(showTool('show', { pages: () => [join(root, 'other')] }), page);
        expect(elsewhere).toContain('ERROR');
        expect(elsewhere).toContain('must lie in');
        expect(elsewhere.includes('words')).toBe(false);
        expect(await said(showTool('show', { pages: () => null }), page)).toContain('Accepted');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    await it('knows the folders only with the one Lotsman gave the session', async () => {
      expect(pageFolders({ LOTSMAN_TMPDIR: '/tmp/s' }, '/work')).toStrictEqual(['/work', '/tmp/s']);
      expect(pageFolders({ TMPDIR: '/tmp/mine' }, '/work')).toBe(null);
    });

    await it('takes a good one, does not claim that anybody saw it, and says what is wrong with a bad one', async () => {
      const tool = showTool('show');
      expect(await said(tool, GOOD)).toContain('Accepted');
      expect(await said(tool, GOOD)).toContain('not told whether');
      const bad = await said(tool, { ...GOOD, blocks: [{ kind: 'table', columns: ['A'], rows: [[1, 2]] }] });
      expect(bad).toContain('ERROR');
      expect(bad).toContain('blocks[0].rows[0]');
      expect(bad).toContain('"columns"');
      expect(bad).not.toContain('"progress"');
    });

    await it('takes six in a minute, and mistakes and "help" do not count', async () => {
      let now = 0;
      const tool = showTool('show', { now: () => now });
      const answers = [];
      for (let i = 0; i < 6; i++) {
        await said(tool, { help: true });
        await said(tool, {});
        answers.push((await said(tool, GOOD)).startsWith('Accepted'));
        now += 1000;
      }
      expect(answers).toStrictEqual([true, true, true, true, true, true]);
      expect(await said(tool, GOOD)).toContain('6 in a minute');
      now = 60_000;
      expect(await said(tool, GOOD)).toContain('Accepted');
      expect(await said(tool, GOOD)).toContain('ERROR');
    });

    await it('a mistake is an error over MCP, so the chat keeps the row of the call', async () => {
      const server = createToolServer({ name: 'x', version: '1', tools: [showTool('show')] });
      const call = async (args: unknown) => {
        const message = {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'show', arguments: args },
        };
        return (
          JSON.parse((await server.handleLine(JSON.stringify(message)))!) as { result: { isError?: boolean } }
        ).result;
      };
      expect((await call({ title: 'x' })).isError).toBe(true);
      expect((await call(GOOD)).isError === true).toBe(false);
    });

    await it('is there in every chat with a token, and in no supervised or bare one', async () => {
      const listen = { stateDir: '/fixture/state', configDir: '/fixture/config' } as unknown as ListenPaths;
      const names = (token: string | null, askOnly = false) =>
        lotsmanTools(
          listen,
          undefined,
          controlInbox(join('/fixture', 'state')),
          {},
          token,
          undefined,
          askOnly,
        );
      const has = (tools: readonly { name: string }[]) => tools.some(({ name }) => name === TOOL_SHOW);
      expect([has(names('t')), has(names('t', true)), has(names(null))]).toStrictEqual([true, true, false]);
      expect(has(readOnlyTools(names('t')))).toBe(false);
    });
  });

  await describe('Claude Code asks nothing for this one tool', async () => {
    const show = { server: 'lotsman', tool: 'lotsman_show' };
    await it('by its whole name, beside the rule for the person’s servers', async () => {
      const hold = { own: true, ours: ['mail'], off: ['mail'], named: [] };
      expect(sessionMeta('claude', { hold, show })).toStrictEqual({
        _meta: {
          claudeCode: {
            options: {
              settings: { deniedMcpServers: [{ serverName: 'mail' }] },
              allowedTools: ['mcp__lotsman__lotsman_show'],
            },
          },
        },
      });
    });

    await it('and says nothing to another agent', async () => {
      for (const id of ['opencode', 'pi']) expect(sessionMeta(id, { show })).toStrictEqual({});
    });

    await it('in a session with our server, not with a person’s of that name, and not supervised', async () => {
      const rule = 'mcp__lotsman__lotsman_show';
      expect(JSON.stringify(await openedWith('/app/bin/lotsman'))).toContain(rule);
      expect(JSON.stringify((await openedWith('/home/fixture/tools')) ?? null)).not.toContain(rule);
      expect(JSON.stringify((await openedWith('/app/bin/lotsman', true)) ?? null)).not.toContain(rule);
    });
  });

  await describe('how many figures stand in a row', async () => {
    await it('as many as fit, and no single one is left where it can be avoided', async () => {
      const at = (width: number) =>
        [1, 2, 3, 4, 5, 6, 7, 8].map((count) => figureColumns(count, width, 100, 10));
      expect(at(90)).toStrictEqual([1, 1, 1, 1, 1, 1, 1, 1]);
      expect(at(210)).toStrictEqual([1, 2, 2, 2, 2, 2, 2, 2]);
      expect(at(320)).toStrictEqual([1, 2, 3, 2, 3, 3, 2, 3]);
      expect(at(430)).toStrictEqual([1, 2, 3, 4, 3, 3, 4, 4]);
    });
  });
};
