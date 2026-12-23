/**
 * A question that waits for the person, in one line: what a record of unfinished work keeps of it (ADR
 * 0045). Enough to recognise it by, never enough to answer it from.
 */
export const QUESTION_LINE = 200;

export function questionLine(parts: readonly string[]): string {
  const said: string[] = [];
  for (const part of parts.map((text) => text.replace(/\s+/gu, ' ').trim()))
    // A tool often names its file already, and the place then repeats it with a line number.
    if (part !== '' && !said.some((before) => before.includes(part.replace(/:\d+$/u, '')))) said.push(part);
  const line = said.join(' · ');
  return line.length > QUESTION_LINE ? `${line.slice(0, QUESTION_LINE - 1).trimEnd()}…` : line;
}
