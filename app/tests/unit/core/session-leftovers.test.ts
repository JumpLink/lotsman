/** What the state directory keeps by a session's id goes with the session (ADR 0055). Synthetic only. */

import { describe, expect, it } from '@gjsify/unit';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InterruptedJournal, readInterruption } from '../../../src/core/interrupted.ts';
import { forgetSessions } from '../../../src/core/session-leftovers.ts';
import { SessionFolders } from '../../../src/core/session-tmp.ts';
import { UnsentDrafts } from '../../../src/core/unsent-store.ts';

const GONE = 'ses_fixture_gone';
const KEPT = 'ses_fixture_kept';

async function withState(run: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-leftovers-'));
  // Whoever starts the tests may have turned it off, and then nothing would be cleaned.
  const before = process.env['LOTSMAN_SESSION_TMP'];
  process.env['LOTSMAN_SESSION_TMP'] = join(dir, 'r');
  try {
    await run(dir);
  } finally {
    if (before === undefined) delete process.env['LOTSMAN_SESSION_TMP'];
    else process.env['LOTSMAN_SESSION_TMP'] = before;
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Every file under `dir`, as text. */
function textsOf(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? textsOf(join(dir, entry.name))
      : [`${entry.name}\n${readFileSync(join(dir, entry.name), 'utf8')}`],
  );
}

export default async () => {
  await describe('forgetSessions', async () => {
    await it('leaves no trace of the session in any file, and everything of the others', async () => {
      await withState((dir) => {
        const files: Record<string, unknown> = {
          'unsent.json': { [GONE]: 'half a thought', [KEPT]: 'another' },
          'hosted-turns.json': { [GONE]: { at: 1 }, [KEPT]: { at: 2 } },
          'interrupted.json': {
            version: 1,
            from: '1',
            at: Date.now(),
            ended: 'restart',
            open: GONE,
            sessions: [GONE, KEPT].map((id) => ({ id, at: Date.now(), work: ['turn'] })),
            lost: [{ id: GONE, asked: 'May I?', why: 'gone', at: 1 }],
            awaited: [GONE, KEPT],
            autoHolders: [GONE],
            notices: { [GONE]: ['done'], [KEPT]: ['done too'] },
          },
          'turn-running.json': { sessionId: GONE, at: 1 },
          'restart-resume.json': { sessionId: GONE, from: '1', at: 1, unsent: 'words' },
          'last-open.json': { sessionId: GONE },
          'main-session.json': { version: 1, sessions: { default: GONE, other: KEPT } },
          'questions.json': [
            { id: 'q1', sessionId: GONE, text: 'quotes it' },
            { id: 'q2', sessionId: KEPT, text: 'stays' },
          ],
          'runs.json': { task: { startedAt: '1', sessionId: GONE } },
          'memory-incidents.json': [{ at: '1', snapshot: { sessions: [{ session: GONE, bytes: 5 }] } }],
          'memory-searches.json': [{ at: '1', cause: { kind: 'session', session: GONE }, session: GONE }],
        };
        for (const [name, value] of Object.entries(files))
          writeFileSync(join(dir, name), JSON.stringify(value));
        const line = (run: string, conn: number, text: string): string =>
          `${JSON.stringify({ at: '1', dir: 'in', line: text, conn, run })}\n`;
        writeFileSync(
          join(dir, 'acp-trace.1.jsonl'),
          line('r', 1, '{"method":"initialize"}') + line('r', 2, `{"sessionId":"${KEPT}"}`),
        );
        writeFileSync(
          join(dir, 'acp-trace.jsonl'),
          line('r', 1, `{"sessionId":"${GONE}"}`) + line('r', 1, '{"text":"its words"}'),
        );
        const inbox = join(dir, 'devices', 'inbox', 'dev_1');
        mkdirSync(inbox, { recursive: true });
        for (const [id, more] of [
          ['pic', { prompt: GONE }],
          ['pic2', { prompt: KEPT }],
          ['file', {}],
        ] as const) {
          writeFileSync(join(inbox, id), 'bytes');
          writeFileSync(
            join(inbox, `${id}.json`),
            JSON.stringify({ ...more, name: 'n', from: 'f', size: 5, at: '2026-12-01T00:00:00Z' }),
          );
        }

        const folders = new SessionFolders({
          root: join(dir, 'r'),
          longest: 4096,
          stateDir: dir,
          log: () => undefined,
        });
        const tmp = folders.folderFor(null, null)!;
        tmp.keepFor(GONE);
        tmp.keepFor(KEPT);

        expect(forgetSessions(dir, [GONE])).toStrictEqual([]);
        expect(folders.note(tmp.path.split('/').at(-1)!)!.sessions).toStrictEqual([KEPT]);

        const texts = textsOf(dir);
        expect(texts.filter((text) => text.includes(GONE))).toStrictEqual([]);
        for (const words of ['half a thought', 'its words', 'initialize', 'quotes it'])
          expect(texts.some((text) => text.includes(words))).toBe(false);
        for (const name of ['turn-running.json', 'restart-resume.json', 'last-open.json'])
          expect(existsSync(join(dir, name))).toBe(false);
        expect(readdirSync(inbox).sort()).toStrictEqual(['file', 'file.json', 'pic2', 'pic2.json']);
        const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
        expect(read('unsent.json')).toStrictEqual({ [KEPT]: 'another' });
        expect(read('questions.json').length).toBe(1);
        expect(read('runs.json')).toStrictEqual({ task: { startedAt: '1', sessionId: null } });
        expect(read('main-session.json').sessions).toStrictEqual({ other: KEPT });
        const left = readInterruption(dir);
        expect(left.go.map(({ id }) => id)).toStrictEqual([KEPT]);
        expect(left.lost.length).toBe(0);
        expect(readFileSync(join(dir, 'acp-trace.1.jsonl'), 'utf8').includes(KEPT)).toBe(true);
      });
    });

    await it('names a file it cannot read, and still cleans the others', async () => {
      await withState((dir) => {
        writeFileSync(join(dir, 'runs.json'), `{"broken": "${GONE}"`);
        writeFileSync(join(dir, 'unsent.json'), JSON.stringify({ [GONE]: 'words' }));
        expect(forgetSessions(dir, [GONE])).toStrictEqual([join(dir, 'runs.json')]);
        expect(readFileSync(join(dir, 'unsent.json'), 'utf8').includes(GONE)).toBe(false);
      });
    });
  });

  await describe('what a window holds of a deleted session', async () => {
    await it('is not written back by its record of unfinished work, nor by its drafts', async () => {
      await withState((dir) => {
        const journal = new InterruptedJournal(dir, '1');
        const working = (id: string) => ({
          id,
          turn: true,
          tasks: false,
          messages: '',
          auto: false,
          gone: false,
        });
        journal.keepLost([{ id: GONE, asked: 'May I?', why: 'gone', at: 1 }]);
        journal.sync([working(GONE), working(KEPT)], { awaited: [GONE], notices: { [GONE]: ['n'] } }, GONE);
        journal.forget(new Set([GONE]));
        journal.resume();
        const drafts = new UnsentDrafts(dir);
        drafts.keep(GONE, 'words');
        drafts.keep(KEPT, 'others');
        drafts.save([]);
        drafts.forget(new Set([GONE]));
        drafts.save([]);
        const texts = textsOf(dir);
        expect(texts.some((text) => text.includes(GONE))).toBe(false);
        expect(texts.filter((text) => text.includes(KEPT)).length).toBe(2);
      });
    });
  });
};
