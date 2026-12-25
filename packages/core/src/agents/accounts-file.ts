/**
 * The person's further accounts (ADR 0056), as they set them up in Lotsman, for another app that embeds the
 * chat: names and folders, so its picker offers the same logins. **Only that one key is taken**, nothing is
 * written, and a file that is not there, not readable (another sandbox) or not right means "no accounts".
 */

import { readFileSync } from 'node:fs';

import { parseAgentAccounts, type AgentAccounts } from './accounts.ts';

export function accountsFromSettings(settingsFile: string): AgentAccounts | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(settingsFile, 'utf8'));
    if (typeof raw !== 'object' || raw === null) return undefined;
    const accounts = parseAgentAccounts((raw as { agentAccounts?: unknown }).agentAccounts);
    return accounts === null || typeof accounts === 'string' ? undefined : accounts;
  } catch {
    return undefined;
  }
}
