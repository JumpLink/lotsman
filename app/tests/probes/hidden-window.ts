/**
 * What the whole window costs while nobody can see it, on a profile like a phone's: 42 sessions of its own and a
 * paired device with 120 (`hidden-window-peer.ts`). The unmodified `main.ts` runs; `lib/hidden-window-watch.ts`
 * hides it, counts, and ends it. Run it with `scripts/probes/hidden-window.mjs`, which makes the profile.
 *
 * `LOTSMAN_PROBE_HIDE`: `lock` (the screen is locked, and GTK still counts the window as shown), `minimize`
 * (`Gtk.Window:suspended`) or `none`.
 */
import './lib/hidden-window-watch.ts';
import '../../src/frontends/gui/main.ts';
