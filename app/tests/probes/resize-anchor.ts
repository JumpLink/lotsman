/**
 * Whether the transcript stays anchored at the bottom when the window height changes — an on-screen
 * keyboard opening, or a shell resizing a maximized window (issue #139).
 *
 * Run under a private compositor, never the real desktop:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/resize-anchor.ts --app gjs --outfile /tmp/resize-anchor.gjs.mjs
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/resize-anchor.gjs.mjs
 * ```
 *
 * Exits 1 when a case fails. Cases: shrink (the last message stays above the input), grow (nothing
 * jumps, the end stays in view), and a reader who scrolled up (not moved by either).
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';

import type { TranscriptEntry } from '@lotsman/session';
// Reached past the barrel on purpose: the follow is the view's own, and a host never constructs one.
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const SETTLE_MS = 500;
const TALL = 700;
const SHORT = 320;

function text(kind: 'user' | 'agent', index: number): TranscriptEntry {
  return {
    kind,
    text: `${kind} message ${index}. `.repeat(12),
    at: new Date(2026, 0, 1, 0, 0, index).toISOString(),
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
}

function build(): {
  view: TranscriptView;
  window: Adw.Window;
  adj: Gtk.Adjustment;
} {
  const view = new TranscriptView();
  view.setEntries(Array.from({ length: 14 }, (_unused, i) => text(i % 2 === 0 ? 'user' : 'agent', i)));
  const window = new Adw.Window({
    defaultWidth: 480,
    defaultHeight: TALL,
    content: view.widget,
  });
  window.present();
  return {
    view,
    window,
    adj: (view.widget as Gtk.ScrolledWindow).get_vadjustment(),
  };
}

/** Pixels between the view and the newest end; 0 is exactly anchored. */
function shortfall(adj: Gtk.Adjustment): number {
  return adj.get_upper() - adj.get_page_size() - adj.get_value();
}

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name} — ${detail}`);
  if (!ok) failures += 1;
}

async function main(): Promise<void> {
  {
    const { window, adj } = build();
    await pause(SETTLE_MS);
    check('opens anchored', shortfall(adj) <= 1, `shortfall ${shortfall(adj)}`);
    window.set_default_size(480, SHORT);
    await pause(SETTLE_MS);
    check(
      'shrink keeps the last message visible',
      shortfall(adj) <= 1,
      `shortfall ${shortfall(adj)}, page ${adj.get_page_size()}`,
    );
    window.set_default_size(480, TALL);
    await pause(SETTLE_MS);
    check(
      'grow keeps the end, no jump',
      shortfall(adj) <= 1,
      `shortfall ${shortfall(adj)}, page ${adj.get_page_size()}`,
    );
    window.set_default_size(480, SHORT);
    await pause(SETTLE_MS);
    check('a second shrink still follows', shortfall(adj) <= 1, `shortfall ${shortfall(adj)}`);
    window.destroy();
  }
  {
    const { window, adj } = build();
    await pause(SETTLE_MS);
    adj.set_value(0);
    await pause(200);
    window.set_default_size(480, SHORT);
    await pause(SETTLE_MS);
    check('a reader who scrolled up is kept on shrink', adj.get_value() === 0, `value ${adj.get_value()}`);
    window.set_default_size(480, TALL);
    await pause(SETTLE_MS);
    check('a reader who scrolled up is kept on grow', adj.get_value() === 0, `value ${adj.get_value()}`);
    window.destroy();
  }
  {
    const { window, adj } = build();
    await pause(SETTLE_MS);
    adj.set_value(adj.get_upper() - adj.get_page_size() - 10);
    await pause(200);
    window.set_default_size(480, SHORT);
    await pause(SETTLE_MS);
    check('a reader near the end counts as at the end', shortfall(adj) <= 1, `shortfall ${shortfall(adj)}`);
    window.destroy();
  }
  print(failures === 0 ? '\nall cases passed' : `\n${failures} case(s) failed`);
  loop.quit();
}

main().catch((error) => {
  print(`FAILED: ${error}`);
  failures += 1;
  loop.quit();
});
loop.run();
imports.system.exit(failures === 0 ? 0 : 1);
