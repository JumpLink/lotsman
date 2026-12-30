/**
 * `@lotsman/page/window`: a page over a window of the host. What `openPage` leaves to its caller and every GTK host
 * needs: the page's window belongs to ours, follows light and dark and fills a small screen, and a link is opened only
 * after our own question.
 *
 * Has GTK and no WebKit: that stays in the viewer.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { _ } from '@lotsman/core';

import type { PageEnd } from '../outcome.ts';
import { openPage, type PageOptions, type PageProcess } from '../page-process.ts';
import type { OpenRequest, Theme } from '../protocol.ts';
import { dropHandle, exportHandle } from '../foreign.ts';
import { isSmallScreen } from '../screen.ts';
import { LinkTurns } from '../link-turns.ts';
import { askAboutLink, type LinkQuestion } from './link-question.ts';
import { screenOf } from './screen.ts';

export { screenOf };

export interface PageOverOptions extends Pick<PageOptions, 'viewer' | 'slice' | 'memoryMax' | 'env'> {
  readonly page: Omit<OpenRequest, 'theme' | 'parent' | 'back'>;
  /** The page wants to say this. Offer it to the person; never send it by itself. */
  readonly onSay?: (text: string) => void;
  /** Whether a question about a link fits now. Without it the page's links do nothing. */
  readonly mayAsk?: () => boolean;
  /** Open an address the person said yes to. Default: their browser. */
  readonly openAddress?: (address: string) => void;
}

export interface PageOver {
  /** End it now, and the question of it. */
  close(): void;
  /** Settles once, when nothing of the page is left. */
  readonly ended: Promise<PageEnd>;
}

/** Open a page over `parent`. Never throws: what is missing is in `ended`. */
export function openPageOver(parent: Gtk.Window, options: PageOverOptions): PageOver {
  let page: PageProcess | null = null;
  let isClosed = false;
  const run = async (): Promise<PageEnd> => {
    const handle = await exportHandle(parent);
    try {
      if (isClosed) return { why: 'stopped' };
      return await showPage(parent, handle, options, (opened) => (page = opened));
    } finally {
      dropHandle(parent, handle);
    }
  };
  return {
    ended: run(),
    close: () => {
      isClosed = true;
      page?.close();
    },
  };
}

async function showPage(
  parent: Gtk.Window,
  handle: string | null,
  options: PageOverOptions,
  opened: (page: PageProcess) => void,
): Promise<PageEnd> {
  const { page: request, onSay, mayAsk, openAddress = browse(parent), ...start } = options;
  const style = Adw.StyleManager.get_default();
  const theme = (): Theme => (style.dark ? 'dark' : 'light');
  const turns = new LinkTurns();
  let question: LinkQuestion | null = null;
  let over: string | null = null;
  let isShown = false;
  const ask = (address: string): void => {
    // Not before the page is in sight: nobody could say what the question is about, and it would lie below the page.
    if (!isShown || !mayAsk?.() || !turns.ask(Date.now())) return;
    question = askAboutLink({
      address,
      over,
      screen: screenOf(parent),
      fallback: parent,
      answered: (isYes) => {
        question = null;
        turns.answered(isYes, Date.now());
        if (isYes) openAddress(address);
      },
    });
  };
  const screen = screenOf(parent);
  const page = openPage({
    ...start,
    page: {
      ...request,
      theme: theme(),
      // Beside our window there is no room: the page takes its place, and has a way back.
      ...(screen && isSmallScreen(screen) ? { back: _('Back') } : {}),
      ...(handle === null ? {} : { parent: handle }),
    },
    onReport: (report) => {
      if (report.kind === 'window') over = report.handle;
      else if (report.kind === 'shown') isShown = true;
      else if (report.kind === 'say') onSay?.(report.text);
      else if (report.kind === 'link') ask(report.address);
    },
  });
  opened(page);
  const watch = style.connect('notify::dark', () => page.setTheme(theme()));
  try {
    return await page.ended;
  } finally {
    style.disconnect(watch);
    (question as LinkQuestion | null)?.close();
  }
}

const browse =
  (parent: Gtk.Window) =>
  (uri: string): void =>
    new Gtk.UriLauncher({ uri }).launch(parent, null, null);
