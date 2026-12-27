/**
 * What moving a very large Claude Code chat to another account costs (ADR 0056 points 23 to 26): the time, the longest
 * the main loop waits, and the memory. Over a synthetic file with the mix of lines of a real one: 95,000 lines in
 * 800 MB, 75 compactions, half of it tool results that are not copied, the longest line 3.7 MB. No agent runs.
 *
 * Two runs, so that writing the file does not count as memory of the move. The folder needs 1 GB and is the
 * caller's to delete; `PROBE_BACK=1` moves it back too, over the whole file that is still there.
 *
 *   cd app && ../node_modules/.bin/gjsify build tests/probes/move-large-chat.ts --app gjs --outfile dist/move-large-chat.gjs.mjs
 *   export PROBE_DIR=<an empty folder on a real disk>
 *   PROBE_MAKE=800 ../node_modules/.bin/gjsify run dist/move-large-chat.gjs.mjs
 *   ../node_modules/.bin/gjsify run dist/move-large-chat.gjs.mjs
 *
 * Exits 1 when the main loop waited longer than `PROBE_MOST_MS` (default 250) or the copy is not whole.
 */
import GLib from '@girs/glib-2.0';

import { closeSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import { placeOnAccount } from '../../src/core/account-state.ts';

const ID = 'synthetic-large';
const CWD = '/syn/pc';
const MB = 1000 ** 2;
const base = process.env['PROBE_DIR'];
if (!base) throw new Error('PROBE_DIR is not set');
const rootsOf = (name: string) => ({ pi: join(base, 'pi'), claude: join(base, name, 'projects') });
const fileOf = (name: string) => join(rootsOf(name).claude, '-syn-pc', `${ID}.jsonl`);

const LINES = 95_000;
const COMPACTIONS = 75;

function make(megabytes: number): void {
  const words =
    'the quick synthetic fox jumps over \\ "quoted" lines\n\tand für ähnliche Wörter {"a":[1,2,3]} ';
  const pool = Array.from({ length: 64 }, (_none, index) => `${index} ${words}`)
    .join('')
    .repeat(700);
  let seed = 7;
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const text = (bytes: number): string => {
    const size = Math.max(8, Math.min(pool.length, Math.round(bytes)));
    const from = Math.floor(random() * (pool.length - size));
    return pool.slice(from, from + size);
  };
  // The means of a real file, for the size that is asked for.
  const scale = megabytes / 800;
  mkdirSync(join(rootsOf('first').claude, '-syn-pc'), { recursive: true });
  const file = openSync(fileOf('first'), 'w');
  let parent: string | null = null;
  let batch: string[] = [];
  let count = 0;
  const id = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  const put = (row: object): void => {
    batch.push(`${JSON.stringify(row)}\n`);
    count += 1;
    if (batch.length === 200) writeSync(file, batch.splice(0).join(''));
  };
  const row = (type: string, more: object): object => {
    const uuid = id(count);
    const made = { parentUuid: parent, isSidechain: false, type, uuid, sessionId: ID, cwd: CWD, ...more };
    parent = uuid;
    return made;
  };
  const kept: string[] = [];
  while (count < LINES) {
    if (count > 0 && count % Math.floor(LINES / COMPACTIONS) < 5) {
      const uuids = kept.slice(-20);
      const [boundary, summary] = [id(count), id(count + 1)];
      put({
        parentUuid: null,
        logicalParentUuid: parent,
        type: 'system',
        subtype: 'compact_boundary',
        uuid: boundary,
        sessionId: ID,
        content: 'Conversation compacted',
        compactMetadata: {
          trigger: 'auto',
          preservedSegment: { headUuid: uuids[0], anchorUuid: summary, tailUuid: uuids.at(-1) },
          preservedMessages: { anchorUuid: summary, uuids },
        },
      });
      parent = boundary;
      put(row('user', { isCompactSummary: true, message: { role: 'user', content: text(20_000) } }));
      for (let skip = 0; skip < 5; skip += 1) put({ type: 'mode', sessionId: ID });
    }
    const long = count % 4001 < 5;
    kept.push(id(count));
    put(
      row('assistant', {
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: `t${count}`, name: 'Bash', input: { command: text(700 * scale) } },
          ],
        },
      }),
    );
    const output = text(long ? 1_800_000 : 4500 * scale);
    kept.push(id(count));
    put(
      row('user', {
        toolUseResult: { stdout: output },
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: `t${count - 1}`, content: output }],
        },
      }),
    );
    if (count % 5 === 0) put(row('attachment', { attachment: { type: 'x', text: text(4300 * scale) } }));
    if (count % 7 === 0) put({ type: 'api-request-blob', sessionId: ID, text: text(11_000 * scale) });
  }
  writeSync(file, batch.join(''));
  closeSync(file);
  console.log(`made ${count} lines, ${Math.round(statSync(fileOf('first')).size / MB)} MB`);
}

const memory = (key: 'VmHWM' | 'VmRSS'): number => {
  const match = new RegExp(`${key}:\\s+(\\d+) kB`).exec(readFileSync('/proc/self/status', 'utf8'));
  return Math.round(Number(match?.[1] ?? 0) / 1000);
};

/** The longest time between two turns of a source of `priority`. */
function gapsOf(priority: number): { end(): number } {
  let [last, longest] = [GLib.get_monotonic_time(), 0];
  const look = (): void => {
    const now = GLib.get_monotonic_time();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const source = GLib.timeout_add(priority, 2, () => (look(), GLib.SOURCE_CONTINUE));
  return { end: () => (look(), GLib.source_remove(source), longest / 1000) };
}

async function move(from: string, to: string): Promise<boolean> {
  const before = memory('VmRSS');
  // A click is a source of the default priority; a frame is drawn at GDK's 120, after all of those.
  const [clicks, frames] = [gapsOf(GLib.PRIORITY_DEFAULT), gapsOf(120)];
  const started = performance.now();
  const placed = await placeOnAccount(ID, CWD, rootsOf(from), rootsOf(to));
  const took = Math.round(performance.now() - started);
  const waits = [clicks.end(), frames.end()].map(Math.round);
  placed.settle();
  const size = statSync(fileOf(to)).size;
  console.log(
    `${from} → ${to}: ${Math.round(statSync(fileOf(from)).size / MB)} MB, copied ${Math.round(size / MB)} MB, ` +
      `cut ${placed.cut}, kept ${placed.older !== null}; ${took} ms, longest wait ${waits[0]} ms for a click and ` +
      `${waits[1]} ms for a frame; memory ${before} → at most ${memory('VmHWM')} MB`,
  );
  const lines = readFileSync(fileOf(to), 'utf8').trim().split('\n');
  const whole = lines.every((line) => typeof JSON.parse(line) === 'object') && size > 0;
  return whole && Math.max(...waits) <= Number(process.env['PROBE_MOST_MS'] ?? 250);
}

let ok = true;
if (process.env['PROBE_MAKE']) make(Number(process.env['PROBE_MAKE']));
else {
  ok = await move('first', 'second');
  if (process.env['PROBE_BACK']) ok = (await move('second', 'first')) && ok;
}
process.exit(ok ? 0 : 1);
