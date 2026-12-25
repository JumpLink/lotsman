/**
 * "Send now" into a running command of the real `claude-agent-acp` (ADR 0037, point 9): a message right
 * after the command's input must not drop it, a message once it runs must send it to the background.
 * Costs four short turns on the cheapest model of the person's own login; deletes its sessions at the end.
 *
 *   gjsify build tests/probes/steer-background-real-agent.ts --app gjs --outfile dist/steer-background-real.gjs.mjs
 *   gjsify run dist/steer-background-real.gjs.mjs
 */

import '../support/run-folder.ts';

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AcpClient } from '@lotsman/acp';
import { AgentSession, openAgent, projectConfigOptions } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
let failed = false;

async function round(afterMs: number, shouldMove: boolean): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-steer-real-'));
  const entries: TranscriptEntry[] = [];
  let client: AcpClient | null = null;
  let id = '';
  let complete: () => void = () => {};
  const input = new Promise<void>((resolve) => (complete = resolve));
  const session = new AgentSession({
    command: { id: 'claude', title: 'Claude', program: 'claude-agent-acp', args: [] },
    events: {
      onSnapshot: () => {},
      onEntries: () => {},
      onPermission: (question) =>
        Promise.resolve(question.view.options.find((o) => o.kind === 'allow_once')?.optionId ?? null),
      onConversation: (record) => (id = record.id),
    },
    append: (_id, added) => void entries.push(...added),
    create: () => {},
    open: async (options) => {
      const handle = await openAgent(options);
      client = handle.client;
      handle.client.onSessionUpdate((note) => {
        if (JSON.stringify(note).includes('sleep 12 && touch synthetic-done')) complete();
      });
      return handle;
    },
  });
  try {
    session.startConversation(dir);
    await session.prompt('Reply only: ok');
    const model = projectConfigOptions(session.configOptions).find((o) => o.category === 'model');
    const cheap =
      model?.kind === 'select' ? model.values.find((o) => /haiku/i.test(o.value))?.value : undefined;
    if (cheap) await session.setConfigOption('model', cheap);
    const turn = session.prompt(
      'Run exactly this one bash command in the foreground, nothing else: `sleep 12 && touch synthetic-done`. Then reply: done',
    );
    await Promise.race([input, pause(30_000)]);
    await pause(afterMs);
    const start = Date.now();
    const outcome = await session.steer('Also say the word BLUE.', [], null, 'synthetic');
    const wait = session.snapshot.steerWait?.for ?? null;
    await turn;
    const seconds = Math.round((Date.now() - start) / 100) / 10;
    await pause(Math.max(0, 16_000 - (Date.now() - start)));
    const ran = existsSync(join(dir, 'synthetic-done'));
    const said = JSON.stringify(entries);
    const moved = said.includes('goes on in the background');
    const ok = outcome === 'injected' && ran && moved === shouldMove;
    if (!ok) failed = true;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${afterMs} ms:`, {
      outcome,
      wait,
      ran,
      moved,
      turnEndedAfter: seconds,
    });
  } finally {
    if (client !== null && id !== '')
      await (client as AcpClient).deleteSession({ sessionId: id }).catch(() => {});
    await session.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
}

// At once: the machine waits either way, and the two share nothing.
await Promise.all([round(300, false), round(5000, true)]);
console.log(failed ? 'FAILED' : 'all good');
process.exit(failed ? 1 : 0);
