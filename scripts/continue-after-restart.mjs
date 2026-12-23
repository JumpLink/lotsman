#!/usr/bin/env node
/**
 * Name the sessions the next start of Lotsman goes on with, for a running copy too old to record them
 * itself (before ADR 0045). Run it once, right before that copy is quit or restarted.
 *
 *   node scripts/continue-after-restart.mjs --name lotsman <session-id> [<session-id> …]
 *
 *   --name lotsman | lotsman-devel   which build's data: the installed profile or the development one
 *   --state-dir DIR, --sessions-file FILE   the two paths themselves, instead of --name
 *   --ran-auto   those sessions ran in Auto: the window asks once whether they may again
 *   --dry-run    check the ids and write nothing
 *
 * It writes `interrupted.json` (0600) into the state directory: ids and times, nothing else. An id that is
 * not a session here is refused, and nothing is written then. The first id is opened, the others follow.
 *
 * It only ever READS the sessions, and by hand: opening the store would move an old `sessions.json` to
 * the new layout (ADR 0042) under a running copy that cannot read it.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { seedInterrupted } from '../app/src/core/interrupted.ts';

const fail = (message) => {
  console.error(`continue-after-restart: ${message}`);
  process.exit(1);
};

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      'state-dir': { type: 'string' },
      'sessions-file': { type: 'string' },
      'ran-auto': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (error) {
  fail(error.message);
}
const { values, positionals: ids } = args;
if (values.help) {
  const source = readFileSync(new URL(import.meta.url), 'utf8');
  console.log(source.slice(source.indexOf('/**') + 4, source.indexOf(' */')).replaceAll(/^ \* ?/gm, ''));
  process.exit(0);
}

/** Never guessed: the wrong profile would be a record nobody reads, or one the other build acts on. */
const { name } = values;
if (name !== undefined && name !== 'lotsman' && name !== 'lotsman-devel')
  fail('--name is lotsman or lotsman-devel');
const under = (variable, fallback) => {
  const base = process.env[variable]?.startsWith('/') ? process.env[variable] : join(homedir(), fallback);
  return join(base, name);
};
const stateDir = values['state-dir'] ?? (name ? under('XDG_STATE_HOME', '.local/state') : null);
const sessionsFile =
  values['sessions-file'] ?? (name ? join(under('XDG_DATA_HOME', '.local/share'), 'sessions.json') : null);
if (!stateDir || !sessionsFile) fail('say which Lotsman: --name, or --state-dir and --sessions-file');

/** Id to whether it moved to another device, from either layout of the store. */
function readSessions(file) {
  const known = new Map();
  const add = (record) => {
    if (typeof record?.id === 'string') known.set(record.id, record.movedTo !== undefined);
  };
  const marker = JSON.parse(readFileSync(file, 'utf8'));
  if (Array.isArray(marker.sessions)) {
    for (const record of marker.sessions) add(record);
    return known;
  }
  const dir = join(dirname(file), `${basename(file).replace(/\.json$/, '')}.d`);
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.json') || entry.startsWith('.')) continue;
    try {
      add(JSON.parse(readFileSync(join(dir, entry), 'utf8')));
    } catch {
      // A damaged record is a session nobody can continue: an id in it is refused as unknown.
    }
  }
  return known;
}

try {
  const sessions = readSessions(sessionsFile);
  const known = (id) => (!sessions.has(id) ? 'unknown' : sessions.get(id) ? 'moved' : 'here');
  const count = seedInterrupted(stateDir, ids, known, {
    ranAuto: values['ran-auto'] ? ids : [],
    dryRun: values['dry-run'],
  });
  console.log(
    values['dry-run']
      ? `${count} session(s) would be continued by the next start.`
      : `${count} session(s) will be continued by the next start.`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
