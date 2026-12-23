/**
 * What a new account of an agent is called and where it lives (ADR 0056), before the settings hold it. Pure:
 * whether a folder is there and what is in it is the app's to look up.
 */

import { _, fmt } from '../i18n.ts';
import { CLAUDE_COMMAND } from './claude.ts';
import { FIRST_ACCOUNT, MAX_ACCOUNT_NAME, type AgentAccount, type AgentAccounts } from './accounts.ts';

const SLUG_MAX = 24;

/** `name` as part of a file name and as an id: small letters, digits and dashes. */
export function accountSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, '');
  return slug === '' || slug === FIRST_ACCOUNT ? 'account' : slug;
}

/** The folder a new account gets when the person names none: beside the agent's own. */
export const folderForAccount = (name: string): string => `~/.claude-${accountSlug(name)}`;

/**
 * An id nothing else has. `taken` also names the accounts that sessions are on and the settings no longer
 * have: with one of those ids a new account would get conversations that belong to another login.
 */
export function newAccountId(name: string, taken: ReadonlySet<string>): string {
  const slug = accountSlug(name);
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? slug : `${slug}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** Why an account cannot be called `name`, or `null`. `except` is the one being renamed. */
export function accountNameProblem(
  name: string,
  accounts: readonly AgentAccount[],
  except?: string,
): string | null {
  const wanted = name.trim();
  if (wanted === '') return _('Give the account a name.');
  if (wanted.length > MAX_ACCOUNT_NAME)
    return fmt(_('A name has at most {n} characters.'), { n: String(MAX_ACCOUNT_NAME) });
  const same = accounts.some(
    (entry) => entry.id !== except && entry.name.toLowerCase() === wanted.toLowerCase(),
  );
  return same ? fmt(_('There is an account “{name}” already.'), { name: wanted }) : null;
}

/** `accounts` with the list of Claude Code replaced; `undefined` when none is left, so the settings lose the key. */
export function withClaudeAccounts(
  accounts: AgentAccounts | undefined,
  list: readonly AgentAccount[],
): AgentAccounts | undefined {
  const { [CLAUDE_COMMAND.id]: _old, ...rest } = accounts ?? {};
  const next = list.length > 0 ? { ...rest, [CLAUDE_COMMAND.id]: list } : rest;
  return Object.keys(next).length > 0 ? next : undefined;
}
