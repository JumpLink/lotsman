import { readFileSync } from 'node:fs';

import {
  currentSandboxFacts,
  envKnob,
  isSandboxed,
  memTotalFrom,
  sessionLimits,
  setSessionScopes,
  type ScopeSettings,
} from '@lotsman/core';

/** One slice for the window, `listen` and the development copy: the limit is the device's, not a build's. */
const SLICE = 'app-lotsman.slice';

/** The limits for this device, or `null` where agents run without: off by knob, in a Flatpak, off Linux. */
export function sessionScopeSettings(env: NodeJS.ProcessEnv = process.env): ScopeSettings | null {
  const knob = envKnob(env, 'SESSION_LIMITS')?.toLowerCase();
  if (knob === '0' || knob === 'false') return null;
  if (process.platform !== 'linux' || isSandboxed(currentSandboxFacts())) return null;
  try {
    const total = memTotalFrom(readFileSync('/proc/meminfo', 'utf8'));
    return total === null ? null : { slice: SLICE, limits: sessionLimits(total) };
  } catch {
    return null;
  }
}

/** Give every agent this process starts a group of its own with a memory limit (ADR 0047). */
export function installSessionScopes(): void {
  setSessionScopes(sessionScopeSettings());
}
