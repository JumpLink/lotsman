/** The app's own data: one note per line in a file. The window shows them, the assistant's tools use the same. */
import { appendFileSync, readFileSync } from 'node:fs';

export function readNotes(file: string): string[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line !== '');
  } catch {
    // Nothing was written down yet.
    return [];
  }
}

export function addNote(file: string, text: string): void {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  if (line === '') throw new Error('A note needs a text.');
  appendFileSync(file, `${line}\n`, { mode: 0o600 });
}
