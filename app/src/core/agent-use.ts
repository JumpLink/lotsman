/** Tells every Lotsman of this person which agents work in this process (ADR 0054). */

import { liveAgentGroups, onAgentStart, setAgentStartGate, type SessionOfGroup } from '@lotsman/core';

import { AgentUse, sharedUpdatesDir, UpdateLock } from './update-lock.ts';

const LOOK_MS = 5000;

let current: { close(): void } | null = null;

/**
 * From now on, for the life of the process. An agent counts as working unless `sessions` says that its chat
 * rests: a start, a probe and a command's one turn are work too. Also makes an agent's start wait while its
 * program is being replaced. A later call replaces the one before: the entry point starts it for every command,
 * `lotsman listen` again with its sessions.
 */
export function shareAgentUse(
  sessions: () => readonly SessionOfGroup[] = () => [],
  dir: string = sharedUpdatesDir(),
): { close(): void } {
  current?.close();
  const use = new AgentUse({ dir });
  const look = (): void => {
    const idle = new Set(sessions().flatMap(({ group, idle: rests }) => (rests ? [group] : [])));
    const working = liveAgentGroups().filter(({ id }) => !idle.has(id));
    use.say([...new Set(working.map(({ name }) => name))].sort());
  };
  const unhook = onAgentStart(look);
  const timer = setInterval(look, LOOK_MS);
  // A command that has ended must not be kept up by this.
  (timer as { unref?: () => void }).unref?.();
  const lock = new UpdateLock({ dir });
  setAgentStartGate((agentId) => lock.startGate(agentId));
  const mine = {
    close: () => {
      if (current !== mine) return;
      current = null;
      clearInterval(timer);
      unhook();
      setAgentStartGate(null);
      use.close();
    },
  };
  current = mine;
  return mine;
}
