/**
 * The formulas of sliders (ADR 0065): numbers, names, `+ - * /`, parentheses, `min`, `max` and `round`.
 *
 * **Read into a tree and walked, never handed to `eval` or `Function`**: an agent wrote it. There is no loop, no
 * other call and no way to a property, and a name is only looked up in a `Map`. The size is limited, so the depth of
 * the tree is too, and it always ends.
 */

export const FORMULA_MAX = 200;
const PARTS_MAX = 50;

const FUNCTIONS = {
  min: (...of: number[]) => Math.min(...of),
  max: (...of: number[]) => Math.max(...of),
  round: (of: number) => Math.round(of),
} as const;
type FunctionName = keyof typeof FUNCTIONS;
const isFunction = (name: string): name is FunctionName => Object.hasOwn(FUNCTIONS, name);

export type Expression =
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'negative'; readonly of: Expression }
  | {
      readonly kind: 'operation';
      readonly sign: string;
      readonly left: Expression;
      readonly right: Expression;
    }
  | { readonly kind: 'call'; readonly name: FunctionName; readonly of: readonly Expression[] };

/** What can be the name of a slider or a result. */
export const isFormulaName = (name: string): boolean =>
  /^[A-Za-z][A-Za-z0-9_]{0,29}$/.test(name) && !isFunction(name);

class FormulaError extends Error {}

interface Token {
  readonly text: string;
  readonly at: number;
}

function tokensOf(formula: string): Token[] {
  const tokens: Token[] = [];
  const next = /\s*(\d+(?:\.\d+)?(?![\w.])|[A-Za-z]\w*|[-+*/(),])/y;
  const end = formula.trimEnd().length;
  while (next.lastIndex < end) {
    const from = next.lastIndex;
    const found = next.exec(formula);
    if (found === null)
      throw new FormulaError(`cannot be read from "${formula.slice(from).trim().slice(0, 20)}" on`);
    tokens.push({ text: found[1]!, at: from });
    if (tokens.length > PARTS_MAX) throw new FormulaError(`has more than ${PARTS_MAX} parts`);
  }
  return tokens;
}

/** Reads one formula by descent: a sum of products of signed values. */
class Reader {
  readonly #tokens: readonly Token[];
  readonly #names: ReadonlySet<string>;
  #at = 0;

  constructor(formula: string, names: ReadonlySet<string>) {
    this.#tokens = tokensOf(formula);
    this.#names = names;
  }

  whole(): Expression {
    const read = this.#sum();
    if (this.#at < this.#tokens.length) throw this.#unexpected();
    return read;
  }

  #sum(): Expression {
    let left = this.#product();
    for (let sign = this.#take('+', '-'); sign; sign = this.#take('+', '-'))
      left = { kind: 'operation', sign, left, right: this.#product() };
    return left;
  }

  #product(): Expression {
    let left = this.#signed();
    for (let sign = this.#take('*', '/'); sign; sign = this.#take('*', '/'))
      left = { kind: 'operation', sign, left, right: this.#signed() };
    return left;
  }

  #signed(): Expression {
    return this.#take('-') ? { kind: 'negative', of: this.#signed() } : this.#value();
  }

  #value(): Expression {
    const text = this.#tokens[this.#at]?.text ?? '';
    if (/^\d/.test(text)) {
      this.#at += 1;
      return { kind: 'number', value: Number(text) };
    }
    if (isFunction(text)) {
      this.#at += 1;
      return this.#call(text);
    }
    if (/^[A-Za-z]/.test(text)) {
      if (!this.#names.has(text))
        throw new FormulaError(
          `does not know "${text}": there are ${[...this.#names, ...Object.keys(FUNCTIONS)].join(', ')}`,
        );
      this.#at += 1;
      return { kind: 'name', name: text };
    }
    if (!this.#take('(')) throw this.#unexpected();
    const inside = this.#sum();
    this.#need(')');
    return inside;
  }

  #call(name: FunctionName): Expression {
    this.#need('(');
    const of = [this.#sum()];
    while (this.#take(',')) of.push(this.#sum());
    this.#need(')');
    if (name === 'round' && of.length > 1) throw new FormulaError('gives "round" more than one value');
    return { kind: 'call', name, of };
  }

  #take(...texts: readonly string[]): string | null {
    const text = this.#tokens[this.#at]?.text;
    if (text === undefined || !texts.includes(text)) return null;
    this.#at += 1;
    return text;
  }

  #need(text: string): void {
    if (!this.#take(text)) throw this.#unexpected(` where "${text}" should be`);
  }

  #unexpected(where = ''): FormulaError {
    const token = this.#tokens[this.#at];
    return new FormulaError(token ? `has an unexpected "${token.text}"${where}` : `ends too early`);
  }
}

/** `formula` as a tree, or what is wrong with it, for the agent. It may use `names` and nothing else. */
export function readFormula(
  formula: string,
  names: ReadonlySet<string>,
): { readonly expression: Expression } | { readonly problem: string } {
  if (formula.length > FORMULA_MAX) return { problem: `has more than ${FORMULA_MAX} characters` };
  try {
    return { expression: new Reader(formula, names).whole() };
  } catch (error) {
    if (error instanceof FormulaError) return { problem: error.message };
    throw error;
  }
}

/** The result, which may be no finite number: a division by zero is a result like any other. */
export function calculate(expression: Expression, values: ReadonlyMap<string, number>): number {
  switch (expression.kind) {
    case 'number':
      return expression.value;
    case 'name':
      return values.get(expression.name) ?? Number.NaN;
    case 'negative':
      return -calculate(expression.of, values);
    case 'call': {
      const of = expression.of.map((each) => calculate(each, values));
      return (FUNCTIONS[expression.name] as (...of: number[]) => number)(...of);
    }
    case 'operation': {
      const left = calculate(expression.left, values);
      const right = calculate(expression.right, values);
      if (expression.sign === '+') return left + right;
      if (expression.sign === '-') return left - right;
      return expression.sign === '*' ? left * right : left / right;
    }
  }
}
