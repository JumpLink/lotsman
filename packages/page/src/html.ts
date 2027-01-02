/**
 * The second wall of an HTML page, inside the first (`box.ts`): what WebKit is told to load, and what happens when the
 * page wants to go somewhere. Pure; `viewer/html-view.ts` hands it to WebKit.
 */

/** Nothing from outside, whatever the page says itself. The default of MCP Apps with `'self'` taken out. */
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'media-src data:',
  'font-src data:',
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** The id of the frame the page is in. */
export const PAGE_FRAME = 'page';

const attribute = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/**
 * Our document with the page in a frame that may run scripts and nothing else. The frame has an origin of its own, so
 * the page reaches neither our document nor the channel to us: `parent.postMessage` is all it has.
 */
export function frameDocument(html: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style>
<iframe id="${PAGE_FRAME}" sandbox="allow-scripts" srcdoc="${attribute(html)}"></iframe>`;
}

/** What WebKit asks before it goes to an address. */
export interface Navigation {
  readonly address: string;
  /** The person pressed something, as far as WebKit knows. */
  readonly pressed: boolean;
  /** Our own document has been let through. */
  readonly started: boolean;
}

/**
 * Our document once, then the page's frame; everything after that is the page trying to leave, and it stays. `quiet` is
 * refused as well and worth no word: an empty frame inside the page, or a link the person pressed, which the script
 * that saw the press has told the host.
 */
export function decideNavigation({ address, pressed, started }: Navigation): 'go' | 'refuse' | 'quiet' {
  if (!started || address === 'about:srcdoc') return 'go';
  return pressed || address === 'about:blank' ? 'quiet' : 'refuse';
}
