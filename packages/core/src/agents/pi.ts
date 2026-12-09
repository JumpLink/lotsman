/**
 * The Pi launcher.
 *
 * Lotsman starts the person's own `pi-acp` (npm `pi-acp`, MIT), an adapter that spawns the person's own
 * `pi --mode rpc` (npm `@earendil-works/pi-coding-agent`) from PATH, one `pi` process per ACP session.
 * Both are installed by the person and never bundled ([docs/pi.md](../../../../docs/pi.md)).
 *
 * There is no login command here on purpose. Signing in to a model provider is Pi's own flow, in `pi`,
 * in a terminal; lotsman never opens, proxies or stores it. `piSignInHint` is the sentence that replaces
 * a login. `pi-acp` advertises a terminal login method, but its `authenticate` answers at once without
 * checking anything, so lotsman must not treat that call as a login that took.
 */

import { _ } from '../i18n.ts';
import type { AgentCommand } from './stdio.ts';

export const PI_COMMAND: AgentCommand = {
  id: 'pi',
  title: 'Pi (pi-acp)',
  program: 'pi-acp',
  args: [],
};

/** Where to get Pi and its adapter. Shown when `pi-acp` is not on PATH; `pi-acp` needs `pi` on PATH too. */
export const PI_INSTALL_COMMAND = 'npm install --global @earendil-works/pi-coding-agent pi-acp';

/** What `lotsman auth` and the login dialog say instead of running a Pi login. Built per call, so it translates. */
export function piSignInHint(): string {
  return _(
    'Pi signs in through its own flow: run `pi` in a terminal and type `/login`, or set the API key of ' +
      'your provider in its environment. lotsman never handles a Pi login.',
  );
}
