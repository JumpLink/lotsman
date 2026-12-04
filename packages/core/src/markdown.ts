/**
 * An agent's markdown as Pango markup, with every byte of the agent's text escaped first.
 *
 * **Escape first, then add tags.** Agent text is data: `a < b`, `Array<T>` and a bare `&` are normal
 * in an answer, and Pango refuses a string it cannot parse by rendering nothing. So every character
 * the agent sent goes through `escapeMarkup` before any tag exists, and the only `<` in the result
 * are ones this file wrote. A link's address is the one agent string that lands inside an attribute;
 * it is accepted only for `http(s)` and escaped for attributes.
 *
 * **A small subset, on purpose.** Blockquote, headings, bold, italic, inline code, fenced code,
 * lists and links — what an answer uses. Tables, images and nesting beyond one blockquote level
 * stay literal text rather than half-rendered. A marker that never closes (a chunk still streaming)
 * stays literal too, so the text does not flicker as it arrives.
 *
 * **Never throws and never returns broken markup.** The result is checked for balanced tags and
 * falls back to the plain escaped text if a nesting case slipped through.
 */

export function escapeMarkup(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const escapeAttr = (text: string): string => escapeMarkup(text).replace(/"/g, '&quot;');

/** Placeholders for spans whose content must not be touched by the emphasis rules. */
const HOLD = '\u0000';

function inline(source: string): string {
  const held: string[] = [];
  const hold = (markup: string): string => {
    held.push(markup);
    return `${HOLD}${held.length - 1}${HOLD}`;
  };
  let text = source.replace(/\u0000/g, '');
  text = text.replace(/`([^`\n]+)`/g, (_whole, code: string) => hold(`<tt>${escapeMarkup(code)}</tt>`));
  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_whole, label: string, url: string) =>
    hold(`<a href="${escapeAttr(url)}">${escapeMarkup(label)}</a>`),
  );
  text = escapeMarkup(text);
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>');
  text = text.replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1<i>$2</i>');
  text = text.replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?![\w])/g, '$1<i>$2</i>');
  return text.replace(
    new RegExp(`${HOLD}(\\d+)${HOLD}`, 'g'),
    (_whole, index: string) => held[Number(index)] ?? '',
  );
}

/** Whether every tag this file can write opens and closes in order. */
function balanced(markup: string): boolean {
  const stack: string[] = [];
  for (const match of markup.matchAll(/<(\/?)(b|i|tt|a|span)\b[^>]*>/g)) {
    if (match[1] === '') stack.push(match[2] ?? '');
    else if (stack.pop() !== match[2]) return false;
  }
  return stack.length === 0;
}

export function markdownToPango(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: string[] | null = null;
  for (const line of lines) {
    if (fence !== null) {
      if (/^\s*```/.test(line)) {
        out.push(`<tt>${escapeMarkup(fence.join('\n'))}</tt>`);
        fence = null;
      } else fence.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) {
      fence = [];
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      out.push(`<span alpha="75%">▎ <i>${inline(quote[1] ?? '')}</i></span>`);
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`<b>${inline(heading[1] ?? '')}</b>`);
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      out.push(`${bullet[1] ?? ''}• ${inline(bullet[2] ?? '')}`);
      continue;
    }
    out.push(inline(line));
  }
  // A fence still open (streaming, or never closed) shows what it has so far as code.
  if (fence !== null) out.push(`<tt>${escapeMarkup(fence.join('\n'))}</tt>`);
  const markup = out.join('\n');
  return balanced(markup) ? markup : escapeMarkup(markdown);
}
