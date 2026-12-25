/**
 * The banner and the page of an overloaded processor (ADR 0063) in the real window at 360 px, with the staged numbers
 * of `LOTSMAN_APP_PROCESSOR`. No load, and nothing starts. The unmodified `main.ts` runs, on the throwaway profile
 * of `window-memory.mjs`:
 *
 *   ../node_modules/.bin/gjsify build tests/probes/processor-page.ts --app gjs --profile development --outfile dist/processor-page.gjs.mjs
 *   LOTSMAN_PROBE_SESSIONS=4 LOTSMAN_PROBE_LONG=1 LOTSMAN_PROBE_LONG_KB=4 LOTSMAN_APP_PROCESSOR=session \
 *     LOTSMAN_PROBE_SHOT=<prefix> node ../scripts/probes/window-memory.mjs <werkstatt>/scripts/headless-run dist/processor-page.gjs.mjs
 *
 * Checks that the banner shows its whole text, that *Details* opens the page, and that it is as wide as the window.
 */
import './lib/processor-page-watch.ts';
import '../../src/frontends/gui/main.ts';
