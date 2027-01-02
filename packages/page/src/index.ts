/**
 * `@lotsman/page`: one HTML page somebody else wrote, in a process of its own (ADR 0066). No `gi://` here, so a host
 * may import it anywhere. `@lotsman/page/window` opens a page over a GTK window, and the part with WebKit is the program
 * behind `@lotsman/page/viewer`.
 */

export {
  ADDRESS_MAX_CHARS,
  barText,
  LINE_MAX_CHARS,
  MESSAGE_MAX_CHARS,
  PAGE_MAX_BYTES,
  PAGE_MEMORY_MAX,
  PAGE_MEMORY_MIN,
  pageMemoryMax,
  PAGE_TASKS_MAX,
  sizeProblem,
  type SizeProblem,
} from './limits.ts';
export { Allowance, LineReader } from './lines.ts';
export { LINK_NOES, LINK_REST_MS, LinkTurns } from './link-turns.ts';
export {
  isAppId,
  linkAddress,
  messageLine,
  pageWish,
  parseFromViewer,
  parseToViewer,
  REFUSALS,
  type FromViewer,
  type OpenRequest,
  type PageWish,
  type Refusal,
  type Theme,
  type ToViewer,
} from './protocol.ts';
export { decideNavigation, frameDocument, PAGE_FRAME, PAGE_POLICY, type Navigation } from './html.ts';
export {
  bwrapArgv,
  displaySocket,
  localeVariables,
  memoryLimitFrom,
  outerEnv,
  pageScopeArgv,
  viewerArgv,
  type Box,
  type PageScope,
} from './box.ts';
export {
  flatpakBoxArgv,
  flatpakEnv,
  guardArgv,
  isInFlatpak,
  parseGuardLine,
  type FlatpakLimit,
  type GuardLine,
} from './flatpak.ts';
export { instanceFrom } from './flatpak-info.ts';
export { isSmallScreen, SMALL_SCREEN_PX, type Screen } from './screen.ts';
export { madeByText, pageEndText, pageProblemText, type PageEnd, type PageProblem } from './outcome.ts';
export { missingHere, openPage, PageProcess, type PageOptions, type PageReport } from './page-process.ts';
