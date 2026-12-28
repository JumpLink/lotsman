/**
 * What typing and a new width cost the whole window with a long chat open. The unmodified `main.ts` runs;
 * `lib/window-typing-watch.ts` works it. Run it like `window-memory.ts`, with lines about finished scripts:
 *
 * ```sh
 * cd app
 * ../node_modules/.bin/gjsify build tests/probes/window-typing.ts --app gjs --profile development --outfile dist/window-typing.gjs.mjs
 * LOTSMAN_PROBE_SESSIONS=20 LOTSMAN_PROBE_LONG=2 LOTSMAN_PROBE_LONG_KB=300 LOTSMAN_PROBE_NOTES=40 \
 *   node ../scripts/probes/window-memory.mjs <werkstatt>/scripts/headless-run dist/window-typing.gjs.mjs
 * ```
 */
import './lib/window-typing-watch.ts';
import '../../src/frontends/gui/main.ts';
