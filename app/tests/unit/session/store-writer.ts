import { createSessionStore, withUserTitle } from '@lotsman/session';

/** Set on a second copy of the test bundle: it writes the store named here instead of running the suites. */
export const STORE_WRITER_ENV = 'LOTSMAN_TEST_STORE_WRITER';
export const WRITES_PER_PROCESS = 40;

/** Count up in the record, one read-modify-write at a time: a write lost to another process is a missing count. */
export function writeAsSecondProcess(file: string): void {
  const store = createSessionStore(file);
  for (let i = 0; i < WRITES_PER_PROCESS; i++) {
    store.update('a', (record) => withUserTitle(record, String(Number(record.userTitle ?? 0) + 1)));
  }
}
