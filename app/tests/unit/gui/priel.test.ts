/**
 * `frontends/gui/priel.ts` — the optional seam to Priel.
 *
 * Both runtimes, no display: every dependency of the seam is injected, so no `gi://Priel` is touched.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  loadPriel,
  locatePriel,
  type PrielDeps,
  type PrielNamespace,
} from '../../../src/frontends/gui/priel.ts';

const namespace = {
  ScrollView: class {
    constructor(public props: Record<string, unknown> = {}) {}
  },
  RefreshView: class {
    constructor(public props: Record<string, unknown> = {}) {}
  },
} as unknown as PrielNamespace;

function deps(overrides: Partial<PrielDeps> = {}): PrielDeps {
  return {
    env: { HOME: '/home/x' },
    locate: () => ({ typelibDir: '/home/x/.local/lib/girepository-1.0', library: '/lib/libpriel-0.so.0' }),
    prepare: async () => {},
    importNamespace: async () => namespace,
    ...overrides,
  };
}

export default async function run(): Promise<void> {
  await describe('locating Priel in a user prefix', async () => {
    await it('finds the typelib and a multiarch library', async () => {
      const present = new Set([
        '/home/x/.local/lib/girepository-1.0/Priel-0.typelib',
        '/home/x/.local/lib/aarch64-linux-gnu/libpriel-0.so.0',
      ]);
      const found = locatePriel({ HOME: '/home/x' }, (path) => present.has(path));
      expect(found?.library).toBe('/home/x/.local/lib/aarch64-linux-gnu/libpriel-0.so.0');
    });

    await it('finds the typelib in the multiarch libdir, as Meson installs it on Debian', async () => {
      const present = new Set([
        '/home/x/.local/lib/aarch64-linux-gnu/girepository-1.0/Priel-0.typelib',
        '/home/x/.local/lib/aarch64-linux-gnu/libpriel-0.so.0',
      ]);
      const found = locatePriel({ HOME: '/home/x' }, (path) => present.has(path));
      expect(found?.typelibDir).toBe('/home/x/.local/lib/aarch64-linux-gnu/girepository-1.0');
      expect(found?.library).toBe('/home/x/.local/lib/aarch64-linux-gnu/libpriel-0.so.0');
    });

    await it('prefers the typelib beside its library over a stale shared copy', async () => {
      const present = new Set([
        '/home/x/.local/lib/girepository-1.0/Priel-0.typelib',
        '/home/x/.local/lib/aarch64-linux-gnu/girepository-1.0/Priel-0.typelib',
        '/home/x/.local/lib/aarch64-linux-gnu/libpriel-0.so.0',
      ]);
      const found = locatePriel({ HOME: '/home/x' }, (path) => present.has(path));
      expect(found?.typelibDir).toBe('/home/x/.local/lib/aarch64-linux-gnu/girepository-1.0');
    });

    await it('finds a --libdir=lib install', async () => {
      const present = new Set([
        '/home/x/.local/lib/girepository-1.0/Priel-0.typelib',
        '/home/x/.local/lib/libpriel-0.so.0',
      ]);
      const found = locatePriel({ HOME: '/home/x' }, (path) => present.has(path));
      expect(found?.library).toBe('/home/x/.local/lib/libpriel-0.so.0');
    });

    await it('is nothing without the typelib, the library or a home', async () => {
      expect(locatePriel({ HOME: '/home/x' }, () => false)).toBe(null);
      expect(locatePriel({}, () => true)).toBe(null);
    });

    await it('honours LOTSMAN_PRIEL_PREFIX', async () => {
      const found = locatePriel({ HOME: '/home/x', LOTSMAN_PRIEL_PREFIX: '/opt/p' }, () => true);
      expect(found?.typelibDir).toBe('/opt/p/lib/girepository-1.0');
    });
  });

  await describe('loading Priel', async () => {
    await it('reports present and hands out a kit', async () => {
      const result = await loadPriel(deps());
      expect(result.kit).not.toBe(null);
      expect(result.note.startsWith('priel: present')).toBe(true);
      expect(result.kit?.newScrollView({} as never) !== undefined).toBe(true);
    });

    await it('is absent, without throwing, when the import fails', async () => {
      const result = await loadPriel(
        deps({
          importNamespace: async () => {
            throw new Error('Typelib file for namespace Priel not found');
          },
        }),
      );
      expect(result.kit).toBe(null);
      expect(result.note).toBe('priel: absent (Typelib file for namespace Priel not found)');
    });

    await it('is absent when preparing the search path fails', async () => {
      const result = await loadPriel(
        deps({
          prepare: async () => {
            throw new Error('wrong ELF class');
          },
        }),
      );
      expect(result.kit).toBe(null);
    });

    await it('is off for LOTSMAN_PRIEL=0 and never imports', async () => {
      let imported = false;
      const result = await loadPriel(
        deps({
          env: { LOTSMAN_PRIEL: '0' },
          importNamespace: async () => {
            imported = true;
            return namespace;
          },
        }),
      );
      expect(result.kit).toBe(null);
      expect(imported).toBe(false);
    });
  });
}
