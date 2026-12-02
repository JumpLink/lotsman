/**
 * `frontends/gui/hold-actions.ts` — the two GApplication actions VibeOS's power key activates.
 *
 * `hold` takes `(bb)` = (held, locked): `true` when the key goes down, `false` at key up. `hold-cancel`
 * takes nothing: the hold was given up before key up, stop listening and send nothing. Both are `app.`
 * actions, so `gapplication action eu.jumplink.Lotsman hold '(true, false)'` reaches them over D-Bus
 * activation — including right after the app was launched for the hold.
 *
 * **Registered at startup, before any window exists**, because the shell activates the actions on the
 * same connection as the launch. `HoldGesture` (core) keeps a hold that arrived early and replays it
 * when the window attaches. The actions only forward; what a hold does is `HoldGesture` over push to
 * talk. `locked` is read and logged, never a grant: nothing here approves anything.
 */

import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';

import type { HoldGesture } from '@lotsman/core';

export function installHoldActions(app: Gtk.Application, gesture: HoldGesture): void {
  // Activated by D-Bus alone (the phone locked: the shell launches nothing first) the app starts without
  // the `activate` that builds the window, and a hold would have nothing to record into.
  const ensureWindow = () => {
    if (app.get_windows().length === 0) app.activate();
  };
  const hold = new Gio.SimpleAction({ name: 'hold', parameterType: GLib.VariantType.new('(bb)') });
  hold.connect('activate', (_action, parameter) => {
    if (!parameter) return;
    const [held, locked] = parameter.deepUnpack<[boolean, boolean]>();
    console.log(`lotsman: hold ${held ? 'down' : 'up'}${locked ? ' (phone locked)' : ''}`);
    gesture.hold(held, locked);
    if (held) ensureWindow();
  });
  app.add_action(hold);

  const cancel = new Gio.SimpleAction({ name: 'hold-cancel' });
  cancel.connect('activate', () => {
    console.log('lotsman: hold cancelled');
    gesture.cancel();
  });
  app.add_action(cancel);
}
