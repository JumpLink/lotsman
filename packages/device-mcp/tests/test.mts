// Test entry for @lotsman/device-mcp: GJS only, because the fake phone is a private dbus-daemon with
// GJS mock services. Keep this list in sync when adding a test file.
import { run } from '@gjsify/unit';

import grant from './unit/grant.test.ts';
import tools from './unit/tools.test.ts';

run({ grant, tools });
