// The viewer in its box, for real: bubblewrap, a scope and WebKitGTK, on whatever Wayland display is set. It needs all
// of them and has no way to be skipped: what is missing fails the first test, and with it the run.
import { run } from '@gjsify/unit';

import box from './box/box.test.ts';
import overWindow from './box/over-window.test.ts';
import smallScreen from './box/small-screen.test.ts';

run({ box, overWindow, smallScreen }, { timeout: 120_000, testTimeout: 40_000 });
