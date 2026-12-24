import type { SessionService } from '@lotsman/core';

/** How long a session does nothing, with nobody watching, before its agent ends. Long enough to look elsewhere. */
export const REST_AFTER_MS = 10 * 60_000;
const LOOK_EVERY_MS = 60_000;

/** End the agents of hidden idle sessions from now on (ADR 0015), for the process that hosts them. */
export function restUnwatchedAgents(
  service: Pick<SessionService, 'restUnwatched'>,
  log: (line: string) => void,
): { close(): void } {
  const timer = setInterval(() => {
    service.restUnwatched(REST_AFTER_MS).then(
      (ended) => {
        if (ended > 0) log(`ended ${ended} idle agent(s) nobody watched`);
      },
      (error: unknown) =>
        log(`ending an idle agent: ${error instanceof Error ? error.message : String(error)}`),
    );
  }, LOOK_EVERY_MS);
  return { close: () => clearInterval(timer) };
}
