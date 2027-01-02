/**
 * Closing an agent waits for what it started too: Claude Code is a child of its adapter and writes to the
 * session's file after the adapter has ended (ADR 0056 point 11). Real processes, synthetic ones.
 */
import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openAgent } from '@lotsman/core';

/** Closes an agent that ends at once and leaves a program behind for `seconds`; says how that went. */
async function closeWith(seconds: number): Promise<{ readonly written: boolean; readonly ms: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-close-'));
  const [script, up, late] = ['agent.sh', 'up', 'late'].map((name) => join(dir, name)) as [
    string,
    string,
    string,
  ];
  writeFileSync(
    script,
    `(trap '' TERM; : > "$1"; sleep ${seconds}; [ -d "$3" ] && : > "$2") </dev/null >/dev/null 2>&1 &\nexec sleep 30\n`,
  );
  try {
    let close: (() => void | Promise<void>) | null = null;
    const opening = openAgent({
      command: { id: 'synthetic', title: 'synthetic', program: 'sh', args: [script, up, late, dir] },
      gate: { requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) } as never,
      onSpawn: (closer) => (close = closer),
    }).catch(() => null);
    while (!existsSync(up)) await new Promise((resolve) => setTimeout(resolve, 20));
    const begun = Date.now();
    await close!();
    const ms = Date.now() - begun;
    const written = existsSync(late);
    await opening;
    return { written, ms };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default async () => {
  if (process.platform !== 'linux') return;
  await describe('closing an agent', async () => {
    await it(
      'waits for a program it leaves behind, and not for ever',
      async () => {
        const [short, long] = await Promise.all([closeWith(1), closeWith(12)]);
        expect(short.written).toBe(true);
        expect(short.ms < 5_000).toBe(true);
        expect(long.written).toBe(false);
        expect(long.ms < 10_000).toBe(true);
      },
      { timeout: 20_000 },
    );
  });
};
