/** `core/highlight.ts`: code as Pango markup. What it must never do is lose a character or a bracket. */
import { describe, expect, it } from '@gjsify/unit';

import {
  CODE_COLOURS,
  codeLanguage,
  escapeMarkup,
  HIGHLIGHT_MAX_CHARS,
  highlightMarkup,
} from '@lotsman/core';

const SAMPLES: Record<string, string> = {
  bash: `cd ~/x && for f in *.ts; do echo "a & b < $f" 2>&1 | sed 's/<b>/"/'; done # note\ncat <<'E'\nif 1 < 2: print("</span>")\nE`,
  ts: 'const a: Array<string> = [`x ${1 < 2 ? \'&amp;\' : "<span class=\\"hljs-x\\">"} y`]; // <b>',
  json: '{"a": [1, true, null], "b<": "&lt; \\" >"}',
  py: 'def f(x: int) -> str:\n    """doc <a>"""\n    return f"{x!r} & {x < 3}"',
  html: '<!-- c --><a href="x?a=1&b=2" class=\'y\'>1 &lt; 2</a><script>let a = 1 < 2 && 3</script>',
  diff: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old <x>\n+new & y',
  md: '# T\n\n`a<b>` **b** [l](https://x.y/?a&b)\n\n    code',
  yaml: "a: &x 'b'\nc: *x # d",
  css: 'a > b { color: #fff; } /* <x> */',
};
const plain = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');

/** Contrast of two `#rrggbb` colours, as WCAG has it. */
const contrast = (a: string, b: string): number => {
  const light = (hex: string): number => {
    const [red, green, blue] = [1, 3, 5].map((at) => {
      const part = parseInt(hex.slice(at, at + 2), 16) / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };
  const [one, two] = [light(a), light(b)];
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
};

export default async () => {
  await describe('highlightMarkup', async () => {
    await it('keeps every character and colours something, in each language', async () => {
      for (const [language, code] of Object.entries(SAMPLES)) {
        const markup = highlightMarkup(code, language, false);
        expect(plain(markup)).toBe(code);
        expect(markup).toContain('<span foreground=');
      }
    });

    await it('writes only its own spans, each closed, whatever the code holds', async () => {
      const colours = Object.values(CODE_COLOURS.dark);
      for (const code of Object.values(SAMPLES))
        for (const language of Object.keys(SAMPLES)) {
          const markup = highlightMarkup(code, language, true);
          let open = 0;
          for (const [tag] of markup.matchAll(/<[^>]*>/g)) {
            open += tag === '</span>' ? -1 : 1;
            expect(open >= 0).toBe(true);
            const colour = /^<span foreground="(#[0-9a-f]{6})">$/.exec(tag)?.[1];
            expect(tag === '</span>' || tag === '<span>' || colours.includes(colour ?? '')).toBe(true);
          }
          expect(open).toBe(0);
          expect(plain(markup)).toBe(code);
        }
    });

    await it('leaves a language it does not know plain and escaped', async () => {
      for (const language of ['', 'blueprint', 'constructor', '__proto__'])
        expect(highlightMarkup('if a < b && c', language, false)).toBe('if a &lt; b &amp;&amp; c');
      expect(codeLanguage('constructor')).toBe(null);
    });

    await it('knows the names agents write behind a fence', async () => {
      expect(['sh', 'TSX', 'yml', 'patch', 'py'].map(codeLanguage).join()).toBe(
        'bash,typescript,yaml,diff,python',
      );
    });

    await it('does not hold up a frame for very long code', async () => {
      const long = 'echo "<a>"\n'.repeat(HIGHLIGHT_MAX_CHARS / 10);
      expect(highlightMarkup(long, 'bash', false)).toBe(escapeMarkup(long));
    });

    await it('has colours that can be read in a light and a dark window', async () => {
      for (const [scheme, ground] of [
        ['light', '#ffffff'],
        ['dark', '#1d1d20'],
      ] as const)
        for (const colour of Object.values(CODE_COLOURS[scheme]))
          expect(contrast(colour, ground)).toBeGreaterThan(4.5);
    });
  });
};
