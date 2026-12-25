/**
 * What this profile's state directory keeps by a session's id, and its end when the session is deleted (ADR
 * 0055). The store's own files are the store's (`SessionStore.remove`); a new file that names sessions gets a
 * line here and in the ADR's table.
 *
 * **Files only.** A process that also holds one of them in memory forgets there as well, or it would write the
 * old state back: `lotsman listen` its turn journal, the window its drafts and its record of unfinished work.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { dropFromTrace } from '@lotsman/core';

import { FileInbox } from './file-inbox.ts';
import { journalFile } from './host-turns.ts';
import { interruptedFile, legacyMarkerFile } from './interrupted.ts';
import { MAIN_PIN_FILE } from './main-session.ts';
import { writePrivateFile } from './private-file.ts';
import { lastOpenFile, resumeFile } from './self-control.ts';
import { sessionFolders } from './session-tmp.ts';
import { unsentFile } from './unsent-store.ts';

type Json = Record<string, unknown>;
type Gone = ReadonlySet<string>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const named = (value: unknown, gone: Gone): boolean => typeof value === 'string' && gone.has(value);

/** A list without the entries that belong to a gone session. */
const without = (value: unknown, belongs: (entry: unknown) => boolean): unknown =>
  Array.isArray(value) ? value.filter((entry) => !belongs(entry)) : value;
/** An object without the keys that are gone sessions. */
const withoutKeys = (value: unknown, gone: Gone): unknown =>
  isObject(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => !gone.has(key))) : value;
const by =
  (field: string, gone: Gone) =>
  (entry: unknown): boolean =>
    isObject(entry) && named(entry[field], gone);

/** `value` with every `session` or `sessionId` that is gone set to `null`, at any depth. */
function unnamed(value: unknown, gone: Gone): unknown {
  if (Array.isArray(value)) return value.map((entry) => unnamed(entry, gone));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, one]) => [
      key,
      (key === 'session' || key === 'sessionId') && named(one, gone) ? null : unnamed(one, gone),
    ]),
  );
}

/** One file: what is left of it, `undefined` for nothing. */
type Cleaner = (value: unknown, gone: Gone) => unknown;

/** The file is about one session, and goes with it. */
const ofOne: Cleaner = (value, gone) =>
  isObject(value) && named(value['sessionId'], gone) ? undefined : value;

const interrupted: Cleaner = (value, gone) =>
  isObject(value)
    ? {
        ...value,
        ...(named(value['open'], gone) ? { open: null } : {}),
        sessions: without(value['sessions'], by('id', gone)),
        ...('lost' in value ? { lost: without(value['lost'], by('id', gone)) } : {}),
        awaited: without(value['awaited'], (id) => named(id, gone)),
        ...('autoHolders' in value
          ? { autoHolders: without(value['autoHolders'], (id) => named(id, gone)) }
          : {}),
        notices: withoutKeys(value['notices'], gone),
      }
    : value;

const mainPins: Cleaner = (value, gone) =>
  isObject(value) && isObject(value['sessions'])
    ? {
        ...value,
        sessions: Object.fromEntries(Object.entries(value['sessions']).filter(([, id]) => !named(id, gone))),
      }
    : value;

const filesOf = (stateDir: string): readonly (readonly [string, Cleaner])[] => [
  [unsentFile(stateDir), withoutKeys],
  [journalFile(stateDir), withoutKeys],
  [interruptedFile(stateDir), interrupted],
  [legacyMarkerFile(stateDir), ofOne],
  [resumeFile(stateDir), ofOne],
  [lastOpenFile(stateDir), ofOne],
  [join(stateDir, MAIN_PIN_FILE), mainPins],
  // The question quotes the session, so it goes whole, with its answer.
  [join(stateDir, 'questions.json'), (value, gone) => without(value, by('sessionId', gone))],
  // How a task or a search went is not the session's; only which session it was.
  [join(stateDir, 'runs.json'), unnamed],
  [join(stateDir, 'memory-incidents.json'), unnamed],
  [join(stateDir, 'memory-searches.json'), unnamed],
];

/** Take `ids` out of everything here. Returns the files that could not be changed; never throws. */
export function forgetSessions(stateDir: string, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const gone = new Set(ids);
  const left: string[] = [];
  for (const [file, clean] of filesOf(stateDir)) {
    if (!existsSync(file)) continue;
    try {
      const text = readFileSync(file, 'utf8');
      if (!ids.some((id) => text.includes(JSON.stringify(id)))) continue;
      const rest = clean(JSON.parse(text), gone);
      if (rest === undefined) rmSync(file, { force: true });
      else writePrivateFile(file, `${JSON.stringify(rest)}\n`, 'forget');
    } catch {
      left.push(file);
    }
  }
  try {
    new FileInbox(join(stateDir, 'devices', 'inbox')).dropFor(gone);
  } catch {
    left.push(join(stateDir, 'devices', 'inbox'));
  }
  // Only the names: the folders go by the rule for all of them, a day later.
  left.push(...(sessionFolders(stateDir, () => undefined)?.forget(gone) ?? []));
  return [...left, ...dropFromTrace(stateDir, ids)];
}
