/**
 * `lotsman_ask_person` waits a bounded time per call (ADR 0032, 2026-12-14): "still open" with the id,
 * a second call with the id waits for the SAME question, an answer between calls is kept, no guess ever.
 * Progress notifications go out while waiting. Synthetic temp directories only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createToolServer } from '@lotsman/core';

import { controlInbox } from '../../../src/core/control-inbox.ts';
import { ASK_SLICES, askPersonTool, TOOL_ASK_PERSON } from '../../../src/frontends/cli/tools.ts';

const TOKEN = 'synthetic-ask-token-0001';
const NO_SLEEP = { pollMs: 1, maxPolls: 2, sleep: async () => {} };

export default async () => {
  await describe('lotsman_ask_person: bounded wait and resume', async () => {
    const run = async (body: (dir: string) => Promise<void>) => {
      const dir = mkdtempSync(join(tmpdir(), 'lotsman-ask-'));
      try {
        await body(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const filed = (dir: string) => readdirSync(join(dir, 'control-requests'));

    await it('keeps one 30 s call below the agents default MCP timeout', () => {
      expect(ASK_SLICES * 5_000).toBeLessThan(60_000);
    });

    await it('a folder is asked for and not waited for', async () => {
      await run(async (dir) => {
        const control = controlInbox(dir);
        const args = { folder: '/synthetic/books', question: 'These are invoices.' };
        const said = askPersonTool(control, TOKEN, {
          ...NO_SLEEP,
          sleep: async () => {
            const request = control.take()[0];
            if (!request) return;
            expect(request.args).toStrictEqual(args);
            control.respond(request.id, { ok: true, text: 'Asked.', data: { status: 'asked' } });
          },
        }).run(args);
        expect(await said).toStrictEqual({ text: 'Asked.', data: { status: 'asked' } });
      });
    });

    await it('returns "still open" with the id, never an answer, when nobody answered', async () => {
      await run(async (dir) => {
        const control = controlInbox(dir);
        const tool = askPersonTool(control, TOKEN, NO_SLEEP);
        const result = await tool.run({ question: 'Which one?', choices: ['a', 'b'] });
        const id = control.take()[0]!.id;
        expect(result.text).toContain('Still open');
        expect(result.text).toContain(id);
        expect(result.data).toStrictEqual({ status: 'pending', id });
        expect(result.text).not.toContain('Not answered');
      });
    });

    await it('resumes the same question by id: no second request is filed', async () => {
      await run(async (dir) => {
        const control = controlInbox(dir);
        const tool = askPersonTool(control, TOKEN, NO_SLEEP);
        await tool.run({ question: 'Which one?' });
        expect(filed(dir).length).toBe(1);
        const id = control.take()[0]!.id;
        const again = await tool.run({ id });
        expect(again.data).toStrictEqual({ status: 'pending', id });
        expect(control.take().length).toBe(0);
        control.respond(id, {
          ok: true,
          text: 'The person chose:\nb',
          data: { status: 'answered', answer: 'b' },
        });
        const done = await tool.run({ id });
        expect(done.text).toContain('b');
        expect(done.data?.['status']).toBe('answered');
        expect(control.take().length).toBe(0);
      });
    });

    await it('keeps an answer that arrives between calls', async () => {
      await run(async (dir) => {
        const control = controlInbox(dir);
        const tool = askPersonTool(control, TOKEN, NO_SLEEP);
        await tool.run({ question: 'Which one?' });
        const id = control.take()[0]!.id;
        // The agent is between two calls; the person answers now.
        control.respond(id, { ok: true, text: 'The person answered:\nlater', data: { status: 'answered' } });
        expect((await tool.run({ id })).text).toContain('later');
      });
    });

    await it('refuses a malformed id and an id with other arguments', async () => {
      await run(async (dir) => {
        const tool = askPersonTool(controlInbox(dir), TOKEN, NO_SLEEP);
        let failed = 0;
        for (const args of [
          { id: '../x' },
          { id: 5 },
          { id: '00000000-0000-0000-0000-000000000000', question: 'again?' },
          {},
        ])
          try {
            await tool.run(args);
          } catch {
            failed++;
          }
        expect(failed).toBe(4);
      });
    });

    await it('sends a progress notification per slice when the caller gave a progressToken', async () => {
      await run(async (dir) => {
        const control = controlInbox(dir);
        const server = createToolServer({
          name: 't',
          version: '0',
          tools: [askPersonTool(control, TOKEN, NO_SLEEP, 3)],
        });
        const notes: string[] = [];
        const call = (meta: object) =>
          server.handleLine(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: TOOL_ASK_PERSON, arguments: { question: 'Q?' }, ...meta },
            }),
            (line) => notes.push(line),
          );
        const reply = JSON.parse((await call({ _meta: { progressToken: 'p1' } }))!);
        expect(reply.result.structuredContent.status).toBe('pending');
        expect(notes.length).toBe(3);
        const first = JSON.parse(notes[0]!);
        expect(first.method).toBe('notifications/progress');
        expect(first.params.progressToken).toBe('p1');
        notes.length = 0;
        await call({});
        expect(notes.length).toBe(0);
      });
    });
  });
};
