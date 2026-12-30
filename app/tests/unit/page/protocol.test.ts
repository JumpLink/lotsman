/** What goes between a host and a page's viewer, and what is dropped (ADR 0066). */

import { describe, expect, it } from '@gjsify/unit';

import {
  ADDRESS_MAX_CHARS,
  linkAddress,
  MESSAGE_MAX_CHARS,
  messageLine,
  PAGE_MAX_BYTES,
  pageWish,
  parseFromViewer,
  parseToViewer,
} from '@lotsman/page';

const OPEN = { html: '<p>Hello', title: 'Hello', madeBy: 'Made by a test', theme: 'dark' };
const from = (value: unknown) => parseFromViewer(JSON.stringify(value));
const to = (value: unknown) => parseToViewer(JSON.stringify(value));

export default async () => {
  await describe('what a viewer says', async () => {
    await it('is passed on field by field, and nothing it adds', () => {
      expect(from({ event: 'loaded', extra: 1 })).toStrictEqual({ event: 'loaded' });
      expect(from({ event: 'message', data: [1], who: 'x' })).toStrictEqual({ event: 'message', data: [1] });
      expect(from({ event: 'refused', what: 'window', address: 'https://example.org/' })).toStrictEqual({
        event: 'refused',
        what: 'window',
        address: 'https://example.org/',
      });
      expect(from({ event: 'pong', who: 'page' })).toStrictEqual({ event: 'pong', who: 'page' });
      expect(from({ event: 'window', handle: 'a-1' })).toStrictEqual({ event: 'window', handle: 'a-1' });
      for (const handle of ['', 'a b', 'a\n', 7, 'x'.repeat(1025)])
        expect(from({ event: 'window', handle })).toBe(null);
    });

    await it('is dropped when it is no line of ours', () => {
      for (const line of ['', 'null', '[]', '1', '{', '{}', '{"event":1}', '{"event":"open"}'])
        expect(parseFromViewer(line)).toBe(null);
      expect(from({ event: 'message' })).toBe(null);
      expect(from({ event: 'link', address: 7 })).toBe(null);
      expect(from({ event: 'link', address: 'file:///etc/passwd' })).toBe(null);
      expect(from({ event: 'link', address: 'x'.repeat(ADDRESS_MAX_CHARS + 1) })).toBe(null);
      expect(from({ event: 'refused', what: 'everything' })).toBe(null);
      expect(from({ event: 'page-ended', why: 'bored' })).toBe(null);
      expect(from({ event: 'unavailable', what: 'mind' })).toBe(null);
      expect(from({ event: 'pong', who: 'us' })).toBe(null);
    });

    await it('loses an address that is too long, not the refusal', () => {
      const address = 'x'.repeat(ADDRESS_MAX_CHARS + 1);
      expect(from({ event: 'refused', what: 'navigation', address })).toStrictEqual({
        event: 'refused',
        what: 'navigation',
      });
    });
  });

  await describe('what a viewer is told', async () => {
    await it('is a page with all it needs, or nothing', () => {
      expect(to({ open: OPEN })).toStrictEqual({ open: OPEN });
      const more = { ...OPEN, appId: 'org.example.App', parent: 'handle' };
      expect(to({ open: { ...more, webkit: 'open' } })).toStrictEqual({ open: more });
      expect(to({ open: { ...OPEN, appId: '../x' } })).toStrictEqual({ open: OPEN });
      expect(to({ open: { ...OPEN, back: 'Back' } })).toStrictEqual({ open: { ...OPEN, back: 'Back' } });
      for (const missing of ['html', 'title', 'madeBy', 'theme'])
        expect(to({ open: { ...OPEN, [missing]: undefined } })).toBe(null);
      expect(to({ open: { ...OPEN, html: 'x'.repeat(PAGE_MAX_BYTES + 1) } })).toBe(null);
    });

    await it('is a theme, a message or a question whether it is there', () => {
      expect(to({ theme: 'light' })).toStrictEqual({ theme: 'light' });
      expect(to({ theme: 'pink' })).toBe(null);
      expect(to({ message: null })).toStrictEqual({ message: null });
      expect(to({ ping: 'page' })).toStrictEqual({ ping: 'page' });
      expect(to({ ping: true })).toBe(null);
    });

    await it('is one line for a message, up to a size', () => {
      expect(messageLine({ a: 'x\ny' })).toBe('{"message":{"a":"x\\ny"}}\n');
      expect(messageLine('x'.repeat(MESSAGE_MAX_CHARS))).toBe(null);
      expect(messageLine(undefined)).toBe(null);
      const round: Record<string, unknown> = {};
      round['self'] = round;
      expect(messageLine(round)).toBe(null);
    });
  });

  await describe('what a page wishes', async () => {
    const link = (url: unknown) => pageWish({ method: 'ui/open-link', params: { url } });

    await it('is a link, with the address as it would be opened', () => {
      expect(link('https://example.org/a b')).toStrictEqual({
        kind: 'link',
        address: 'https://example.org/a%20b',
      });
      expect(link('HTTPS://EXAMPLE.ORG')).toStrictEqual({ kind: 'link', address: 'https://example.org/' });
      expect(linkAddress('mailto:somebody@example.org')).toBe('mailto:somebody@example.org');
    });

    await it('is no link that opens something else, or that reads like another address', () => {
      const bad = ['file:///etc/passwd', 'javascript:1', 'data:text/html,x', 'vscode://x', '/a', '', 5, null];
      for (const url of bad) expect(link(url)).toBe(null);
      expect(link('https://bank.example@evil.example/')).toBe(null);
      expect(link(`https://example.org/${'x'.repeat(ADDRESS_MAX_CHARS)}`)).toBe(null);
      // Every character takes nine in the address that would be opened.
      expect(link(`https://example.org/${'€'.repeat(400)}`)).toBe(null);
    });

    await it('is words for the agent', () => {
      const say = (content: unknown) => pageWish({ method: 'ui/message', params: { role: 'user', content } });
      const text = (words: unknown) => ({ type: 'text', text: words });
      expect(say([text('One'), { type: 'image', data: 'x' }, text('two')])).toStrictEqual({
        kind: 'say',
        text: 'One\ntwo',
      });
      expect(say(text('One'))).toStrictEqual({ kind: 'say', text: 'One' });
      for (const nothing of [[], [text(' ')], [text(5)], 'One', null, undefined])
        expect(say(nothing)).toBe(null);
    });

    await it('is nothing in any other message', () => {
      for (const data of [
        null,
        1,
        'ui/message',
        [],
        {},
        { method: 'ui/message' },
        { method: 'x', params: {} },
      ])
        expect(pageWish(data)).toBe(null);
    });
  });
};
