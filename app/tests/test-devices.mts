// Two devices as two processes (`gjsify run test:devices`): the one that keeps a page is this bundle started again.
import './support/run-folder.ts';

import { run } from '@gjsify/unit';

import { serveOrigin } from './support/page-origin.ts';
import remotePage from './unit/listen/remote-page.test.ts';

const origin = process.env['LOTSMAN_TEST_ORIGIN'];
if (origin === undefined) run({ remotePage }, { testTimeout: 60_000 });
else await serveOrigin(origin);
