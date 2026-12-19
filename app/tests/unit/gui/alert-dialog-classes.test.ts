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

/** Every `new Adw.AlertDialog({ … })` constructor block under `dir`. */
function alertDialogConstructors(dir: string): { file: string; block: string }[] {
  return sources(dir).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/new Adw\.AlertDialog\(\{[\s\S]*?\}\)/g)].map((m) => ({
      file,
      block: m[0],
    })),
  );
}

export default async () => {
  await describe('Adw.AlertDialog construction', async () => {
    // `cssClasses` in the constructor replaces the class list, and libadwaita's own `alert` class goes
    // with it: the failure and sign-in dialogs lost all padding and button spacing that way. Measured
    // in `app/tests/probes/alert-dialog-style.ts`; a marker class goes through `add_css_class`.
    await it('never passes cssClasses, which would drop the `alert` class', async () => {
      const root = repoRoot();
      const blocks = [join(root, 'app', 'src'), join(root, 'packages', 'widget', 'src')].flatMap(
        alertDialogConstructors,
      );
      expect(blocks.length > 0).toBe(true);
      const offenders = blocks.filter((b) => /\bcss[_C]lasses\s*:/.test(b.block)).map((b) => b.file);
      expect(offenders).toStrictEqual([]);
    });
  });
};
