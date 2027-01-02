/**
 * The chat widget's CSS — small on purpose, and every property in it was checked against GTK 4's
 * parser.
 *
 * Most of what makes a surface look right comes from Adwaita's own stylesheet and follows the
 * system light/dark setting for free, so this file is not where the theme lives and adding colours
 * here would be a way of fighting it. What is left is the handful of things the toolkit has no name
 * for.
 *
 * **The widget installs this itself, once per display.** `LotsmanChat` calls `installWidgetCss()` from
 * its constructor, so a host that embeds it alone gets a styled chat without knowing a stylesheet
 * exists. The provider sits at application priority and carries only `lotsman-*` selectors plus the
 * few Adwaita name classes below, so it cannot disagree with a host's own sheet about a rule; the
 * host must therefore *not* load `WIDGET_CSS` as well (it is not exported for that reason).
 *
 * **There is no width cap in this file, and that is a measurement rather than an omission.** GTK 4
 * removed `max-width` and `max-width-chars` as CSS properties: both are rejected by the theme parser
 * with *"No property named …"*, and `Gtk.CssProvider.load_from_data` still returns success, so a
 * stylesheet carrying one loads and silently does nothing. The cap is an `Adw.Clamp` in the widget
 * instead, which is the only mechanism in this toolkit that actually caps a natural width — and the
 * only one that does not also ellipsize. (This is the same fact troedler recorded from the other
 * side: a `max-width-chars` label that also ellipsizes capped nothing.)
 *
 * The property list below was verified one by one against `Gtk.CssProvider` on GTK 4.22 / libadwaita
 * 1.9.3. An unverified property in here is a silently dropped line, which is the failure this
 * file's own header is about.
 */

import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';

/** Adwaita name classes, declared so a typo is a visible gap rather than a silently plain widget. */
const DIM = 'dim-label';
const TITLE = 'title-1';
const MONO = 'monospace';

export const WIDGET_CSS = `
/* The gate's body: a tool call's raw input — a diff, a command, whatever the agent said it was about
   to do. Monospace and selectable, because the one thing the approval dialog must not do is
   paraphrase it, and a question about a file change that is not legible is a question nobody can
   answer responsibly.

   The radius is the one thing here that is not about legibility. A \`Gtk.TextView\` paints its own
   \`@view_bg_color\` with square corners, which left the raw input as the only hard-cornered surface
   in the window — in the middle of a rounded dialog. 12 px is \`card\`'s own, the same as a tool card:
   this block is the dialog's version of one. */
.gate-input {
  font-family: ${MONO};
  font-size: 0.9em;
  border-radius: 12px;
}

/* The transcript's own line length, set on the text rather than on a container. A label wraps to its
   natural width, so the transcript's measure is a property of its text: 76 characters is about where
   a sentence stops being readable as one line and starts being a wall. The *pane* is capped by an
   Adw.Clamp; this keeps the text inside it from stretching. */
.lotsman-transcript-text {
  font-size: 1em;
}

/* Tool and thought rows. A single quiet line, not a boxed list: one frame per call in a long
   transcript is a wall of borders, and a wall of borders is the opposite of the calm this surface is
   after. A row that opens is a flat button and is a full 44 px touch target; one with nothing behind
   it is only as tall as it needs to be to sit in the same rhythm. The button's own side padding is
   taken back by the margin, so its icon stands in the text column and the hover fill overhangs it. */
.lotsman-tool-row {
  min-height: 36px;
}

button.lotsman-tool-row-opens {
  min-height: 44px;
  padding: 0 8px;
  margin: 0 -8px;
  font-weight: normal;
}

/* The blank line between two items of the column (\`transcript-view.ts\`). A margin and not the box's
   spacing, because a tool call or a thought directly under another one gets none. */
.lotsman-gap {
  margin-top: 16px;
}

/* The running turn's sentence under the newest bubble, like a typing indicator (\`transcript-view.ts\`). */
.lotsman-turn-note {
  margin-top: 6px;
}

/* Its three dots, one lit at a time (\`working-note.ts\`). No transition: that would draw every frame. */
.lotsman-working-dot {
  min-width: 6px;
  min-height: 6px;
  border-radius: 3px;
  background: var(--accent-color);
  opacity: 0.3;
  transition: none;
}
.lotsman-working-dot-lit {
  opacity: 1;
}

/* A message bubble — **the person's own messages only**, which is what makes it a bubble rather than
   a row type. Adwaita has no name for one: \`Adw.StatusPage\`'s icons and \`.card\` are the toolkit's
   idea of an inset surface, and a card per message is a wall of borders in a long conversation. So
   the two things a bubble needs are written out; \`border-radius\` and \`padding\` were verified against
   the GTK 4.22 parser along with the properties above.

   NO \`margin-bottom\`, and that is the rhythm fix rather than a deletion. The column already carries
   \`ITEM_SPACING\` between its children (\`transcript-view.ts\`), so a margin here was a second gap —
   and two gaps that only one file knows about is how the spacing between a bubble and the caption
   above it came out different from the spacing between two bubbles. */
.lotsman-bubble {
  border-radius: 20px;
  padding: 9px 14px;
}

/* The person's own messages, in the accent colour. \`@accent_bg_color\` is a libadwaita named colour,
   so this follows the system light/dark setting for free — the reason this file is not a palette.
   Alpha, not solid: a solid accent block is a header, and a transcript of ten of them is a wall. */
.lotsman-bubble-user {
  background-color: alpha(@accent_bg_color, 0.18);
}

/* The agent's answer, which is **not** in a bubble at all — and that asymmetry is the decision this
   class carries. A bubble is right for a short line somebody typed and wrong for the thing the
   person came to read: an answer is the page's body text, and boxing it costs the reading column its
   two side paddings while adding an edge the eye has to cross on every paragraph. Every chat surface
   this window is drawn from does the same, and HIG says it about documents generally.

   So what is left is line spacing. \`line-height\` parses on GTK 4.22 **and applies** — measured, a
   four-line label grows 71 px → 103 px with this value, which is the check \`css.ts\` demands of every
   property in it: the parser accepting one proves nothing about it doing anything. */
.lotsman-agent-text {
  line-height: 1.45;
}

/* The answer's caption line. The copy button beside it is a 44 px target on a 20 px line: the margin
   takes the difference back, so the target overhangs and nothing moves. Mostly above, where the row
   is empty: the text starts 4 px below the caption, is drawn later and would take the press. The
   padding puts the icon back beside the caption, and the hover shape is drawn around the icon. */
.lotsman-answer-head button {
  margin: -20px 0 -4px 0;
  padding: 16px 8px 0 8px;
  min-width: 28px;
  min-height: 28px;
  background-clip: content-box;
}
.lotsman-md-copy {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
}

/* The blocks of an answer (\`markdown-view.ts\`). A heading stands closer to what follows it than to
   what came before; the column's spacing is the same on both sides, so the difference is its margin. */
.lotsman-md-heading {
  margin-top: 8px;
}
.lotsman-md-quote {
  padding-left: 12px;
  border-left: 3px solid alpha(@window_fg_color, 0.2);
  opacity: 0.85;
}
.lotsman-md-rule {
  margin: 4px 0;
}
/* The checkbox against the first line of its text, whose line height is the answer's. */
.lotsman-md-task {
  margin-top: 4px;
}

/* A table or a piece of code. \`card\` gives the shape; the shadow goes and a hairline takes its place,
   because an answer may hold ten of them. The view colour, because \`card\`'s own is translucent in the
   dark and the transcript's background pattern would run through the text. */
.lotsman-md-card {
  background-color: @view_bg_color;
  box-shadow: none;
  border: 1px solid alpha(@window_fg_color, 0.12);
}
.lotsman-md-code-head {
  padding-left: 12px;
}
.lotsman-md-code {
  font-size: 0.9em;
  line-height: 1.35;
  padding: 0 12px 14px 12px;
}
.lotsman-md-cell {
  padding: 7px 12px;
  line-height: 1.3;
}
.lotsman-md-table-head {
  font-weight: 600;
  background-color: alpha(@window_fg_color, 0.06);
}
.lotsman-md-table-row,
.lotsman-md-table-entry:not(:first-child) {
  border-top: 1px solid alpha(@window_fg_color, 0.1);
}

/* What an agent showed (\`fragment-card.ts\`): the card of a table or a piece of code, with more in it. Its
   text keeps the distance a cell of a table has, so that all of it starts at one edge. The frame is
   libadwaita's, which gets darker with high contrast. */
.lotsman-fragment {
  padding: 12px 0;
  border-color: var(--border-color);
}
.lotsman-fragment-inset {
  margin: 0 12px;
}
.lotsman-fragment-summary {
  line-height: 1.4;
}
/* Close to the words of the same agent above it, whose caption is this one's too. */
.lotsman-gap.lotsman-fragment-follows {
  margin-top: 10px;
}
/* The copy button is a 44 px target on the title's line: the margins take the difference back. */
.lotsman-fragment-head button {
  margin: -12px -12px -12px 0;
}
/* The colour of a chart's own series; its text has the colour of the card (\`chart-view.ts\`). */
.lotsman-chart {
  color: var(--accent-bg-color);
  font-size: 0.9em;
}
/* 44 px to press, and only its words to see, at the edge where the text of the card starts. */
.lotsman-chart-switch {
  min-height: 44px;
  margin: 0 4px -12px 4px;
  padding: 8px;
  background-clip: content-box;
}
/* An answer: 44 px to press, and as wide as its words. */
.lotsman-fragment-button {
  min-height: 34px;
  font-weight: normal;
}
/* A form: 44 px to press or to type in, the options of a choice close together. */
.lotsman-form-entry {
  min-height: 44px;
}
.lotsman-form-step {
  min-width: 34px;
  min-height: 34px;
}
.lotsman-form-option {
  min-height: 38px;
  border-spacing: 8px;
}
/* Seven columns have to fit into 360 px with large text too. */
.lotsman-form-calendar {
  font-size: 0.9em;
}
.lotsman-form-problem {
  color: var(--error-color);
}
/* 44 px to take hold of, and the knob ends where the text does. */
.lotsman-slider {
  min-height: 20px;
  padding: 12px 0;
}
/* Sent, it is there to be read: off, but not as pale as what cannot be used. */
.lotsman-form-sent {
  --disabled-opacity: 0.85;
}
.lotsman-fragment-value {
  font-size: 1.4em;
  font-weight: 700;
}
/* A table inside goes from edge to edge: a frame in a frame would be a form. */
.lotsman-fragment-table {
  background: none;
  border: none;
  border-radius: 0;
  border-top: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
}
.lotsman-fragment-table .lotsman-md-table-row,
.lotsman-fragment-table .lotsman-md-table-entry:not(:first-child) {
  border-top-color: var(--border-color);
}
.lotsman-fragment-table:last-child {
  margin-bottom: -12px;
  border-bottom: none;
}

/* A centred system note — a plan, a mode change, an update this client does not know. Quieter than
   a bubble because it is neither speaker: the conversation's own bookkeeping should not be the most
   prominent thing on screen. \`opacity\` rather than a lighter colour, so it composites over whatever
   the surface behind it is. */
.lotsman-note {
  font-size: 0.9em;
  opacity: 0.66;
}
.lotsman-note-error {
  opacity: 1;
}

/* Only the name and the icon: the subtitle says why the row cannot be used, and is dim already. */
.lotsman-row-off image,
.lotsman-row-off label.title {
  opacity: 0.5;
}

/* The body under a row's line, and nothing about its type. \`margin-left\` is the icon and the gap
   after it (16 + 8), which puts the body under the title text. The size is the title's: \`font-size\`
   multiplies down the tree, but nothing above this label sets one, so 0.9em here is 0.9em.
   No \`font-family\`, so the two bodies can differ: a command is monospace and a thought is prose. */
.lotsman-disclosure-body {
  font-size: 0.9em;
  margin-left: 24px;
  margin-top: 0;
  margin-bottom: 10px;
}

/* A command under its row's line: a code card, which has its own type and frame, at the same place. */
.lotsman-disclosure-code {
  margin-left: 24px;
  margin-top: 2px;
  margin-bottom: 10px;
}

/* The message bar. Its shape is the widget's own; what is added is the radius of a bar that floats
   over the page rather than closing it — at one line of text it reads as a capsule, at five as a
   rounded panel. The same number on both bars, Priel's and gjsify's. */
.lotsman-composer-bar {
  border-radius: 24px;
}

/* The options button inside the bar, before the entry: present, never competing with the entry or
   with the action button at the other end. */
.lotsman-options-button {
  opacity: 0.6;
}
.lotsman-options-button:hover,
.lotsman-options-button:active {
  opacity: 1;
}

/* The usage line over the bar: a footnote to the conversation, read when wanted. Dimmed and short,
   so it does not stand between the last answer and the entry as a second toolbar. */
.lotsman-usage-line {
  min-height: 0;
  padding: 2px 8px;
  opacity: 0.7;
}
.lotsman-usage-line:hover {
  opacity: 1;
}

/* A thought's body. Proportional and dimmed, where a tool's output is monospace at full weight: a
   model's reasoning is commentary on the answer, and at the answer's own weight it competes with it.
   \`opacity\` rather than a lighter colour, so it composites over whatever surface is behind it. */
.lotsman-thought {
  opacity: 0.72;
}

/* The two flat text buttons under the entry: the model and its effort, the permission mode. They are
   text and nothing else, one step under the body size and dimmed, so the row reads as the entry's
   footnote and not as a toolbar. \`opacity\` rather than a colour, so it composites over the card. The
   second label (the effort) is dimmer again. */
.lotsman-menu-button {
  padding: 2px 8px;
  min-height: 0;
  font-size: 0.9em;
  /* A button's label is bold in Adwaita, and a bold word under the bar read as a stray heading. */
  font-weight: normal;
  opacity: 0.8;
}
/* A queued message is a button only so it can be tapped to edit: it reads as the line of text it was. */
.lotsman-queued-message { padding: 2px 4px; min-height: 0; font-weight: normal; }
/* The queue's "Send now": quiet like the rows above it, and still a thumb's target on a phone. */
.lotsman-menu-detail {
  opacity: 0.65;
}

/* A short status or kind word in a capsule (tool status on a transcript card, tool kind in the approval
   dialog). Adwaita's \`pill\` is a button shape and does nothing on a label, so the shape lives here;
   the colour comes from Adwaita's own \`accent\`/\`success\`/\`error\` text classes, tinted behind.

   600 rather than \`bold\`, and 2px rather than 1px: the capsule sits beside \`.lotsman-tool-title\` at
   500, and a full bold next to it made the *status* of a call louder than the call. The weight is
   numeric for the same reason \`.lotsman-session-title\` is — the two are one scale, and \`bold\` is a
   step off it. */
.lotsman-pill {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 0.8em;
  font-weight: 600;
  background-color: alpha(@window_fg_color, 0.08);
}
.lotsman-pill.accent {
  background-color: alpha(@accent_bg_color, 0.18);
}
.lotsman-pill.success {
  background-color: alpha(@success_bg_color, 0.18);
}
.lotsman-pill.error {
  background-color: alpha(@error_bg_color, 0.18);
}

/* A tool call in the transcript, and the weight is what this rule is about. \`card\` supplies the
   surface — Adwaita sets no padding on it, and a row of icon, title and pill touching the edge reads
   as a table cell — but \`card\`'s *raised* surface was the loudest thing in a column whose answer is
   unboxed (\`.lotsman-agent-text\`), so the machinery outranked the thing the person came to read. What
   is kept of the card is its shape: the shadow goes and the fill becomes a tint of the foreground,
   which is the trick the thought card used while there was one — the two differed by one step on one
   scale instead of by kind.

   NO \`border-radius\`, deliberately. \`card\`'s own 12 px is right for a one-line row, and the 18 px of
   \`.lotsman-bubble\` belongs to the two surfaces that are a whole message
   tall. Writing the theme's number out here would be a second opinion that drifts from it.

   One line, so the padding is a step tighter again: 6/10. */
.lotsman-tool-card {
  padding: 6px 10px;
  box-shadow: none;
  background-color: alpha(@window_fg_color, 0.05);
}

/* The previews of the local media a row names (media-preview.ts). A tile is a flat button around either
   a thumbnail or an icon-and-name card; the button's own padding goes, so the thumbnail's edge is the
   tile's. The thumbnail takes the theme's card radius; \`overflow: hidden\` on the picture clips to it. */
.lotsman-media-tile {
  padding: 0;
}
.lotsman-media-thumb {
  border-radius: 12px;
}
/* An attached image above the bar, and in the person's own message (image-strip.ts, ADR 0028). The
   remove button sits on the picture's corner and is small on purpose: the picture is the content. */
.lotsman-image-chip {
  border-radius: 8px;
}
.lotsman-image-chip-remove {
  min-width: 22px;
  min-height: 22px;
  padding: 0;
  margin: 2px;
}
.lotsman-message-image {
  border-radius: 12px;
}
.lotsman-media-file {
  padding: 8px 12px;
  box-shadow: none;
  background-color: alpha(@window_fg_color, 0.05);
}

/* A confirmation card (ADR 0011): the tool card's frame, tinted so a question that waits for a yes is
   not mistaken for a finished tool call. Once decided it drops back to the tool card's own quiet. */
.lotsman-confirm-card {
  padding: 14px;
  border-radius: 18px;
  background-color: alpha(@accent_bg_color, 0.12);
}
/* A question is the one thing in the column that wants an answer, so its title is a title — the tool
   rows' quiet 0.9em would make it the least readable line on the card — and its answers are full
   44 px targets. The radius follows the message bubbles: a card is a whole message tall. */
.lotsman-confirm-card .lotsman-tool-title {
  font-size: 1em;
  font-weight: 600;
}
.lotsman-confirm-card button {
  min-height: 44px;
  padding-top: 0;
  padding-bottom: 0;
  border-radius: 12px;
}
.lotsman-card-quiet-action {
  font-weight: normal;
}
.lotsman-confirm-card.lotsman-confirm-closed {
  padding: 8px 12px;
  background-color: alpha(@window_fg_color, 0.05);
}
.lotsman-confirm-card.lotsman-confirm-closed .lotsman-tool-title {
  font-size: 0.9em;
  font-weight: normal;
}
.lotsman-confirm-detail {
  font-size: 0.9em;
}

/* An empty-state page's icon, smaller than Adw.StatusPage's 128 px (96 px under \`compact\`): these pages
   say "nothing yet", and a hero-sized glyph says more than that. 64 px is the size the theme itself
   uses for its in-app empty lists.

   This one is the widget's and the host's at once — the widget's own \`new\` and \`empty\` pages carry the
   class, and so does every idle page an app fills a chat slot with (lotsman's \`window.blp\`). It stays
   here because the rule belongs to the surface whose empty states it sizes. */
.lotsman-calm image.icon {
  -gtk-icon-size: 64px;
}

/* The title on a tool or thought row: one step under the body size and at its weight. It was
   \`heading\`, then 500 — either made a tool's name louder than the agent's sentence under it. The
   icon is what marks the row as machinery. */
.lotsman-tool-title {
  font-size: 0.9em;
  font-weight: normal;
}

/* A tool line that carries only a status. No inset: the rows around it are frameless and stand in
   the text column, so this one does too — its icon under theirs is what makes a lone "Done" read as
   the end of the call above it rather than as an orphan. */
.lotsman-tool-status {
  padding: 2px 0;
}

/* A usage bar near or at its limit (usage-indicator.ts), in the theme's own colours. Adwaita has no error
   offset, and its rule for every filled block comes after the one for \`low\`, so that one is said again. */
levelbar block.low.filled {
  background-color: @warning_bg_color;
}
levelbar block.lotsman-error {
  background-color: @error_bg_color;
}

/* The talk view (\`talk-view.ts\`): made to be read from an arm's length and hit without looking. The person's words
   wear the bubble they have in the text. */
.lotsman-talk-control {
  padding: 0;
  border-radius: 28px;
}
.lotsman-talk-control:focus-visible {
  outline-width: 3px;
}
.lotsman-talk-state {
  font-weight: 700;
  font-size: 1.1em;
}
.lotsman-talk-tap {
  font-size: 0.9em;
}
.lotsman-talk-state.is-open {
  color: var(--error-color);
}
.lotsman-talk-heard {
  border-radius: 22px;
  padding: 10px 18px;
}
.lotsman-talk-small {
  font-size: 1.1em;
}
.lotsman-talk-words {
  line-height: 1.3;
}
.lotsman-talk-words.is-large {
  font-size: 1.75em;
  font-weight: 600;
}
.lotsman-talk-words.is-middle {
  font-size: 1.35em;
  font-weight: 600;
}
.lotsman-talk-words.is-small {
  font-size: 1.1em;
}
.lotsman-talk-mark {
  border-radius: 999px;
  min-width: 34px;
  min-height: 34px;
  border: 3px solid var(--window-bg-color);
}
.lotsman-talk-mark.is-calm {
  background-color: mix(var(--window-bg-color), var(--window-fg-color), 0.16);
}
.lotsman-talk-mark.is-open {
  background-color: var(--error-bg-color);
  color: var(--error-fg-color);
}
.lotsman-talk-mark.is-warn {
  background-color: var(--warning-bg-color);
  color: var(--warning-fg-color);
}
.lotsman-talk-switch {
  min-height: 44px;
}
`.trim();

/** Class names the widget's files use, exported so a typo is a compile error rather than plain text. */
export const CSS = {
  transcriptText: 'lotsman-transcript-text',
  gateInput: 'gate-input',
  gap: 'lotsman-gap',
  turnNote: 'lotsman-turn-note',
  workingDot: 'lotsman-working-dot',
  workingDotLit: 'lotsman-working-dot-lit',
  toolRow: 'lotsman-tool-row',
  toolRowOpens: 'lotsman-tool-row-opens',
  bubble: 'lotsman-bubble',
  bubbleUser: 'lotsman-bubble-user',
  talkControl: 'lotsman-talk-control',
  talkState: 'lotsman-talk-state',
  talkTap: 'lotsman-talk-tap',
  talkHeard: 'lotsman-talk-heard',
  talkSmall: 'lotsman-talk-small',
  talkWords: 'lotsman-talk-words',
  talkMark: 'lotsman-talk-mark',
  talkSwitch: 'lotsman-talk-switch',
  agentText: 'lotsman-agent-text',
  answerHead: 'lotsman-answer-head',
  mdCopy: 'lotsman-md-copy',
  mdHeading: 'lotsman-md-heading',
  mdQuote: 'lotsman-md-quote',
  mdRule: 'lotsman-md-rule',
  mdTask: 'lotsman-md-task',
  mdCard: 'lotsman-md-card',
  fragment: 'lotsman-fragment',
  fragmentInset: 'lotsman-fragment-inset',
  fragmentSummary: 'lotsman-fragment-summary',
  fragmentValue: 'lotsman-fragment-value',
  fragmentHead: 'lotsman-fragment-head',
  fragmentFollows: 'lotsman-fragment-follows',
  fragmentButton: 'lotsman-fragment-button',
  /** One field with its label. While the focus is in it, the transcript stays where it is. */
  formField: 'lotsman-form-field',
  formEntry: 'lotsman-form-entry',
  formStep: 'lotsman-form-step',
  formOption: 'lotsman-form-option',
  formProblem: 'lotsman-form-problem',
  formCalendar: 'lotsman-form-calendar',
  formSent: 'lotsman-form-sent',
  slider: 'lotsman-slider',
  chart: 'lotsman-chart',
  chartSwitch: 'lotsman-chart-switch',
  fragmentTable: 'lotsman-fragment-table',
  mdCodeHead: 'lotsman-md-code-head',
  mdCode: 'lotsman-md-code',
  mdCell: 'lotsman-md-cell',
  mdTableHead: 'lotsman-md-table-head',
  mdTableRow: 'lotsman-md-table-row',
  mdTableEntry: 'lotsman-md-table-entry',
  note: 'lotsman-note',
  noteError: 'lotsman-note-error',
  /** A menu row that cannot be used: its name is dim, its reason stays readable. */
  rowOff: 'lotsman-row-off',
  disclosureBody: 'lotsman-disclosure-body',
  disclosureCode: 'lotsman-disclosure-code',
  thought: 'lotsman-thought',
  menuButton: 'lotsman-menu-button',
  composerBar: 'lotsman-composer-bar',
  optionsButton: 'lotsman-options-button',
  usageLine: 'lotsman-usage-line',
  queuedMessage: 'lotsman-queued-message',
  menuDetail: 'lotsman-menu-detail',
  pill: 'lotsman-pill',
  toolCard: 'lotsman-tool-card',
  mediaStrip: 'lotsman-media-strip',
  mediaTile: 'lotsman-media-tile',
  mediaThumb: 'lotsman-media-thumb',
  mediaFile: 'lotsman-media-file',
  imageChip: 'lotsman-image-chip',
  imageChipRemove: 'lotsman-image-chip-remove',
  messageImage: 'lotsman-message-image',
  toolTitle: 'lotsman-tool-title',
  toolStatus: 'lotsman-tool-status',
  confirmCard: 'lotsman-confirm-card',
  cardQuietAction: 'lotsman-card-quiet-action',
  confirmClosed: 'lotsman-confirm-closed',
  confirmDetail: 'lotsman-confirm-detail',
  calm: 'lotsman-calm',
  dim: DIM,
  title: TITLE,
  mono: MONO,
} as const;

const installedOn = new WeakSet<Gdk.Display>();

/** Load the widget's sheet on the default display, once. Called by `LotsmanChat`; idempotent. */
export function installWidgetCss(): void {
  const display = Gdk.Display.get_default();
  if (!display || installedOn.has(display)) return;
  installedOn.add(display);
  const provider = new Gtk.CssProvider();
  provider.load_from_string(WIDGET_CSS);
  Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}
