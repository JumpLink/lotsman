/**
 * `frontends/gui/priel-prefix.ts` — makes a user-prefix install of Priel findable, as an import side effect.
 *
 * A user-prefix install (`meson setup --prefix=$HOME/.local`) puts the library and the typelib under the
 * libdir: `~/.local/lib/<multiarch>` on Debian-like systems, `~/.local/lib` with `--libdir=lib`. GJS and
 * the dynamic loader search neither. This module prepends the typelib directory and the library
 * directory to GIRepository's search paths, so the typelib's `dlopen("libpriel-0.so.0")` finds it.
 *
 * **It must be evaluated before `gi://Priel?version=0&optional`**, whose shim loads with the module
 * graph: `main.ts` imports it first. It is synchronous and reaches GIRepository through the legacy
 * `imports.gi`, the way the optional shim itself does, so no `gi://GIRepository` specifier exists for
 * the node build to refuse. On the node target there is no `imports`; node-gi reads `GI_TYPELIB_PATH`.
 * A failure is kept in `prefixAttempt` for `loadPriel` to report; it never throws out of the import.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const TYPELIB = 'Priel-0.typelib';
const LIBRARY = 'libpriel-0.so.0';
/** Multiarch directories a Debian-style prefix install may use, in the order they are tried. */
const MULTIARCH = ['', 'aarch64-linux-gnu', 'x86_64-linux-gnu', 'arm-linux-gnueabihf'];

type Env = Readonly<Record<string, string | undefined>>;

export interface PrielLocation {
  /** The directory holding `Priel-0.typelib`. */
  readonly typelibDir: string;
  /** The full path of the shared library. */
  readonly library: string;
}

/** `LOTSMAN_PRIEL=0` (or `false`): Priel is off. */
export function prielIsOff(env: Env): boolean {
  const value = env.LOTSMAN_PRIEL?.trim().toLowerCase();
  return value === '0' || value === 'false';
}

/**
 * Where a user-prefix install of Priel is, or `null`. Pure apart from the `exists` probe it is given.
 * `LOTSMAN_PRIEL_PREFIX` overrides `$HOME/.local` for a prefix somewhere else.
 */
export function locatePriel(env: Env, exists: (path: string) => boolean = existsSync): PrielLocation | null {
  const prefix = env.LOTSMAN_PRIEL_PREFIX || (env.HOME ? join(env.HOME, '.local') : '');
  if (prefix === '') return null;
  // The typelib next to its own library comes first, so a stale copy elsewhere never pairs with a
  // newer library; `lib/girepository-1.0` stays the fallback for a library in a multiarch libdir.
  const shared = join(prefix, 'lib', 'girepository-1.0');
  for (const arch of MULTIARCH) {
    const libdir = join(prefix, 'lib', arch);
    const library = join(libdir, LIBRARY);
    if (!exists(library)) continue;
    for (const typelibDir of [join(libdir, 'girepository-1.0'), shared]) {
      if (exists(join(typelibDir, TYPELIB))) return { typelibDir, library };
    }
  }
  return null;
}

// GJS 1.90 loads GIRepository 3.0, where the paths are set on the default repository; 2.0 has statics.
// Both are handled and the version is never pinned here.
type Paths = { prepend_search_path(d: string): void; prepend_library_path(d: string): void };
type Legacy = { gi?: { GIRepository?: { Repository: Paths & { dup_default?: () => Paths } } } };

/** Prepend the prefix to the typelib and library search paths. A no-op where there is no `imports`. */
export function prependPrefix(location: PrielLocation): void {
  const legacy = (globalThis as { imports?: Legacy }).imports;
  if (!legacy?.gi) return;
  const repository = legacy.gi.GIRepository!.Repository;
  const target =
    typeof repository.prepend_search_path === 'function' ? repository : repository.dup_default!();
  target.prepend_search_path(location.typelibDir);
  target.prepend_library_path(dirname(location.library));
}

/** What happened at load: where Priel was found, and the error if making it findable failed. */
export const prefixAttempt: { location: PrielLocation | null; error: Error | null } = {
  location: null,
  error: null,
};

if (!prielIsOff(process.env)) {
  try {
    prefixAttempt.location = locatePriel(process.env);
    if (prefixAttempt.location) prependPrefix(prefixAttempt.location);
  } catch (error) {
    prefixAttempt.error = error instanceof Error ? error : new Error(String(error));
  }
}
