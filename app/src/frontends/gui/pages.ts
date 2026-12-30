/**
 * The pages of this window (ADR 0066): `@lotsman/page` behind the `PageDesk` the chats get. The widget knows neither
 * the viewer nor its box; here is where they are put together.
 */

import type Gtk from '@girs/gtk-4.0';
import GLib from '@girs/glib-2.0';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  memoryMarks,
  PageDesk,
  PagesFirst,
  PAGES_LOOK_MS,
  STAGE,
  stageOf,
  type MemoryReading,
} from '@lotsman/core';
import {
  isSmallScreen,
  madeByText,
  missingHere,
  pageEndText,
  pageMemoryMax,
  pageProblemText,
} from '@lotsman/page';
import { openPageOver, screenOf } from '@lotsman/page/window';
import type { SessionStore } from '@lotsman/session';

import { readMemory } from '../../core/memory-watch.ts';
import { sessionScopeSettings } from '../../core/session-scopes.ts';
import { _ } from '../../i18n.ts';

/** Built with the CLI (`build:gjs`) and shipped beside the bundles. */
const VIEWER = 'lotsman-page-viewer.gjs.mjs';

/** Where the viewer is. Not there: its path all the same, and the card says that the program is missing. */
export function viewerFile(bundleUrl = import.meta.url): string {
  const here = dirname(fileURLToPath(bundleUrl));
  const beside = join(here, VIEWER);
  // Run from the sources, as probes do.
  const built = join(here, '..', '..', '..', 'dist', VIEWER);
  return existsSync(beside) || !existsSync(built) ? beside : built;
}

export interface WindowPagesOptions {
  readonly window: Gtk.Window;
  readonly store: Pick<SessionStore, 'page'>;
  readonly appId: string;
  readonly viewer?: string;
  readonly reading?: () => MemoryReading | null;
}

export function windowPages(options: WindowPagesOptions): PageDesk {
  const { window, store, appId, viewer = viewerFile(), reading = readMemory } = options;
  const slice = sessionScopeSettings()?.slice;
  const desk = new PageDesk({
    why: () => {
      const problem = missingHere(viewer);
      return problem === null ? null : pageProblemText(problem);
    },
    read: (session, name) => store.page(session, name),
    isAlone: () => {
      const screen = screenOf(window);
      return screen !== null && isSmallScreen(screen);
    },
    open: ({ title, agent }, html, { say, mayAsk }) => {
      const now = reading();
      // It would be closed again two seconds later.
      if (now && stageOf(now, memoryMarks(now.total)) >= STAGE.veryTight)
        return {
          close: () => undefined,
          ended: Promise.resolve(_('There is too little memory to open the page now.')),
        };
      const page = openPageOver(window, {
        viewer,
        page: { html, title, madeBy: madeByText(agent), appId },
        ...(slice === undefined ? {} : { slice }),
        ...(now ? { memoryMax: pageMemoryMax(now.total) } : {}),
        onSay: say,
        mayAsk,
      });
      return { close: () => page.close(), ended: page.ended.then(pageEndText) };
    },
  });
  closeWhenTight(desk, reading);
  return desk;
}

/** Low memory closes the pages before the watchdog ends an agent. Looked at only while one is open. */
function closeWhenTight(desk: PageDesk, reading: () => MemoryReading | null): void {
  let timer: number | null = null;
  let first: PagesFirst | null = null;
  const look = (): boolean => {
    const now = desk.size > 0 ? reading() : null;
    if (now) {
      first ??= new PagesFirst(memoryMarks(now.total));
      if (first.look(now)) desk.close(undefined, _('The page was closed because memory is running low.'));
    }
    if (desk.size > 0) return GLib.SOURCE_CONTINUE;
    timer = null;
    first = null;
    return GLib.SOURCE_REMOVE;
  };
  desk.subscribe(() => {
    if (desk.size > 0) timer ??= GLib.timeout_add(GLib.PRIORITY_DEFAULT, PAGES_LOOK_MS, look);
  });
}
