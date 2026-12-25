/**
 * `frontends/gui/priel.ts` — the optional seam to Priel.
 *
 * Both runtimes, no display: every dependency of the seam is injected, so no `gi://Priel` is touched.
 */
import { describe, expect, it } from '@gjsify/unit';

import { prielIsOff } from '../../../src/frontends/gui/priel-prefix.ts';
import {
  kitOf,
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

    await it('is absent when the optional import yields nothing, as where libpriel is not installed', async () => {
      const result = await loadPriel(
        deps({
          importNamespace: async () => {
            throw new Error('Priel 0 is not available');
          },
        }),
      );
      expect(result.note).toBe('priel: absent (Priel 0 is not available)');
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

  await describe('the off switch', async () => {
    await it('is 0 or false in any case, and nothing else', async () => {
      expect(prielIsOff({ LOTSMAN_PRIEL: '0' })).toBe(true);
      expect(prielIsOff({ LOTSMAN_PRIEL: ' False ' })).toBe(true);
      expect(prielIsOff({ LOTSMAN_PRIEL: '1' })).toBe(false);
      expect(prielIsOff({})).toBe(false);
    });
  });

  await describe('the kit', async () => {
    /** A scroll view whose one child node either takes content bounds or does not. */
    function scrollViewWith(inner: object | null) {
      const built: Array<Record<string, unknown>> = [];
      const ScrollView = class {
        child: unknown = null;
        constructor(public props: Record<string, unknown> = {}) {
          built.push(props);
        }
        get_first_child(): object | null {
          return inner;
        }
      };
      return { built, ScrollView };
    }

    await it("puts a bounded area's cap on the scrolled window inside the view", async () => {
      const bounds: Record<string, number> = {};
      const inner = {
        set_min_content_height: (height: number) => (bounds.min = height),
        set_max_content_height: (height: number) => (bounds.max = height),
      };
      const { built, ScrollView } = scrollViewWith(inner);
      const kit = kitOf({ ScrollView, RefreshView: namespace.RefreshView } as unknown as PrielNamespace);
      const child = {} as never;
      const view = kit.newScrollArea(child, { propagateNaturalHeight: true, maxContentHeight: 160 });
      expect(view?.child).toBe(child);
      expect(bounds.max).toBe(160);
      expect(bounds.min).toBe(undefined);
      expect(built[0]?.propagateNaturalHeight).toBe(true);
      expect(built[0]?.vexpand).toBe(false);
    });

    await it('declines a bounded area it cannot cap, so the caller builds a stock one', async () => {
      const { ScrollView } = scrollViewWith({});
      const kit = kitOf({ ScrollView, RefreshView: namespace.RefreshView } as unknown as PrielNamespace);
      expect(kit.newScrollArea({} as never, { maxContentHeight: 160 })).toBe(null);
      // Unbounded needs nothing of the inner window.
      expect(kit.newScrollArea({} as never, { vexpand: true }) !== null).toBe(true);
    });

    await it('has a context bin only when the library has one', async () => {
      expect(kitOf(namespace).newContextBin).toBe(null);
      const ContextBin = class {
        menuModel: unknown = null;
        opening: (bin: unknown) => void = () => {};
        connect(signal: string, handler: (bin: unknown) => void): number {
          if (signal === 'setup-menu') this.opening = handler;
          return 1;
        }
      };
      const kit = kitOf({
        ScrollView: namespace.ScrollView,
        RefreshView: namespace.RefreshView,
        ContextBin,
      } as unknown as PrielNamespace);
      let menu = { of: 'the first opening' } as never;
      const bin = kit.newContextBin?.({} as never, () => menu) as unknown as InstanceType<typeof ContextBin>;
      expect(bin.menuModel).toBe(null);
      bin.opening(bin);
      expect(bin.menuModel).toBe(menu);
      // Asked again at each opening: what a row offers changes while the row stays.
      menu = { of: 'the second' } as never;
      bin.opening(bin);
      expect(bin.menuModel).toBe(menu);
    });

    await it('has a swipe bin only when the library has one, with an action per given side', async () => {
      expect(kitOf(namespace).newSwipeBin).toBe(null);
      const Fake = class {
        constructor(public props: Record<string, unknown> = {}) {}
      };
      const kit = kitOf({
        ScrollView: namespace.ScrollView,
        RefreshView: namespace.RefreshView,
        SwipeBin: Fake,
        SwipeAction: Fake,
      } as unknown as PrielNamespace);
      const child = {} as never;
      const target = {} as never;
      const bin = kit.newSwipeBin?.(child, {
        start: null,
        end: {
          title: 'Rename…',
          iconName: 'document-edit-symbolic',
          actionName: 'row.rename',
          target,
          role: 'success',
        },
      }) as unknown as { props: Record<string, { props: Record<string, unknown> } | null> };
      expect(bin.props.child as unknown).toBe(child);
      expect(bin.props.startAction).toBe(null);
      const end = bin.props.endAction?.props ?? {};
      expect(end.actionName).toBe('row.rename');
      expect(end.actionTarget).toBe(target);
      // No `SwipeRole` in the namespace: the C order, where success is 2.
      expect(end.role).toBe(2);
    });
  });
}
