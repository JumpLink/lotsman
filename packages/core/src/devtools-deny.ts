import { DEVTOOLS_INSTANCE_ENV, resolveBusAddress } from '@gjsify/devtools-protocol';

/**
 * Keeps the agents a window starts away from that window's devtools plane.
 *
 * The window shows the dialog where a person approves an agent's tool calls. An agent that could
 * reach that window through `gjsify debug` / `@gjsify/devtools-mcp` could press "Allow" on its own
 * request (ADR 0014, issue #151). The bridge refuses every bus name listed in
 * `GJSIFY_DEVTOOLS_DENY` (gjsify ADR 0154), and an agent inherits the variable from the window, so
 * the window lists its OWN name there before it starts anyone.
 *
 * The name is resolved the way the bridge resolves it, instance label included: another instance
 * of the same app (a dev build the agent is meant to test) stays reachable.
 */

/** The variable gjsify's devtools bridge reads; a literal until gjsify exports `DEVTOOLS_DENY_ENV`. */
export const DEVTOOLS_DENY_ENV = 'GJSIFY_DEVTOOLS_DENY';

/** The bus name this process's devtools plane would answer on, for the app id `appId`. */
export function ownDevtoolsBusName(env: Record<string, string | undefined>, appId: string): string {
  return resolveBusAddress(appId, env[DEVTOOLS_INSTANCE_ENV]?.trim() || undefined).busName;
}

/**
 * `GJSIFY_DEVTOOLS_DENY` with this process's own bus name added. Names already listed are kept, so
 * a window started by another host does not lift that host's denial.
 */
export function devtoolsDenyValue(env: Record<string, string | undefined>, appId: string): string {
  const listed = (env[DEVTOOLS_DENY_ENV] ?? '').split(/[\s,]+/).filter(Boolean);
  const own = ownDevtoolsBusName(env, appId);
  return (listed.includes(own) ? listed : [...listed, own]).join(',');
}
