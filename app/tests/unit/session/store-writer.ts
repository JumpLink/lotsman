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

// **Here, at import, not in the entry point.** The lock test starts its own bundle again. An entry that
// did not know it was a writer would run the suites, start three more copies, and those three more each:
// a one-suite bundle did that and took the machine down (2026-12-23). Whatever imports the test gets this.
const writeTo = process.env[STORE_WRITER_ENV];
if (writeTo) {
  // A spawned copy, not a test run.
  writeAsSecondProcess(writeTo);
  process.exit(0);
}
