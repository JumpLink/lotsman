/**
 * `@lotsman/widget`'s `keyboard-inset.ts` — whether Priel's keyboard inset helper is wired, and what it
 * is pointed at. Fakes stand in for the namespace and the helper: the decision is plain data, so it
 * runs on Node as well as on GJS.
 */
import { describe, expect, it } from '@gjsify/unit';

import type Gtk from '@girs/gtk-4.0';
// Past the barrel, which exports the widget and therefore imports `Adw`.
import {
  createKeyboardInset,
  keyboardInsetClass,
  scrollerFor,
  scrollerTypeName,
} from '@lotsman/widget/keyboard-inset';

type Call = readonly [string, unknown];

/** Stand-ins with GJS's `$gtype` chain: a class's GType name, inherited along `extends`. */
class FakeWidget {
  static $gtype = { name: 'GtkWidget' };
  constructor(readonly name: string) {}
}
class FakeScrolledWindow extends FakeWidget {
  static override $gtype = { name: 'GtkScrolledWindow' };
}
class FakeScrollView extends FakeWidget {
  static override $gtype = { name: 'PrielScrollView' };
}

const asWidget = (widget: FakeWidget): Gtk.Widget => widget as unknown as Gtk.Widget;

/**
 * A Priel namespace whose helper's `scroller` takes `scrollerType`: `GtkWidget` since priel#9,
 * `GtkScrolledWindow` before; `null` is a class without `find_property`.
 */
function fakeNamespace(
  calls: Call[],
  scrollerType: string | null = 'GtkWidget',
): { KeyboardInset: unknown; ComposerBar: unknown } {
  class KeyboardInset {
    static find_property(name: string): { value_type: { name: string } } | null {
      return name === 'scroller' && scrollerType ? { value_type: { name: scrollerType } } : null;
    }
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
  if (!scrollerType) Reflect.deleteProperty(KeyboardInset, 'find_property');
  return { KeyboardInset, ComposerBar: class {} };
}

const window = { name: 'window' } as unknown as Gtk.Window;

function targets(name: string, Scroller = FakeScrolledWindow): { bottom: Gtk.Widget; scroller: Gtk.Widget } {
  return {
    bottom: asWidget(new FakeWidget(`${name}-composer`)),
    scroller: asWidget(new Scroller(`${name}-transcript`)),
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

  await describe('scrollerFor', async () => {
    const scrolled = asWidget(new FakeScrolledWindow('scrolled'));
    const view = asWidget(new FakeScrollView('view'));

    await it('reads what the helper takes from its scroller property', async () => {
      const Helper = (ns: object) => keyboardInsetClass(ns)!;
      expect(scrollerTypeName(Helper(fakeNamespace([])))).toBe('GtkWidget');
      expect(scrollerTypeName(Helper(fakeNamespace([], 'GtkScrolledWindow')))).toBe('GtkScrolledWindow');
      expect(scrollerTypeName(Helper(fakeNamespace([], null)))).toBeNull();
    });

    await it("hands Priel's scroll view to a helper that takes any widget", async () => {
      expect(scrollerFor('GtkWidget', view)).toBe(view);
      expect(scrollerFor('GtkWidget', scrolled)).toBe(scrolled);
    });

    await it('hands an older helper a scrolled window and nothing else', async () => {
      expect(scrollerFor('GtkScrolledWindow', scrolled)).toBe(scrolled);
      expect(scrollerFor('GtkScrolledWindow', view)).toBeNull();
      expect(scrollerFor(null, scrolled)).toBe(scrolled);
      expect(scrollerFor(null, view)).toBeNull();
      expect(scrollerFor('GtkWidget', null)).toBeNull();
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

    await it("anchors Priel's scroll view on a helper that takes it", async () => {
      const calls: Call[] = [];
      createKeyboardInset(window, fakeNamespace(calls))?.follow(targets('touch', FakeScrollView));
      expect(trace(calls)).toBe('bottom:null scroller:touch-transcript bottom:touch-composer');
    });

    await it('still moves the composer on an older helper, without the anchor', async () => {
      const calls: Call[] = [];
      createKeyboardInset(window, fakeNamespace(calls, 'GtkScrolledWindow'))?.follow(
        targets('touch', FakeScrollView),
      );
      expect(trace(calls)).toBe('bottom:null scroller:null bottom:touch-composer');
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
