/**
 * What the whole window keeps in memory: after the start, after opening the same chat again and again, after
 * others, after several streamed at once. The unmodified `main.ts` runs; `lib/window-memory-watch.ts` works it.
 * Run it with `scripts/probes/window-memory.mjs`, which makes the profile.
 */
import './lib/window-memory-watch.ts';
import '../../src/frontends/gui/main.ts';
