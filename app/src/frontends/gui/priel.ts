/**
 * `frontends/gui/priel.ts` — the one seam to Priel, the touch-widget library.
 *
 * **Optional at runtime, never at build time.** Priel is a native library with a typelib; where it is
 * not installed (a PC, a Flatpak) `gi://Priel` does not resolve and the app must behave exactly as it
 * did before. The import is gjsify's `&optional` form (ADR 0087): the bundler turns it into a shim that
 * yields the namespace or `undefined` and never throws, on GJS (try/catch) and on the node target
 * (`requireGi`, where a dynamic `import('gi://…')` can never work: node refuses the scheme). The rest of
 * the code sees a `PrielKit` or `null`. `gjsify ship` records the namespace as optional: Recommends, not
 * Depends.
 *
 * **Structural types, on purpose.** The kit lists only the members the app calls. Priel's generated
 * types are not part of this repository, and `gjsify tsc` must pass with or without them.
 *
 * **Where it looks.** A user-prefix install (`meson setup --prefix=$HOME/.local`) puts the library and
 * the typelib under the libdir: `~/.local/lib/<multiarch>` on Debian-like systems, where Meson picks the
 * multiarch libdir by default, `~/.local/lib` with `--libdir=lib`. GJS and the dynamic loader search
 * neither. The launcher cannot be relied on to add them, so `priel-prefix.ts` does it.
 * `LOTSMAN_PRIEL=0` (or `false`) turns the whole thing off.
 *
 * **Trade-off of the static import.** The shim evaluates with the module graph, before `loadPriel`
 * can run, so the user-prefix search path is prepended by a side-effect module (`priel-prefix.ts`) that
 * `main.ts` imports first. Shipped apps never need it: the ship launcher sets `GI_TYPELIB_PATH`. Costs:
 * the off switch skips the prefix but cannot skip the load, and an absent Priel prints the shim's one
 * `console.warn` per start.
 */

import type Gio from '@girs/gio-2.0';
import type GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';
import type { ScrollAreaOptions } from '@lotsman/widget';

import { locatePriel, prefixAttempt, prielIsOff, type PrielLocation } from './priel-prefix.ts';
import PrielOptional from 'gi://Priel?version=0&optional';

export { locatePriel, type PrielLocation };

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
  /**
   * A row's context menu with touch arbitration and a haptic; `null` in a Priel without one. `menuOf` is
   * asked at every opening. **The bin comes without a `menuModel`, and opens nothing until it gets one:** Priel
   * builds the popover as soon as there is a model, more than 100 KB even for an empty one, and a list has a
   * bin per row.
   */
  readonly newContextBin: ((child: Gtk.Widget, menuOf: () => Gio.MenuModel | null) => PrielContextBin) | null;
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
  if (!ContextBin) return null;
  return (child, menuOf) => {
    const bin = new ContextBin({ child });
    // Before every opening, from every input. The bin comes as the argument, so the handler keeps none alive.
    const on = bin as unknown as { connect(signal: string, handler: (bin: PrielContextBin) => void): number };
    on.connect('setup-menu', (asked) => {
      const menu = menuOf();
      if (menu) asked.menuModel = menu;
    });
    return bin;
  };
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

/** What `loadPriel` needs from the outside; the defaults are the real thing, tests pass fakes. */
export interface PrielDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Make the typelib and library findable. Throws when it cannot. */
  readonly prepare: (location: PrielLocation) => Promise<void>;
  readonly importNamespace: () => Promise<PrielNamespace>;
  readonly locate: (env: Readonly<Record<string, string | undefined>>) => PrielLocation | null;
}

/**
 * The prefix was prepended when `priel-prefix.ts` was evaluated, before the namespace loaded; what is
 * left is to report a failure there as this load's reason.
 */
async function prepareReal(): Promise<void> {
  if (prefixAttempt.error) throw prefixAttempt.error;
}

function realDeps(): PrielDeps {
  return {
    env: process.env,
    prepare: prepareReal,
    importNamespace: async () => {
      if (!PrielOptional) throw new Error('Priel 0 is not available');
      return PrielOptional as unknown as PrielNamespace;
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
  if (prielIsOff(deps.env)) {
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
