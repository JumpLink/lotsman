/**
 * Priel's keyboard inset helper (`PrielKeyboardInset`, JumpLink/priel#2), wired when the loaded
 * libpriel has it. It moves the composer with VibeOS's on-screen keyboard and keeps the transcript at
 * its end; on any other shell it does nothing, and so does this file without it (#139).
 *
 * **Feature-detected, not version-checked.** A libpriel built before the helper loads fine and draws
 * the composer bar, it just has no `KeyboardInset`; that build is what a phone may have installed, so
 * its absence is an ordinary case, never an error. `@girs/priel-0` predates the helper as well, which
 * is why the class is typed here, structurally, with only what lotsman calls.
 *
 * **The helper is inert while the desktop file says `X-Vibeos-Keyboard=fit`.** VibeOS sends
 * `KeyboardOverlap` and `KeyboardMotion` only to an app that says `overlay`; a fitted window reads 0.
 * The key stays `fit` until the helper can be counted on at runtime, because `overlay` without it
 * would leave the composer under the keys: docs/develop-on-phone.md, "The on-screen keyboard".
 *
 * No `gi://` import and no runtime import of `message-bar.ts`, so the decision runs on Node as well.
 */
import type Gtk from '@girs/gtk-4.0';

/** What lotsman uses of a `PrielKeyboardInset`. */
export interface KeyboardInsetHelper {
  set_bottom_widget(widget: Gtk.Widget | null): void;
  set_scroller(scroller: Gtk.ScrolledWindow | null): void;
}

/** `Priel.KeyboardInset`: one per window, the window only referenced weakly by the helper. */
export type KeyboardInsetClass = new (properties: { window: Gtk.Window }) => KeyboardInsetHelper;

/** The two widgets of the chat on screen the helper moves and keeps anchored. */
export interface KeyboardInsetTargets {
  /** The composer: its margin grows by the inset, and it is translated during a slide. */
  readonly bottom: Gtk.Widget;
  /** The transcript: kept at its end, or at its distance from it, across the inset change. */
  readonly scroller: Gtk.ScrolledWindow | null;
}

/** The host's handle for one window. */
export interface KeyboardInset {
  /** Point the helper at the chat on screen, or at nothing while one of the window's own pages shows. */
  follow(targets: KeyboardInsetTargets | null): void;
}

/**
 * `KeyboardInset` from a loaded Priel namespace, or `null` when there is no namespace or the library
 * predates the helper. Never throws: a GI namespace answers an unknown member with `undefined`.
 */
export function keyboardInsetClass(namespace: object | null | undefined): KeyboardInsetClass | null {
  if (!namespace) return null;
  const candidate: unknown = Reflect.get(namespace, 'KeyboardInset');
  return typeof candidate === 'function' ? (candidate as KeyboardInsetClass) : null;
}

/**
 * The helper for `window`, or `null` when Priel or its helper is missing — then the host does
 * nothing at all, exactly as before. The returned handle holds the helper for the window's life.
 */
export function createKeyboardInset(
  window: Gtk.Window,
  namespace: object | null | undefined,
): KeyboardInset | null {
  const Helper = keyboardInsetClass(namespace);
  if (!Helper) return null;
  const helper = new Helper({ window });
  let current: KeyboardInsetTargets | null = null;
  return {
    follow(targets) {
      if (targets?.bottom === current?.bottom && targets?.scroller === current?.scroller) return;
      current = targets;
      // Unset first: the helper gives the old composer its margin back before the new one is measured.
      helper.set_bottom_widget(null);
      helper.set_scroller(targets?.scroller ?? null);
      helper.set_bottom_widget(targets?.bottom ?? null);
    },
  };
}
