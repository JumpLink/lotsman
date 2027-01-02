/**
 * Reads a value of unknown shape and collects everything that is wrong with it, each with its path. The
 * problems are for the agent that wrote the value, so they come all at once and in words it can act on.
 */

type Fields = Readonly<Record<string, unknown>>;

/** A long list of the same mistake helps nobody. */
const PROBLEMS_MAX = 12;

/**
 * One line without what a label cannot show: control characters, halves of a character, and marks nobody sees, which
 * turn the words around or hide some. Kept are the joiners that emoji and some scripts need, and marks of direction.
 */
export const oneLine = (text: string): string =>
  text
    .replace(/\p{Cs}/gu, '')
    .replace(/(?![\u200c-\u200f])\p{Cf}/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim();

/** The same for text of several lines. */
const manyLines = (text: string): string =>
  text
    .replace(/\p{Cs}/gu, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '')
    .replace(/^\s*\n|\s+$/g, '');

export class Checker {
  readonly problems: string[] = [];

  problem(path: string, what: string): void {
    if (this.problems.length === PROBLEMS_MAX) this.problems.push('and more');
    if (this.problems.length < PROBLEMS_MAX) this.problems.push(path === '' ? what : `${path}: ${what}`);
  }

  /** An object with `known` fields and no others, or `null`. */
  fields(value: unknown, path: string, known: readonly string[]): Fields | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.problem(path, 'must be an object');
      return null;
    }
    // Named one by one, but never with a text of any length.
    for (const key of Object.keys(value))
      if (!known.includes(key)) this.problem(path, `unknown field "${key.slice(0, 40)}"`);
    return value as Fields;
  }

  /** The items of a list of 1 to `max`, each read by `read`. */
  list<T>(value: unknown, path: string, max: number, read: (item: unknown, path: string) => T): T[] {
    if (!Array.isArray(value) || value.length === 0) {
      this.problem(path, 'must be a list with something in it');
      return [];
    }
    if (value.length > max) {
      this.problem(path, `has ${value.length} entries, at most ${max} are possible`);
      return [];
    }
    return value.map((item, index) => read(item, `${path}[${index}]`));
  }

  /** One line of text. */
  line(value: unknown, path: string, max: number): string {
    return this.#filled(value, path, max, oneLine);
  }

  /** Text of any number of lines. */
  text(value: unknown, path: string, max: number): string {
    return this.#filled(value, path, max, manyLines);
  }

  #filled(value: unknown, path: string, max: number, clean: (text: string) => string): string {
    if (typeof value !== 'string') {
      this.problem(path, 'must be text');
      return '';
    }
    if (value.length > max) {
      this.problem(path, `has ${value.length} characters, at most ${max} are possible`);
      return '';
    }
    const text = clean(value);
    if (text === '') this.problem(path, 'must not be empty');
    return text;
  }

  number(value: unknown, path: string): number {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    this.problem(path, 'must be a number');
    return 0;
  }
}
