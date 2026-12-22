#!/usr/bin/env node
// Every `template $Name` in a `.blp` compiles to a GtkBuilder XML that GJS binds to a GObject class
// by its `InternalChildren` list. That list is hand-written in the consumer `.ts` (ADR 0088: no named
// imports from a `.blp`, and the generated `.d.blp.ts` sidecar is types only — `declare const`, no
// runtime value — so the array cannot be imported). A hand-written copy drifts: #438 added four
// `adapter*` ids to `chat.blp` and its sidecar but not to `chat.ts`, and every chat then threw on
// construction (`this._adapterNotice` was undefined). The unit suite missed it — it never instantiates
// the real template — so the app died on the first chat while CI stayed green.
//
// This check is the net. For each generated sidecar it reads the `InternalChildren` the emitter derived
// from the template and asserts every one of them is in the consumer's hand-written array — a subset, not
// an exact match. A consumer may list MORE: `window.blp` declares `closedPage` and `noAgentPage` outside
// the `template` block (chat.blp parents them), and the emitter walks `template.children` only, so those
// real, correctly-bound ids never reach the sidecar (see window.ts). An id the sidecar DOES carry and the
// consumer drops is the #438 class, and that is what fails here, naming the ids to add. Compared as sets:
// the binding is by id, so order does not matter, and the two files order them differently on purpose.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots = ['packages', 'app/src'];

/** Every `*.d.blp.ts` under the source roots, as absolute paths. */
function sidecars() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'dist') walk(path);
      } else if (entry.name.endsWith('.d.blp.ts')) {
        found.push(path);
      }
    }
  };
  for (const r of roots) walk(join(root, r));
  return found;
}

/** The string-literal ids of the first `InternalChildren: [ … ]` or `InternalChildren = [ … ]` in `text`. */
function internalChildren(text) {
  const match = /InternalChildren\s*[:=]\s*\[([\s\S]*?)\]/.exec(text);
  if (!match) return null;
  return [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

/** The consumer `.ts` that renders a template: the file importing `./<base>.blp` as a default. */
function consumerOf(baseDir, base) {
  const re = new RegExp(`import\\s+\\w+\\s+from\\s+['"]\\./${base}\\.blp['"]`);
  for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.d.blp.ts')) continue;
    const path = join(baseDir, entry.name);
    if (re.test(readFileSync(path, 'utf8'))) return path;
  }
  return null;
}

const problems = [];
for (const sidecar of sidecars()) {
  const rel = relative(root, sidecar);
  const base = sidecar.slice(0, -'.d.blp.ts'.length).split('/').at(-1);
  const expected = internalChildren(readFileSync(sidecar, 'utf8'));
  if (expected === null) {
    problems.push(`${rel}: no InternalChildren tuple found (regenerate with \`gjsify blueprint types\`).`);
    continue;
  }
  const consumer = consumerOf(dirname(sidecar), base);
  if (consumer === null) {
    problems.push(`${rel}: no .ts imports './${base}.blp' — the template has no consumer to check.`);
    continue;
  }
  const actual = internalChildren(readFileSync(consumer, 'utf8'));
  const consumerRel = relative(root, consumer);
  if (actual === null) {
    problems.push(`${consumerRel}: imports './${base}.blp' but has no InternalChildren array.`);
    continue;
  }
  const have = new Set(actual);
  const missing = expected.filter((id) => !have.has(id));
  if (missing.length > 0) {
    problems.push(
      `${consumerRel}: InternalChildren is missing template children declared in ${base}.blp ` +
        `(from ${rel}): ${missing.join(', ')}`,
    );
  }
}

if (problems.length > 0) {
  console.error('Blueprint template children are out of sync:\n');
  console.error(problems.join('\n\n'));
  console.error('\nThe sidecar is generated from the .blp; fix the consumer .ts to match it.');
  process.exit(1);
}

console.log(`Blueprint sidecars: every template's InternalChildren matches its consumer.`);
