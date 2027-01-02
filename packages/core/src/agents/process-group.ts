/** What still runs in the process group of an agent that has ended. */

import { existsSync, readFileSync, readdirSync } from 'node:fs';

/** Whether process `pid` runs in `group`. One that has ended and waits to be collected does not. */
function runsIn(group: number, pid: string): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    // The name before it is in brackets and may hold brackets and spaces itself.
    const [state, , its] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return Number(its) === group && state !== 'Z' && state !== 'X';
  } catch {
    return false;
  }
}

/**
 * A look at the group, to be asked again and again. The system counts an ended program as part of its group until
 * somebody collects it, and the first process of a container may never do that. So `/proc` has the last word, and
 * is searched only when the ones found before have gone: a search takes up to 50 ms on a full desktop.
 */
export function groupWatch(group: number): () => boolean {
  let found: string[] = [];
  return () => {
    found = found.filter((pid) => runsIn(group, pid));
    if (found.length > 0) return true;
    try {
      process.kill(-group, 0);
    } catch {
      return false;
    }
    if (!existsSync('/proc/self/stat')) return true;
    found = readdirSync('/proc').filter((name) => /^\d+$/.test(name) && runsIn(group, name));
    return found.length > 0;
  };
}
