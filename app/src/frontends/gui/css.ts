/**
 * The app's CSS: the three rules that are this window's own, and nothing of the chat's.
 *
 * **Two providers on the display, and no rule is in both.** `LotsmanChat` installs `@lotsman/widget`'s
 * sheet itself (`installWidgetCss`), so a host that embeds it alone is styled; the app's provider
 * (`main.ts`) carries only the sidebar.
 *
 * What is left here is what the *window* has and a chat has not: the sidebar. Everything about the
 * transcript, the composer, the tool cards and the approval dialog travelled with the widget, along
 * with the header that records how each property in it was verified against GTK 4's parser — read
 * `packages/widget/src/css.ts` before adding one.
 *
 * `.lotsman-calm` is the one class that crosses the line: the rule is the widget's (its own empty
 * states carry it) and `window.blp`'s idle and no-agent pages carry it too, which is what makes
 * them look like the pages the widget would have drawn there.
 */

import { CSS as WIDGET_CSS_CLASSES } from '@lotsman/widget';

/** Adwaita name classes, declared so a typo is a visible gap rather than a silently plain widget. */
const DIM = 'dim-label';

export const APP_CSS = `
/* The session avatar (#323): a 36 px disc in one palette tone, its icon white. */
.lotsman-avatar {
  min-width: 36px;
  min-height: 36px;
  border-radius: 999px;
  color: white;
}
.lotsman-avatar-blue { background-color: #3584e4; }
.lotsman-avatar-teal { background-color: #2190a4; }
.lotsman-avatar-green { background-color: #3a944a; }
.lotsman-avatar-yellow { background-color: #c88800; }
.lotsman-avatar-orange { background-color: #ed5b00; }
.lotsman-avatar-red { background-color: #e62d42; }
.lotsman-avatar-pink { background-color: #d56199; }
.lotsman-avatar-purple { background-color: #9141ac; }
/* What a session does, as a badge on its avatar, in a ring of the list's own colour: a dot for work, a
   sign for what asks for something. It comes up once and then stands still. The states are "is-…": a bare
   "background" is GTK's own class for a window and paints its colour. */
.lotsman-badge {
  min-width: 10px;
  min-height: 10px;
  margin: 0 -3px -3px 0;
  border: 2px solid var(--sidebar-bg-color);
  border-radius: 999px;
  background-color: var(--sidebar-bg-color);
  /* A label without words is still one line high. */
  font-size: 1px;
  animation: lotsman-badge-in 220ms ease-out;
}
.lotsman-badge.is-running { background-color: var(--success-bg-color); }
.lotsman-badge.is-background { box-shadow: inset 0 0 0 2px var(--success-bg-color); }
.lotsman-badge.is-queued { box-shadow: inset 0 0 0 2px alpha(currentColor, 0.5); }
.lotsman-badge.is-waiting, .lotsman-badge.is-failed, .lotsman-badge.is-stuck {
  min-width: 15px;
  min-height: 15px;
  margin: 0 -5px -5px 0;
  font-size: 11px;
  font-weight: 800;
}
.lotsman-badge.is-waiting { background-color: var(--accent-bg-color); color: var(--accent-fg-color); }
.lotsman-badge.is-failed, .lotsman-badge.is-stuck {
  background-color: var(--warning-bg-color);
  color: var(--warning-fg-color);
}
@keyframes lotsman-badge-in { from { transform: scale(0.2); opacity: 0; } to { transform: scale(1); opacity: 1; } }
/* The word for it, where a messenger writes "typing…". */
.lotsman-activity { font-weight: 600; }
.lotsman-activity.is-running { color: var(--success-color); }
.lotsman-activity.is-waiting { color: var(--accent-color); }
.lotsman-activity.is-failed, .lotsman-activity.is-stuck { color: var(--warning-color); }
.lotsman-activity.is-background, .lotsman-activity.is-queued { opacity: var(--dim-opacity); }
/* A session title in the sidebar. Ellipsized, not wrapped: a title is an agent's own words and can
   be arbitrarily long, and a sidebar row that wraps makes the whole list unreadable at a glance. */
.lotsman-session-title {
  font-weight: 500;
}

/* The date headers in the sidebar ("Today", "Yesterday"). Small, dim and in sentence case: the air
   above one is what makes it a group label. It was uppercase, bold and tracked out, which made the
   labels the loudest text in a list whose content is the titles under them. */
.lotsman-date-header {
  font-size: 0.85em;
  font-weight: 600;
  padding: 18px 12px 4px 12px;
}

/* The open session's row in the sidebar. One line, not a theme rule, because a \`Gtk.ListBox\` in
   \`SelectionMode.NONE\` never puts \`:selected\` on a row — so the theme's own selected-row rule can
   never fire here and the mark has to be one this file applies. The alpha is the theme's:
   \`libadwaita.css\` gives \`.navigation-sidebar row:selected\` \`currentColor\` at 10%, and the same
   value keeps the mark from reading as a second kind of emphasis. */
.navigation-sidebar > row.lotsman-open-row {
  background-color: alpha(currentColor, 0.10);
}

/* A row without actions gets no Priel bin, so in a \`flush-rows\` list nothing would put back the
   padding the list takes off the row. libadwaita's own value: \`.navigation-sidebar > row\` pads
   \`0 8px\` (_sidebars.scss:192, libadwaita 1.10.0). */
.navigation-sidebar.flush-rows > row > box {
  padding: 0 8px;
}

/* The device chip on a row of another device (ADR 0034 §8): a small pill, so the eye finds the
   remote rows without a group of their own. */
.lotsman-device-chip {
  padding: 0 6px;
  border-radius: 999px;
  background-color: alpha(currentColor, 0.08);
}
/* The way into the archive, above the rows: on their line, without a button's weight. */
.lotsman-archive-row {
  margin: 6px 6px 0 6px;
  padding: 8px;
  min-height: 28px;
  font-weight: normal;
}
/* The sessions on the main session's page: the badge's ring is the card's colour there, not the sidebar's. */
.lotsman-page-list .lotsman-badge { border-color: var(--card-bg-color); background-color: var(--card-bg-color); }
/* A card about interrupted sessions (ADR 0045); libadwaita's card has no padding of its own. */
.lotsman-continue {
  padding: 12px;
}
`.trim();

/**
 * Class names the app's own files use, exported so a typo is a compile error rather than plain text.
 *
 * The sidebar's three, plus `calm` for the window's idle pages — the widget's map
 * (`CSS` from `@lotsman/widget`) has the chat's.
 */
export const CSS = {
  sessionTitle: 'lotsman-session-title',
  avatar: 'lotsman-avatar',
  badge: 'lotsman-badge',
  activity: 'lotsman-activity',
  dateHeader: 'lotsman-date-header',
  openRow: 'lotsman-open-row',
  pageList: 'lotsman-page-list',
  continueCard: 'lotsman-continue',
  deviceChip: 'lotsman-device-chip',
  archiveRow: 'lotsman-archive-row',
  calm: WIDGET_CSS_CLASSES.calm,
  dim: DIM,
} as const;
