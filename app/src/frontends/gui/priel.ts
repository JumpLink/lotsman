/**
 * `frontends/gui/priel.ts` — the one seam to Priel, the touch-widget library.
 *
 * **Optional at runtime, never at build time.** Priel is a native library with a typelib; where it is
 * not installed (a PC, a Flatpak) `gi://Priel` does not resolve and the app must behave exactly as it
 * did before. So the import is dynamic and lives only here: nothing else in the app names `gi://Priel`,
 * and the rest of the code sees a `PrielKit` or `null`.
 *
 * **Structural types, on purpose.** The kit lists only the members the app calls. Priel's generated
 * types are not part of this repository, and `gjsify tsc` must pass with or without them.
 *
 * **Where it looks.** A user-prefix install (`meson setup --prefix=$HOME/.local`) puts the library and
 * the typelib under the libdir: `~/.local/lib/<multiarch>` on Debian-like systems, where Meson picks the
 * multiarch libdir by default, `~/.local/lib` with `--libdir=lib`. GJS and the dynamic loader search
 * neither. The launcher cannot be relied on to add them, so this file
 * does it: it prepends the typelib directory to GIRepository's search path and loads the library by its
 * full path first (a library already loaded under its soname satisfies the typelib's later `dlopen`).
 * `LOTSMAN_PRIEL=0` (or `false`) turns the whole thing off.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type Gio from '@girs/gio-2.0';
import type GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';
import type { ScrollAreaOptions } from '@lotsman/widget';

/**
 * `gi://` specifiers are assembled at run time so `gjsify ship` does not list them as hard runtime
 * dependencies: Priel is optional and has no distribution package, and GIRepository comes with GJS.
 */
const gi = (namespace: string, version?: string): string =>
  ['gi:/', `/${namespace}`, version ? `?version=${version}` : ''].join('');

const TYPELIB = 'Priel-0.typelib';
const LIBRARY = 'libpriel-0.so.0';
/** Multiarch directories a Debian-style prefix install may use, in the order they are tried. */
const MULTIARCH = ['', 'aarch64-linux-gnu', 'x86_64-linux-gnu', 'arm-linux-gnueabihf'];

/** A scroll view as the app uses it: one child, a vertical adjustment, the two policies. */
export interface PrielScrollView extends Gtk.Widget {
  child: Gtk.Widget | null;
  get_vadjustment(): Gtk.Adjustment | null;
  hscrollbarPolicy: number;
  vscrollbarPolicy: number;
}

/** A pull-to-refresh wrapper around a scroll view. */
export interface PrielRefreshView extends Gtk.Widget {
  child: Gtk.Widget | null;
  refreshing: boolean;
  /** Typed as the library's own `connect` cannot be: Priel's signal is not in the GTK signal map. */
  onRefreshRequested(handler: () => void): number;
}

/** A bin that opens a menu on a secondary click, a long press with a finger, and the Menu key. */
export interface PrielContextBin extends Gtk.Widget {
  child: Gtk.Widget | null;
  menuModel: Gio.MenuModel | null;
}

/** The colour of a swipe strip: Priel's `SwipeRole`, by name. */
export type PrielSwipeRole = 'accent' | 'destructive' | 'success' | 'warning';

/** One side of a swipe: what it says, shows, and which `GAction` it activates with which target. */
export interface PrielSwipeSpec {
  /** The announcement, and the item in the bin's own menu model. */
  readonly title: string;
  readonly iconName: string;
  /** A detailed-less action name, such as `row.rename`, found up the widget tree from the bin. */
  readonly actionName: string;
  readonly target: GLib.Variant;
  readonly role: PrielSwipeRole;
}

/** The two sides of a swipe bin; a side without a spec does not open, and its touch scrolls. */
export interface PrielSwipeSides {
  readonly start: PrielSwipeSpec | null;
  readonly end: PrielSwipeSpec | null;
}

/** `Gtk.PolicyType.NEVER`. `Gtk` is a type here: this file loads, and is tested, without GTK. */
const POLICY_NEVER = 2;

export interface PrielKit {
  newScrollView(child: Gtk.Widget): PrielScrollView;
  /**
   * A scroll view for a bounded area (`@lotsman/widget`'s `ScrollAreaFactory`), or `null` when its
   * bounds cannot be honoured and the caller should build a `Gtk.ScrolledWindow` instead.
   */
  newScrollArea(child: Gtk.Widget, options: ScrollAreaOptions): PrielScrollView | null;
  /** A row's context menu with touch arbitration and a haptic; `null` in a Priel without one. */
  readonly newContextBin: ((child: Gtk.Widget, menu: Gio.MenuModel) => PrielContextBin) | null;
  /**
   * A row's swipe actions, one per side; `null` in a Priel without a swipe bin. With a context menu
   * the swipe bin goes inside the context bin (row, context bin, swipe bin, content), so the menu
   * belongs to the whole row and its popover points at a widget that does not slide.
   */
  readonly newSwipeBin: ((child: Gtk.Widget, sides: PrielSwipeSides) => Gtk.Widget) | null;
  newRefreshView(child: Gtk.Widget): PrielRefreshView;
  /** A finger scrolls over this selectable label; a long press selects. Priel's `text_guard_attach`. */
  guardText(label: Gtk.Label): void;
}

/** The namespace as `import('gi://Priel')` returns it, reduced to what `kitOf` needs. */
export interface PrielNamespace {
  ScrollView: new (properties?: Record<string, unknown>) => PrielScrollView;
  RefreshView: new (properties?: Record<string, unknown>) => PrielRefreshView;
  /** Absent before Priel's context bin landed. */
  ContextBin?: new (properties?: Record<string, unknown>) => PrielContextBin;
  /** Absent before Priel's swipe bin landed; the three come together. */
  SwipeBin?: new (properties?: Record<string, unknown>) => Gtk.Widget;
  SwipeAction?: new (properties?: Record<string, unknown>) => object;
  SwipeRole?: Readonly<Record<'ACCENT' | 'DESTRUCTIVE' | 'SUCCESS' | 'WARNING', number>>;
  text_guard_attach?(label: Gtk.Label): void;
}

/** What `newScrollArea` sets on the scrolled window inside the view; see there. */
interface ContentBounds {
  set_min_content_height(height: number): void;
  set_max_content_height(height: number): void;
}

function isContentBounds(widget: unknown): widget is ContentBounds {
  const candidate = widget as Partial<ContentBounds> | null;
  return (
    typeof candidate?.set_min_content_height === 'function' &&
    typeof candidate.set_max_content_height === 'function'
  );
}

function contextBinOf(ContextBin: PrielNamespace['ContextBin']): PrielKit['newContextBin'] {
  return ContextBin ? (child, menu) => new ContextBin({ child, menuModel: menu }) : null;
}

/** `PrielSwipeRole`'s values in C order, for a namespace whose enum GJS did not expose. */
const SWIPE_ROLES: readonly PrielSwipeRole[] = ['accent', 'destructive', 'success', 'warning'];

function swipeBinOf(namespace: PrielNamespace): PrielKit['newSwipeBin'] {
  const { SwipeBin, SwipeAction, SwipeRole } = namespace;
  if (!SwipeBin || !SwipeAction) return null;
  const roleOf = (role: PrielSwipeRole): number =>
    SwipeRole?.[role.toUpperCase() as keyof typeof SwipeRole] ?? SWIPE_ROLES.indexOf(role);
  const actionOf = (spec: PrielSwipeSpec | null): object | null =>
    spec &&
    new SwipeAction({
      title: spec.title,
      iconName: spec.iconName,
      actionName: spec.actionName,
      actionTarget: spec.target,
      role: roleOf(spec.role),
    });
  return (child, sides) =>
    new SwipeBin({ child, startAction: actionOf(sides.start), endAction: actionOf(sides.end) });
}

export function kitOf(namespace: PrielNamespace): PrielKit {
  return {
    // An older Priel without the call leaves labels as GTK builds them.
    guardText: (label) => namespace.text_guard_attach?.(label),
    newScrollView: (child) => new namespace.ScrollView({ child, hexpand: true, vexpand: true }),
    newScrollArea: (child, options) => {
      const view = new namespace.ScrollView({
        hscrollbarPolicy: POLICY_NEVER,
        propagateNaturalHeight: options.propagateNaturalHeight ?? false,
        vexpand: options.vexpand ?? false,
        cssClasses: Array.from(options.cssClasses ?? []),
      });
      // Priel 0 has no min/max-content-height (scroll-view.md: "additive later"). The view measures
      // through the `scrolledwindow` it documents as its one child node, so the bounds go there. A
      // view built otherwise gets no child and `null`: a list without its cap would push the
      // composer off a phone screen, which is worse than a stock scroller.
      const bounded = options.minContentHeight !== undefined || options.maxContentHeight !== undefined;
      const inner = view.get_first_child();
      if (bounded && !isContentBounds(inner)) return null;
      if (isContentBounds(inner)) {
        if (options.maxContentHeight !== undefined) inner.set_max_content_height(options.maxContentHeight);
        if (options.minContentHeight !== undefined) inner.set_min_content_height(options.minContentHeight);
      }
      view.child = child;
      return view;
    },
    newContextBin: contextBinOf(namespace.ContextBin),
    newSwipeBin: swipeBinOf(namespace),
    newRefreshView: (child) => {
      const view = new namespace.RefreshView({ child });
      view.onRefreshRequested = (handler) =>
        (view as unknown as { connect(s: string, h: () => void): number }).connect(
          'refresh-requested',
          handler,
        );
      return view;
    },
  };
}

export interface PrielLocation {
  /** The directory holding `Priel-0.typelib`. */
  readonly typelibDir: string;
  /** The full path of the shared library. */
  readonly library: string;
}

/**
 * Where a user-prefix install of Priel is, or `null`. Pure apart from the `exists` probe it is given.
 * `LOTSMAN_PRIEL_PREFIX` overrides `$HOME/.local` for a prefix somewhere else.
 */
export function locatePriel(
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => boolean = existsSync,
): PrielLocation | null {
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

/** What `loadPriel` needs from the outside; the defaults are the real thing, tests pass fakes. */
export interface PrielDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Make the typelib and library findable. Throws when it cannot. */
  readonly prepare: (location: PrielLocation) => Promise<void>;
  readonly importNamespace: () => Promise<PrielNamespace>;
  readonly locate: (env: Readonly<Record<string, string | undefined>>) => PrielLocation | null;
}

/**
 * The typelib search path and the library, for a prefix GJS does not search. Both specifiers are
 * built at run time so the bundler leaves them alone: `GIRepository` and `GModule` are core GLib
 * namespaces, but their API is only reached here.
 */
async function prepareReal(location: PrielLocation): Promise<void> {
  const girepository = gi('GIRepository');
  // GJS 1.90 loads GIRepository 3.0, where the paths are set on the default repository; 2.0 has
  // statics. Both are handled and the version is never pinned here. The library path is what lets
  // the typelib's `dlopen("libpriel-0.so.0")` find a user-prefix library.
  type Paths = { prepend_search_path(d: string): void; prepend_library_path(d: string): void };
  const GIRepository = (await import(girepository)).default as {
    Repository: Paths & { dup_default?: () => Paths };
  };
  const repository = GIRepository.Repository;
  const target =
    typeof repository.prepend_search_path === 'function' ? repository : repository.dup_default!();
  target.prepend_search_path(location.typelibDir);
  target.prepend_library_path(dirname(location.library));
}

function realDeps(): PrielDeps {
  return {
    env: process.env,
    prepare: prepareReal,
    importNamespace: async () => {
      const specifier = gi('Priel', '0');
      return (await import(specifier)).default as PrielNamespace;
    },
    locate: (env) => locatePriel(env),
  };
}

export interface PrielResult {
  readonly kit: PrielKit | null;
  /** One line for the log: present, or why not. */
  readonly note: string;
}

/**
 * Try Priel once. Never throws: a library that is absent, half installed or the wrong architecture is
 * `kit: null` with the reason, because the app is complete without it.
 */
export async function loadPriel(deps: PrielDeps = realDeps()): Promise<PrielResult> {
  const switchValue = deps.env.LOTSMAN_PRIEL?.trim().toLowerCase();
  if (switchValue === '0' || switchValue === 'false') {
    return { kit: null, note: 'priel: off (LOTSMAN_PRIEL)' };
  }
  const location = deps.locate(deps.env);
  // Not found in a user prefix is not final: a system install is already on the default search path.
  try {
    if (location) await deps.prepare(location);
    const namespace = await deps.importNamespace();
    return { kit: kitOf(namespace), note: `priel: present${location ? ` (${location.typelibDir})` : ''}` };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { kit: null, note: `priel: absent (${reason.split('\n')[0]})` };
  }
}
