import { describe, expect, it } from '@gjsify/unit';

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The repository root, found up from the working directory. Not from `import.meta.url`: that is the
 * bundle in `app/dist`, not this file, so a path relative to it points outside the repository.
 */
function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(dir, 'packages', 'widget', 'src', 'index.ts'))) return dir;
    dir = dirname(dir);
  }
  throw new Error(`no lotsman checkout above ${process.cwd()}`);
}

/** Every `.ts` file under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

/**
 * Every `new Adw.AlertDialog(…)` argument list under `dir`, up to its balanced closing parenthesis. A
 * lazy regex to the first `})` stopped inside a nested `fmt(…, { … })` and missed what came after it.
 */
function alertDialogConstructors(dir: string): { file: string; block: string }[] {
  const found: { file: string; block: string }[] = [];
  for (const file of sources(dir)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/new Adw\.AlertDialog\(/g)) {
      const start = (m.index ?? 0) + m[0].length;
      let depth = 1;
      let end = start;
      while (end < src.length && depth > 0) {
        if (src[end] === '(') depth++;
        else if (src[end] === ')') depth--;
        end++;
      }
      found.push({ file, block: src.slice(start, end) });
    }
  }
  return found;
}

export default async () => {
  await describe('Adw.AlertDialog construction', async () => {
    // `cssClasses` in the constructor replaces the class list, and libadwaita's own `alert` class goes
    // with it: the failure and sign-in dialogs lost all padding and button spacing that way. Measured
    // in `app/tests/probes/alert-dialog-style.ts`; a marker class goes through `add_css_class`.
    await it('never passes cssClasses, which would drop the `alert` class', async () => {
      const root = repoRoot();
      const packages = readdirSync(join(root, 'packages')).map((name) => join(root, 'packages', name, 'src'));
      const blocks = [join(root, 'app', 'src'), ...packages.filter((dir) => existsSync(dir))].flatMap(
        alertDialogConstructors,
      );
      expect(blocks.length > 0).toBe(true);
      const offenders = blocks
        .filter((b) => /\bcss(?:[_C]|['"]?-c)lasses['"]?\s*:/.test(b.block))
        .map((b) => b.file);
      expect(offenders).toStrictEqual([]);
    });
  });
};
