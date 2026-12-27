/**
 * `core/agent-state-files.ts` (ADR 0040): finding an agent's session file on this device and filing one
 * that arrived. Temp folders and synthetic lines only.
 */
import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fileAgentState, readAgentState, unfileAgentState } from '../../../src/core/agent-state-files.ts';

const PI = `${JSON.stringify({ type: 'session', version: 3, id: 'syn-1', timestamp: '2026-01-01T10:00:00.000Z', cwd: '/syn/pc' })}\n${JSON.stringify({ type: 'message', id: 'a', parentId: null })}\n`;
const CLAUDE = `${JSON.stringify({ type: 'user', uuid: 'u', sessionId: 'syn-1', cwd: '/syn/pc', message: {} })}\n${JSON.stringify({ type: 'session-owner', accountUuid: 'acct-syn' })}\n`;

async function inTemp(run: (roots: { pi: string; claude: string }) => void | Promise<void>): Promise<void> {
  const base = mkdtempSync(join(tmpdir(), 'lotsman-state-'));
  try {
    await run({ pi: join(base, 'pi'), claude: join(base, 'claude') });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export default async () => {
  await describe('the agent state on disk (ADR 0040)', async () => {
    await it('finds a Pi file by its id under the folder of its working directory', async () => {
      await inTemp(async (roots) => {
        const dir = join(roots.pi, '--syn-pc--');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, '2026-01-01T10-00-00-000Z_syn-1.jsonl'), PI);
        writeFileSync(join(dir, '2026-01-01T09-00-00-000Z_other.jsonl'), 'x');
        const read = await readAgentState('pi', '/syn/pc', 'syn-1', roots);
        expect(read.ok && read.text).toBe(PI);
        expect((await readAgentState('pi', '/syn/pc', 'missing', roots)).ok).toBe(false);
        expect((await readAgentState('pi', '/syn/elsewhere', 'syn-1', roots)).ok).toBe(false);
      });
    });

    await it('reads a Claude Code file and hands it out filtered', async () => {
      await inTemp(async (roots) => {
        const dir = join(roots.claude, '-syn-pc');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'syn-1.jsonl'), CLAUDE);
        const read = await readAgentState('claude', '/syn/pc', 'syn-1', roots);
        expect(read.ok && read.text.includes('acct-syn')).toBe(false);
        expect(read.ok && read.text.includes('"user"')).toBe(true);
      });
    });

    await it('honours the adapter’s rewind mark, and refuses one it cannot read', async () => {
      await inTemp(async (roots) => {
        const dir = join(roots.claude, '-syn-pc');
        mkdirSync(join(dir, 'syn-1'), { recursive: true });
        const dropped = {
          type: 'user',
          uuid: 'v',
          parentUuid: 'u',
          sessionId: 'syn-1',
          message: 'taken back',
        };
        writeFileSync(join(dir, 'syn-1.jsonl'), `${CLAUDE}${JSON.stringify(dropped)}\n`);
        const text = async () => {
          const read = await readAgentState('claude', '/syn/pc', 'syn-1', roots);
          return read.ok ? read.text : null;
        };
        expect((await text())?.includes('taken back')).toBe(true);
        const mark = join(dir, 'syn-1', 'rewind.json');
        writeFileSync(mark, JSON.stringify({ resumeSessionAt: 'u', droppedPromptUuid: 'v' }));
        expect((await text())?.includes('taken back')).toBe(false);
        expect((await text())?.includes('"leafUuid":"u"')).toBe(true);
        writeFileSync(mark, '{}');
        expect(await text()).toBe(null);
      });
    });

    await it('finds a Pi file only by its whole id, not by the end of another id', async () => {
      await inTemp(async (roots) => {
        const dir = join(roots.pi, '--syn-pc--');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, '2026-01-01T10-00-00-000Z_a_b_c.jsonl'), PI);
        expect((await readAgentState('pi', '/syn/pc', 'b_c', roots)).ok).toBe(false);
        expect((await readAgentState('pi', '/syn/pc', 'a_b_c', roots)).ok).toBe(true);
      });
    });

    await it('refuses what is over the cap once it is filtered, not a large file', async () => {
      await inTemp(async (roots) => {
        const dir = join(roots.claude, '-syn-pc');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'syn-1.jsonl'), CLAUDE);
        expect((await readAgentState('claude', '/syn/pc', 'syn-1', roots, 10)).ok).toBe(false);
        const noise = JSON.stringify({ type: 'api-request-blob', text: 'x'.repeat(5000) });
        writeFileSync(join(dir, 'syn-1.jsonl'), `${CLAUDE}${noise}\n`);
        expect((await readAgentState('claude', '/syn/pc', 'syn-1', roots, 1000)).ok).toBe(true);
      });
    });

    await it('refuses an id that could climb out of the folder', async () => {
      await inTemp(async (roots) => {
        expect((await readAgentState('claude', '/syn/pc', '../../x', roots)).ok).toBe(false);
        expect((await readAgentState('pi', '/syn/pc', '../x', roots)).ok).toBe(false);
      });
    });

    await it('files an arrived Pi file privately under the target folder, and never over an existing one', async () => {
      await inTemp(async (roots) => {
        const filed = fileAgentState('pi', PI, '/syn/phone', undefined, roots);
        if (!filed.ok) throw new Error(filed.reason);
        const path = join(roots.pi, '--syn-phone--', '2026-01-01T10-00-00-000Z_syn-1.jsonl');
        expect(filed.path).toBe(path);
        expect(JSON.parse(readFileSync(path, 'utf8').split('\n')[0]!).cwd).toBe('/syn/phone');
        expect(statSync(path).mode & 0o777).toBe(0o600);
        expect(statSync(join(roots.pi, '--syn-phone--')).mode & 0o777).toBe(0o700);
        const again = fileAgentState('pi', PI, '/syn/phone', undefined, roots);
        expect(again.ok).toBe(false);
        expect(readFileSync(path, 'utf8').includes('/syn/phone')).toBe(true);
      });
    });

    await it('files a Claude Code file, and leaves nothing when the file is refused', async () => {
      await inTemp(async (roots) => {
        const filed = fileAgentState('claude', CLAUDE, '/syn/phone', 'syn-1', roots);
        expect(filed.ok && existsSync(join(roots.claude, '-syn-phone', 'syn-1.jsonl'))).toBe(true);
        const bad = fileAgentState('claude', 'not json\n', '/syn/tablet', 'syn-1', roots);
        expect(bad.ok).toBe(false);
        expect(existsSync(join(roots.claude, '-syn-tablet'))).toBe(false);
      });
    });

    await it('replaces a file of the same session only when asked, keeps the old one, and can take it all back', async () => {
      await inTemp(async (roots) => {
        const first = fileAgentState('claude', CLAUDE, '/syn/pc', 'syn-1', roots);
        expect(first.ok).toBe(true);
        const refused = fileAgentState('claude', CLAUDE, '/syn/pc', 'syn-1', roots);
        expect(refused.ok).toBe(false);
        const again = fileAgentState('claude', CLAUDE.replace('"u"', '"v"'), '/syn/pc', 'syn-1', roots, {
          replace: true,
        });
        expect(again.ok && again.backup !== undefined && existsSync(again.backup)).toBe(true);
        if (!again.ok || again.backup === undefined) return;
        expect(readFileSync(again.path, 'utf8').includes('"v"')).toBe(true);
        unfileAgentState(again.path, again.backup);
        expect(readFileSync(again.path, 'utf8').includes('"u"')).toBe(true);
        expect(existsSync(again.backup)).toBe(false);
      });
    });

    await it('files a Pi file only for the session it was asked for', async () => {
      await inTemp(async (roots) => {
        expect(fileAgentState('pi', PI, '/syn/phone', 'someone-else', roots).ok).toBe(false);
        expect(fileAgentState('pi', PI, '/syn/phone', 'syn-1', roots).ok).toBe(true);
      });
    });
  });
};
