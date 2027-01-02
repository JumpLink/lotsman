/**
 * What the caller and a viewer say to each other: one JSON object per line, over stdin and stdout. Pure.
 *
 * **Both ends check every line**, like a message from a paired device: known fields of the right type and size are
 * copied, everything else is dropped. A viewer runs somebody else's page, so what it says may be that page's words.
 */

import { ADDRESS_MAX_CHARS, MESSAGE_MAX_CHARS, sizeProblem } from './limits.ts';

export type Theme = 'light' | 'dark';

/** The one page a viewer shows. */
export interface OpenRequest {
  readonly html: string;
  /** The agent's words. */
  readonly title: string;
  /** Ours: who made the page, a whole translated line. It stands in the header bar all the time. */
  readonly madeBy: string;
  readonly theme: Theme;
  /** The Wayland app id, so that the shell groups the window with the host's. */
  readonly appId?: string;
  /**
   * For a small screen (`isSmallScreen`): the word on a back button. With it the window fills the screen and has that
   * button in place of the window's own, so that it feels like a page of the app.
   */
  readonly back?: string;
  /** The host's window, as `xdg-foreign` names it: the page's window belongs to it. */
  readonly parent?: string;
}

export type ToViewer =
  | { readonly open: OpenRequest }
  | { readonly theme: Theme }
  /** Any JSON, for the page. */
  | { readonly message: unknown }
  /** Whether the viewer, or the page in it, still answers. */
  | { readonly ping: 'viewer' | 'page' };

/** A way out the page tried and did not get. */
export const REFUSALS = [
  'navigation',
  'window',
  'permission',
  'file-chooser',
  'download',
  'message-size',
  'message-rate',
] as const;
export type Refusal = (typeof REFUSALS)[number];

export type FromViewer =
  /** The viewer runs and waits for its page. In a Flatpak it says which instance it is, so that one can be limited. */
  | { readonly event: 'ready'; readonly instance?: string }
  /** It cannot show any page here. Nothing follows. */
  | { readonly event: 'unavailable'; readonly what: 'webkit' }
  /** The window is there. */
  | { readonly event: 'shown' }
  /** What `xdg-foreign` calls it, so that a window of the host can stand over it. Not every compositor has one. */
  | { readonly event: 'window'; readonly handle: string }
  /** WebKit has finished loading the page. */
  | { readonly event: 'loaded' }
  /** The person closed the window. */
  | { readonly event: 'closed' }
  | { readonly event: 'pong'; readonly who: 'viewer' | 'page' }
  /** The page said something: any JSON. */
  | { readonly event: 'message'; readonly data: unknown }
  /** A link was pressed. Nothing was opened. Looked at with `linkAddress` on both ends. */
  | { readonly event: 'link'; readonly address: string }
  | { readonly event: 'refused'; readonly what: Refusal; readonly address?: string }
  /** WebKit's process of the page is gone, and with it the page. */
  | { readonly event: 'page-ended'; readonly why: 'memory' | 'crashed' };

type Fields = Record<string, unknown>;

function parsed(line: string): Fields | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;
  } catch {
    return null;
  }
}

const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark';

/** A reverse-DNS name, as desktop files have it. */
const APP_ID = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)+$/;

/** A name for a window, from the compositor. Whoever says it: it does nothing but say which window is below. */
const isHandle = (value: unknown): value is string => text(value, 1024) && /^[\x21-\x7e]+$/.test(value);

export const isAppId = (value: unknown): value is string => text(value, 255) && APP_ID.test(value);

function openRequest(value: unknown): OpenRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const { html, title, madeBy, theme, appId, back, parent } = value as Fields;
  if (typeof html !== 'string' || sizeProblem(html) !== null) return null;
  if (!text(title, 4096) || !text(madeBy, 4096) || !isTheme(theme)) return null;
  return {
    html,
    title,
    madeBy,
    theme,
    ...(isAppId(appId) ? { appId } : {}),
    ...(text(back, 256) && back.trim() !== '' ? { back } : {}),
    ...(isHandle(parent) ? { parent } : {}),
  };
}

/** What the caller said, or `null` for a line that is nothing we know. */
export function parseToViewer(line: string): ToViewer | null {
  const said = parsed(line);
  if (!said) return null;
  if ('open' in said) {
    const open = openRequest(said['open']);
    return open && { open };
  }
  if (isTheme(said['theme'])) return { theme: said['theme'] };
  if (said['ping'] === 'viewer' || said['ping'] === 'page') return { ping: said['ping'] };
  if ('message' in said) return { message: said['message'] };
  return null;
}

/** What a viewer said, or `null` for a line that is nothing we know. */
export function parseFromViewer(line: string): FromViewer | null {
  const said = parsed(line);
  if (!said) return null;
  switch (said['event']) {
    case 'ready': {
      const instance = said['instance'];
      return { event: 'ready', ...(text(instance, 20) && /^\d+$/.test(instance) ? { instance } : {}) };
    }
    case 'shown':
    case 'loaded':
    case 'closed':
      return { event: said['event'] };
    case 'window':
      return isHandle(said['handle']) ? { event: 'window', handle: said['handle'] } : null;
    case 'unavailable':
      return said['what'] === 'webkit' ? { event: 'unavailable', what: 'webkit' } : null;
    case 'pong':
      return said['who'] === 'viewer' || said['who'] === 'page' ? { event: 'pong', who: said['who'] } : null;
    case 'message':
      return 'data' in said ? { event: 'message', data: said['data'] } : null;
    case 'link': {
      const address = typeof said['address'] === 'string' ? linkAddress(said['address']) : null;
      return address === null ? null : { event: 'link', address };
    }
    case 'refused': {
      const what = REFUSALS.find((one) => one === said['what']);
      if (!what) return null;
      const address = said['address'];
      return { event: 'refused', what, ...(text(address, ADDRESS_MAX_CHARS) ? { address } : {}) };
    }
    case 'page-ended':
      return said['why'] === 'memory' || said['why'] === 'crashed'
        ? { event: 'page-ended', why: said['why'] }
        : null;
    default:
      return null;
  }
}

/** One line for the pipe, or `null` where the message is no JSON or longer than one may be. */
export function messageLine(message: unknown): string | null {
  try {
    const written = JSON.stringify(message);
    if (written === undefined || written.length > MESSAGE_MAX_CHARS) return null;
    return `{"message":${written}}\n`;
  } catch {
    return null;
  }
}

/** What a page wants of its host. All of it is words: nobody acts on it but the person. */
export type PageWish =
  /** Open this address, whole and as it will be opened. */
  | { readonly kind: 'link'; readonly address: string }
  /** Say this to the agent. */
  | { readonly kind: 'say'; readonly text: string };

const OPENABLE = new Set(['http:', 'https:', 'mailto:']);

/** An address a person could be asked about, written out in full, or `null`. */
export function linkAddress(address: string): string | null {
  if (address.length > ADDRESS_MAX_CHARS) return null;
  try {
    const url = new URL(address);
    // The whole address is what the person decides on, and a name before the @ makes it read like another one.
    if (!OPENABLE.has(url.protocol) || url.username !== '' || url.password !== '') return null;
    return url.href.length <= ADDRESS_MAX_CHARS ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The wish in a message of the page, or `null` when it is something else. The two names and shapes are those of MCP
 * Apps (specification 2026-01-26, `ui/open-link` and `ui/message`), so a page has one way to ask, whoever made it.
 */
export function pageWish(data: unknown): PageWish | null {
  if (typeof data !== 'object' || data === null) return null;
  const { method, params } = data as Fields;
  if (typeof params !== 'object' || params === null) return null;
  if (method === 'ui/open-link') {
    const { url } = params as Fields;
    const address = typeof url === 'string' ? linkAddress(url) : null;
    return address === null ? null : { kind: 'link', address };
  }
  if (method === 'ui/message') {
    const { content } = params as Fields;
    const blocks: unknown[] = Array.isArray(content) ? content : [content];
    const words = blocks.flatMap((block) => {
      if (typeof block !== 'object' || block === null) return [];
      const { type, text: words } = block as Fields;
      return type === 'text' && typeof words === 'string' ? [words] : [];
    });
    const said = words.join('\n').trim();
    return said === '' ? null : { kind: 'say', text: said };
  }
  return null;
}
