/**
 * The message bar behind the composer: the rounded bar with the entry, the Send/Stop button and a
 * status line. **Priel's `ComposerBar` when libpriel is there, gjsify's when it is not.**
 *
 * **Priel is optional at runtime, never at build time.** It is a native library with a typelib; a PC
 * or a Flatpak without it must behave as before, so nothing in this package imports `gi://Priel` at
 * load. The app loads it once (`loadPriel`) and hands the namespace to `usePriel`; a `Composer` built
 * before that, or with `LOTSMAN_PRIEL=0`, gets the gjsify bar. The types are `import type`, erased.
 *
 * **Both sides are reduced to `MessageBar`**, so `composer.ts` has one send path and one set of
 * behaviours and never asks which bar it holds. Read-aloud, push to talk and the slash button go
 * into Priel's start slot, or into the config row's start box on the gjsify bar.
 */

import type GObject from '@girs/gobject-2.0';
import type Gtk from '@girs/gtk-4.0';
import type Priel from '@girs/priel-0';
import { ComposerBar } from '@gjsify/adwaita-extended';

import type { ConfigRow } from './config-row.ts';
import { createKeyboardInset, type KeyboardInset } from './keyboard-inset.ts';

export type PrielNamespace = typeof Priel;

/** The action button as the composer sets it: one widget, its content swapped. */
export interface BarAction {
  readonly iconName: string;
  /** Tooltip and accessible name, never blank. */
  readonly label: string;
  readonly sensitive: boolean;
  /** Stop is destructive, Send suggested. */
  readonly destructive: boolean;
}

export interface MessageBar {
  readonly widget: Gtk.Widget;
  readonly buffer: Gtk.TextBuffer;
  /** Enter in the entry (Shift/Ctrl+Enter breaks the line). */
  onSubmit(handler: () => void): void;
  /** The action button was activated. */
  onAction(handler: () => void): void;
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

/** `gi://` is assembled at run time so the bundler does not list libpriel as a hard dependency. */
const specifier = ['gi:/', '/Priel', '?version=0'].join('');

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
    const namespace = (await import(specifier)).default as PrielNamespace;
    return { namespace, note: 'priel: present' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { namespace: null, note: `priel: absent (${reason.split('\n')[0]})` };
  }
}

/** Visible lines of the fallback entry: the resting height and where it starts scrolling. */
const ENTRY_MIN_LINES = 2;
const ENTRY_MAX_LINES = 7;

export function createMessageBar(config: ConfigRow): MessageBar {
  return priel ? prielBar(priel) : gjsifyBar(config);
}

function prielBar(namespace: PrielNamespace): MessageBar {
  const bar = new namespace.ComposerBar();
  const entry = bar.get_entry();
  // Tab inserts a tab into a prompt, as it always did here; Priel's default is that Tab leaves the field.
  entry.accepts_tab = true;
  return {
    widget: bar,
    buffer: entry.get_buffer(),
    onSubmit: (handler) => void entry.connect('submit', handler),
    onAction: (handler) => void bar.connect('action-activated', handler),
    addStart: (button) => bar.pack_start(button),
    setHint: (text) => {
      entry.hint = text;
    },
    setAction: (action) =>
      bar.set_action(
        action.iconName,
        action.label,
        action.destructive
          ? namespace.ComposerActionRole.DESTRUCTIVE
          : namespace.ComposerActionRole.SUGGESTED,
        action.sensitive,
      ),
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

function gjsifyBar(config: ConfigRow): MessageBar {
  const bar = new ComposerBar();
  bar.entry.setLines(ENTRY_MIN_LINES, ENTRY_MAX_LINES);
  return {
    widget: bar,
    buffer: bar.entry.textView.get_buffer(),
    // A signal registered through `registerClass` is not in the generated signatures.
    onSubmit: (handler) => void (bar.entry as GObject.Object).connect('submit' as never, handler),
    onAction: (handler) => void bar.actionButton.connect('clicked', handler),
    addStart: (button) => config.addStart(button),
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
