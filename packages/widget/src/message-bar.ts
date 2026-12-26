/**
 * The message bar behind the composer: the rounded bar with the entry, the Send/Stop button and a
 * status line. **Priel's `ComposerBar` when libpriel is there, gjsify's when it is not.**
 *
 * **Priel is optional at runtime, never at build time.** It is a native library with a typelib; a PC
 * or a Flatpak without it must behave as before, so the one value import is gjsify's `&optional` form
 * (ADR 0087): a shim that yields the namespace or `undefined` and never throws, on GJS and on the node
 * target, where a dynamic `import('gi://…')` cannot work. The app reads it once (`loadPriel`) and hands
 * the namespace to `usePriel`; a `Composer` built before that, or with `LOTSMAN_PRIEL=0`, gets the
 * gjsify bar. The other Priel imports are `import type`, erased.
 *
 * **Both sides are reduced to `MessageBar`**, so `composer.ts` has one send path and one set of
 * behaviours and never asks which bar it holds.
 *
 * **The action button is one widget with two ways to be pressed** (`BarAction.hold`). A plain action
 * is a tap: `onAction`. A hold action reports the pointer as it happens — `onActionPress` the moment
 * it goes down, `onActionRelease` with the time held, `onActionCancel` when the press is taken away —
 * and the keyboard still activates it through `onAction`. Neither side runs a timer: what a short
 * press means is the composer's decision on release. Priel has this as `action-hold` and three
 * signals; the gjsify bar gets the same contract from a capture-phase gesture here.
 *
 * **A libpriel without `action-hold` is not used for the bar.** It would show the voice button but
 * could only tap it, so an older library falls back to the gjsify bar and keeps the keyboard inset.
 */

// A host's compiler sees only what is imported, so the declaration of the optional library is named here.
/// <reference path="./types/priel-optional.d.ts" />

import GdkNs from '@girs/gdk-4.0';
import GLibNs from '@girs/glib-2.0';
import type GObject from '@girs/gobject-2.0';
import type Gtk from '@girs/gtk-4.0';
import GtkNs from '@girs/gtk-4.0';
import type Priel from '@girs/priel-0';
import PrielOptional from 'gi://Priel?version=0&optional';
import { ComposerBar } from '@gjsify/adwaita-extended';

import { createKeyboardInset, type KeyboardInset } from './keyboard-inset.ts';

export type PrielNamespace = typeof Priel;

/**
 * The bar's press-and-hold surface (libpriel 2026-12-09), written out until the published
 * `@girs/priel-0` carries it. `prielHolds` is the runtime check that it is really there.
 */
interface HoldSurface {
  set_action_hold(hold: boolean): void;
  connect(signal: 'action-pressed' | 'action-cancelled', handler: () => void): number;
  connect(signal: 'action-released', handler: (bar: unknown, heldMs: number) => void): number;
}

/** The action button as the composer sets it: one widget, its content swapped. */
export interface BarAction {
  readonly iconName: string;
  /** Tooltip and accessible name, never blank. */
  readonly label: string;
  readonly sensitive: boolean;
  /** Stop is destructive, Send suggested. */
  readonly destructive: boolean;
  /** Press and hold instead of a tap: the pointer is reported through the three `onAction…` below. */
  readonly hold?: boolean;
}

export interface MessageBar {
  readonly widget: Gtk.Widget;
  readonly buffer: Gtk.TextBuffer;
  /** Enter in the entry (Shift/Ctrl+Enter breaks the line). */
  onSubmit(handler: () => void): void;
  /** The action button was activated: a tap on a plain action, the keyboard on any. */
  onAction(handler: () => void): void;
  /** A hold action went down. Called at once, before anything is known about its length. */
  onActionPress(handler: () => void): void;
  /** A hold action came up after `heldMs`, wherever the pointer was by then. */
  onActionRelease(handler: (heldMs: number) => void): void;
  /** A press that was reported ended without a release. */
  onActionCancel(handler: () => void): void;
  /** A button before the entry. */
  addStart(button: Gtk.Widget): void;
  setHint(text: string): void;
  setAction(action: BarAction): void;
  /** Editable, not insensitive: a read-only entry keeps its text and its colours. */
  setEditable(editable: boolean, tooltip: string): void;
  setStatus(text: string): void;
  getText(): string;
  setText(text: string): void;
  grabFocus(): void;
}

let priel: PrielNamespace | null = null;

/** Hand over the Priel namespace, or `null` to go back to the fallback bar. */
export function usePriel(namespace: PrielNamespace | null): void {
  priel = namespace;
}

/** Whether new composers get Priel's bar. */
export function prielInUse(): boolean {
  return priel !== null;
}

/**
 * Priel's keyboard inset helper for `window`, from the namespace `usePriel` was given; `null` without
 * Priel or with a libpriel that predates the helper (`keyboard-inset.ts`).
 */
export function keyboardInsetFor(window: Gtk.Window): KeyboardInset | null {
  return createKeyboardInset(window, priel);
}

/**
 * Try Priel once. Never throws: a missing, half-installed or wrong-architecture library is `null`
 * with the reason in `note`, because the app is complete without it. `LOTSMAN_PRIEL=0`/`false` is off.
 */
export async function loadPriel(
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<{ readonly namespace: PrielNamespace | null; readonly note: string }> {
  const value = env.LOTSMAN_PRIEL?.trim().toLowerCase();
  if (value === '0' || value === 'false') return { namespace: null, note: 'priel: off (LOTSMAN_PRIEL)' };
  try {
    if (!PrielOptional) throw new Error('Priel 0 is not available');
    return { namespace: PrielOptional, note: 'priel: present' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { namespace: null, note: `priel: absent (${reason.split('\n')[0]})` };
  }
}

/** Visible lines of the fallback entry: one at rest, like Priel's, and where it starts scrolling. */
const ENTRY_MIN_LINES = 1;
const ENTRY_MAX_LINES = 7;

export function createMessageBar(): MessageBar {
  return priel && prielHolds(priel) ? prielBar(priel) : gjsifyBar();
}

/** Whether this libpriel's bar has the press-and-hold action (added 2026-12-09). */
export function prielHolds(namespace: PrielNamespace): boolean {
  const prototype = namespace.ComposerBar?.prototype as { set_action_hold?: unknown } | undefined;
  return typeof prototype?.set_action_hold === 'function';
}

function prielBar(namespace: PrielNamespace): MessageBar {
  const bar = new namespace.ComposerBar();
  const entry = bar.get_entry();
  const holding = bar as unknown as HoldSurface;
  const clock = pressClock(bar);
  // Tab inserts a tab into a prompt, as it always did here; Priel's default is that Tab leaves the field.
  entry.accepts_tab = true;
  return {
    widget: bar,
    buffer: entry.get_buffer(),
    onSubmit: (handler) => void entry.connect('submit', handler),
    onAction: (handler) => void bar.connect('action-activated', handler),
    onActionPress: (handler) => void holding.connect('action-pressed', handler),
    onActionRelease: (handler) =>
      void holding.connect('action-released', (_bar, heldMs) => handler(clock.heldMs(heldMs))),
    onActionCancel: (handler) => void holding.connect('action-cancelled', handler),
    addStart: (button) => bar.pack_start(button),
    setHint: (text) => {
      entry.hint = text;
    },
    setAction: (action) => {
      bar.set_action(
        action.iconName,
        action.label,
        action.destructive
          ? namespace.ComposerActionRole.DESTRUCTIVE
          : namespace.ComposerActionRole.SUGGESTED,
        action.sensitive,
      );
      holding.set_action_hold(action.hold === true);
    },
    setEditable: (editable, tooltip) => {
      entry.editable = editable;
      entry.tooltipText = tooltip;
    },
    setStatus: (text) => bar.set_status(text),
    getText: () => entry.get_text(),
    setText: (text) => entry.set_text(text),
    grabFocus: () => void entry.grab_focus(),
  };
}

function gjsifyBar(): MessageBar {
  const bar = new ComposerBar();
  bar.entry.setLines(ENTRY_MIN_LINES, ENTRY_MAX_LINES);
  const hold = holdGesture(bar.actionButton);
  const clock = pressClock(bar);
  return {
    widget: bar,
    buffer: bar.entry.textView.get_buffer(),
    // A signal registered through `registerClass` is not in the generated signatures.
    onSubmit: (handler) => void (bar.entry as GObject.Object).connect('submit' as never, handler),
    onAction: (handler) => void bar.actionButton.connect('clicked', handler),
    onActionPress: (handler) => void hold.press.push(handler),
    onActionRelease: (handler) => void hold.release.push((heldMs) => handler(clock.heldMs(heldMs))),
    onActionCancel: (handler) => void hold.cancel.push(handler),
    addStart: (button) => bar.addStart(button),
    setHint: (text) => bar.entry.setPlaceholder(text),
    setAction: (action) => {
      const button = bar.actionButton;
      button.setAction({
        iconName: action.iconName,
        label: action.label,
        sensitive: action.sensitive,
        suggested: !action.destructive,
      });
      button.remove_css_class('destructive-action');
      if (action.destructive) button.add_css_class('destructive-action');
      hold.setEnabled(action.hold === true);
    },
    setEditable: (editable, tooltip) => {
      bar.entry.textView.editable = editable;
      bar.entry.tooltipText = tooltip;
    },
    setStatus: (text) => bar.setStatus(text),
    getText: () => bar.entry.getText(),
    setText: (text) => bar.entry.setText(text),
    grabFocus: () => void bar.entry.grabFocus(),
  };
}

export interface PressClock {
  /** How long the press that just came up was down: `handledMs` unless the events say it was shorter. */
  heldMs(handledMs: number): number;
}

/**
 * The length of a press by the compositor's event times, not by when the handlers ran.
 *
 * Both bars time a hold from handler to handler. That is the same thing until the main loop is
 * busy between the two: opening the microphone blocks it for a few hundred milliseconds on a phone,
 * right after the press, so the release of a 60 ms tap is *handled* 400 ms later and read as a
 * hold — the tap that should only switch the mode records and transcribes instead (measured with an
 * injected pointer, `tests/probes/mic-widget.ts`, 2026-12-10). The events carry the time the finger
 * moved, and a passive controller in the capture phase reads it before either bar's gesture runs.
 * It claims nothing and stops nothing.
 */
// fixed upstream in priel: `action-released` should report the events' own times (file by hand).
export function pressClock(bar: Gtk.Widget): PressClock {
  let downAt: number | null = null;
  let upAt: number | null = null;
  const events = new GtkNs.EventControllerLegacy({ propagationPhase: GtkNs.PropagationPhase.CAPTURE });
  events.connect('event', (_controller, event) => {
    const type = event.get_event_type();
    if (type === GdkNs.EventType.BUTTON_PRESS || type === GdkNs.EventType.TOUCH_BEGIN) {
      downAt = event.get_time();
      upAt = null;
    } else if (type === GdkNs.EventType.BUTTON_RELEASE || type === GdkNs.EventType.TOUCH_END) {
      upAt = event.get_time();
    }
    return false;
  });
  bar.add_controller(events);
  return {
    heldMs: (handledMs) => {
      // `GDK_CURRENT_TIME` (0) is an event without a time: nothing to learn from it.
      if (!downAt || !upAt || upAt < downAt) return handledMs;
      return Math.min(handledMs, upAt - downAt);
    },
  };
}

export interface HoldGesture {
  /** Whether a press is reported here, or left to the button's own click. */
  setEnabled(enabled: boolean): void;
  readonly press: (() => void)[];
  readonly release: ((heldMs: number) => void)[];
  readonly cancel: (() => void)[];
}

/**
 * Priel's press-and-hold on a plain `Gtk.Button`, same contract. **The button's own click gesture is
 * switched off while this one is on**, so a pointer press never emits `clicked`; the keyboard still
 * does. Both on does not work: the button's gesture claims the press too, which denies this one, and
 * the press is reported and cancelled at once (measured in Priel, 2026-12-09). A press under way ends
 * with its release even when it was disabled meanwhile.
 *
 * It lives here only until gjsify's `ComposerBar` has the hold itself (the werkstatt rule: a
 * capability two bars need belongs in the core); this is the consumer-side stand-in for it.
 */
export function holdGesture(button: Gtk.Button): HoldGesture {
  let enabled = false;
  let own: Gtk.EventController | null = null;
  // The phase GTK gave the button's gesture, to give back: it is GTK's choice, not a constant of ours.
  let ownPhase = GtkNs.PropagationPhase.CAPTURE;
  const controllers = button.observe_controllers();
  for (let i = 0; i < controllers.get_n_items(); i++) {
    const controller = controllers.get_item(i);
    if (controller instanceof GtkNs.GestureClick) {
      own = controller;
      ownPhase = controller.get_propagation_phase();
    }
  }
  const hold: HoldGesture = {
    setEnabled: (value) => {
      enabled = value;
      own?.set_propagation_phase(value ? GtkNs.PropagationPhase.NONE : ownPhase);
    },
    press: [],
    release: [],
    cancel: [],
  };
  const gesture = new GtkNs.GestureClick({ button: 1, propagationPhase: GtkNs.PropagationPhase.CAPTURE });
  let pressedAt: number | null = null;
  const end = (): boolean => {
    if (pressedAt === null) return false;
    button.unset_state_flags(GtkNs.StateFlags.ACTIVE);
    return true;
  };
  gesture.connect('pressed', () => {
    if (!enabled || pressedAt !== null) return;
    gesture.set_state(GtkNs.EventSequenceState.CLAIMED);
    pressedAt = GLibNs.get_monotonic_time();
    button.set_state_flags(GtkNs.StateFlags.ACTIVE, false);
    for (const handler of hold.press) handler();
  });
  gesture.connect('released', () => {
    const started = pressedAt;
    if (!end() || started === null) return;
    pressedAt = null;
    // Whole milliseconds, as Priel's `action-released` reports them.
    const heldMs = Math.round((GLibNs.get_monotonic_time() - started) / 1000);
    for (const handler of hold.release) handler(heldMs);
  });
  gesture.connect('cancel', () => {
    if (!end()) return;
    pressedAt = null;
    for (const handler of hold.cancel) handler();
  });
  button.add_controller(gesture);
  return hold;
}
