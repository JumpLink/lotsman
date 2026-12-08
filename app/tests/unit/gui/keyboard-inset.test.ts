/**
 * `@lotsman/widget`'s `keyboard-inset.ts` — whether Priel's keyboard inset helper is wired, and what it
 * is pointed at. Fakes stand in for the namespace and the helper: the decision is plain data, so it
 * runs on Node as well as on GJS.
 */
import { describe, expect, it } from '@gjsify/unit';

import type Gtk from '@girs/gtk-4.0';
// Past the barrel, which exports the widget and therefore imports `Adw`.
import { createKeyboardInset, keyboardInsetClass } from '@lotsman/widget/keyboard-inset';

type Call = readonly [string, unknown];

function fakeNamespace(calls: Call[]): { KeyboardInset: unknown; ComposerBar: unknown } {
  class KeyboardInset {
    constructor(properties: { window: unknown }) {
      calls.push(['new', properties.window]);
    }
    set_bottom_widget(widget: unknown): void {
      calls.push(['bottom', widget]);
    }
    set_scroller(scroller: unknown): void {
      calls.push(['scroller', scroller]);
    }
  }
  return { KeyboardInset, ComposerBar: class {} };
}

const window = { name: 'window' } as unknown as Gtk.Window;

function targets(name: string): { bottom: Gtk.Widget; scroller: Gtk.ScrolledWindow } {
  return {
    bottom: { name: `${name}-composer` } as unknown as Gtk.Widget,
    scroller: { name: `${name}-transcript` } as unknown as Gtk.ScrolledWindow,
  };
}

/** `kind:name` per call after the constructor, `null` for an unset. */
function trace(calls: readonly Call[]): string {
  return calls
    .slice(1)
    .map(([kind, value]) => `${kind}:${(value as { name?: string } | null)?.name ?? 'null'}`)
    .join(' ');
}

export default async () => {
  await describe('keyboardInsetClass', async () => {
    await it('finds the helper on a libpriel that has it', async () => {
      expect(keyboardInsetClass(fakeNamespace([]))).toBeTruthy();
    });

    await it('is null without Priel', async () => {
      expect(keyboardInsetClass(null)).toBeNull();
      expect(keyboardInsetClass(undefined)).toBeNull();
    });

    await it('is null on a libpriel that predates the helper', async () => {
      // The build a phone may have installed: the composer bar and nothing else.
      expect(keyboardInsetClass({ ComposerBar: class {} })).toBeNull();
      expect(keyboardInsetClass({ KeyboardInset: 'not a class' })).toBeNull();
    });
  });

  await describe('createKeyboardInset', async () => {
    await it('builds nothing without the helper', async () => {
      expect(createKeyboardInset(window, null)).toBeNull();
      expect(createKeyboardInset(window, { ComposerBar: class {} })).toBeNull();
    });

    await it('builds one helper for the window and touches no widget yet', async () => {
      const calls: Call[] = [];
      expect(createKeyboardInset(window, fakeNamespace(calls))).toBeTruthy();
      expect(calls.length).toBe(1);
      expect(calls[0]?.[0]).toBe('new');
      expect(calls[0]?.[1]).toBe(window);
    });

    await it('follows the chat on screen, releasing the old composer first', async () => {
      const calls: Call[] = [];
      const inset = createKeyboardInset(window, fakeNamespace(calls));
      inset?.follow(targets('first'));
      inset?.follow(targets('second'));
      expect(trace(calls)).toBe(
        'bottom:null scroller:first-transcript bottom:first-composer ' +
          'bottom:null scroller:second-transcript bottom:second-composer',
      );
    });

    await it('lets go of both on a page of the window, and ignores a repeat', async () => {
      const calls: Call[] = [];
      const inset = createKeyboardInset(window, fakeNamespace(calls));
      const chat = targets('chat');
      inset?.follow(chat);
      inset?.follow(chat);
      expect(calls.length).toBe(4);
      inset?.follow(null);
      inset?.follow(null);
      expect(trace(calls.slice(3))).toBe('bottom:null scroller:null bottom:null');
    });
  });
};
