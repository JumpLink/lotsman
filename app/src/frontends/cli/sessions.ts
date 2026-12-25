/**
 * `lotsman sessions` — lotsman's own records, for one principal.
 *
 * Note what this lists and what it does not: these are *lotsman's* records, not the agent's. The
 * agent has its own history and hands it over on request; this is the local file, which is what a
 * resume needs and what a person wants when asking "what did I open here last week".
 */

import { _, _n, fmt } from '../../i18n.ts';
import type { CommandModule } from 'yargs';

import type { LotsmanPaths } from '@lotsman/core';
import {
  LOCAL_PRINCIPAL,
  archivedIds,
  createSessionStore,
  forPrincipal,
  isAgentChild,
} from '@lotsman/session';
import type { SessionRecord } from '@lotsman/session';

import { err, pickArgv, showSession, showSessionTable } from './output.ts';

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'sessions',
  describe: _('list the sessions Lotsman has recorded'),
  builder: (yargs) =>
    yargs
      .option('all', { type: 'boolean', describe: _('include sessions of other principals') })
      .option('archived', { type: 'boolean', describe: _('list the archived sessions instead') })
      .option('long', { type: 'boolean', describe: _('show the transcript, not one line per session') })
      .option('principal', { type: 'string', describe: _('whose sessions to list') })
      .strict(),
  handler: (argv) => {
    const raw = argv as Record<string, unknown>;
    const store = createSessionStore(paths.sessionsFile);
    const principal = pickArgv<string>(raw, 'principal') ?? LOCAL_PRINCIPAL;
    // `--all` is the only way past the principal filter, and it has to be asked for: the model is
    // "policy per principal, not per session", so a listing that silently mixed them would be a
    // listing nobody asked for.
    const own: SessionRecord[] =
      pickArgv<boolean>(raw, 'all') === true ? store.all() : forPrincipal(store.all(), principal);
    const archived = archivedIds(own);
    const wanted = pickArgv<boolean>(raw, 'archived') === true;
    const records = own.filter(({ id }) => archived.has(id) === wanted);
    if (pickArgv<boolean>(raw, 'long') === true) {
      for (const record of records) showSession(store.get(record.id) ?? record);
    } else {
      showSessionTable(records);
    }
    // One message, and it says which of the two empty cases this is. Printing both (a generic
    // "no sessions yet" from the renderer plus a specific one here) is how an output teaches a
    // person to stop reading it.
    if (own.length > 0) {
      const count = own.filter((record) => archived.has(record.id) && !isAgentChild(record)).length;
      if (wanted && count === 0) err(_('no archived sessions'));
      if (!wanted && count > 0)
        err(
          fmt(_n('{count} archived session (--archived)', '{count} archived sessions (--archived)', count), {
            count,
          }),
        );
    } else {
      err(
        pickArgv<boolean>(raw, 'all') === true
          ? 'Lotsman has no sessions yet — `lotsman start` opens one'
          : `no sessions for principal "${principal}" (try --all)`,
      );
    }
  },
});

export const sessionsCommand = command;
