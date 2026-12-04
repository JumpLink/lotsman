import { describe, expect, it } from '@gjsify/unit';

import { markdownToPango } from '@lotsman/core';

export default async function markdown(): Promise<void> {
  await describe('markdownToPango — an agent answer as safe Pango markup', async () => {
    await it('renders blockquote and bold', async () => {
      const out = markdownToPango('> **MCP server "lotsman" failed to start:** Its tools are unavailable.');
      expect(out).toContain('<b>MCP server "lotsman" failed to start:</b>');
      expect(out).toContain('<i>');
      expect(out.includes('>**')).toBe(false);
    });

    await it('renders italic, inline code, lists and links', async () => {
      expect(markdownToPango('a *b* c')).toBe('a <i>b</i> c');
      expect(markdownToPango('use `x < y`')).toBe('use <tt>x &lt; y</tt>');
      expect(markdownToPango('- one\n- two')).toBe('• one\n• two');
      expect(markdownToPango('[l](https://example.org/a?b=1&c=2)')).toBe(
        '<a href="https://example.org/a?b=1&amp;c=2">l</a>',
      );
    });

    await it('renders a fenced block as code, escaped', async () => {
      expect(markdownToPango('```\nlet a = b < c && d;\n```')).toBe(
        '<tt>let a = b &lt; c &amp;&amp; d;</tt>',
      );
    });

    await it('escapes agent markup and refuses a non-http link', async () => {
      expect(markdownToPango('Array<T> & <b>x</b>')).toBe('Array&lt;T&gt; &amp; &lt;b&gt;x&lt;/b&gt;');
      expect(markdownToPango('[x](javascript:alert(1))')).toBe('[x](javascript:alert(1))');
    });

    await it('leaves an unclosed marker literal', async () => {
      expect(markdownToPango('a **b')).toBe('a **b');
    });
  });
}
