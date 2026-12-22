/**
 * An agent's answer as widgets, one per Markdown block (`core/markdown.ts` reads the text).
 *
 * **A growing answer keeps its widgets.** `MarkdownDocument` names the first block that changed; that
 * one is changed in place where its kind can (a longer label, one more table row or list item), later
 * ones are added, and everything before is not touched: no flicker, a selection in a finished block
 * stays, and a chunk costs its own block instead of the whole answer.
 *
 * **Markup only from `inlineMarkup`**, which escaped every agent byte. Code and its language, the two
 * strings that come here raw, are labels with `useMarkup: false` (see `transcript-view.ts`).
 *
 * A label with a long word (a path) may break inside it: the word would otherwise be the label's minimum
 * width, and so the window's. Only such a label (and headings, of which there are few, in large type),
 * because GTK measures `WORD_CHAR` by trying every break:
 * for all labels it took the first frame of a long conversation from 140 to 240 ms
 * (`app/tests/probes/long-transcript.ts`).
 */

import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, fmt, MarkdownDocument, type MarkdownBlock, type MarkdownListItem } from '@lotsman/core';

import { CSS } from './css.ts';
import { MarkdownTable } from './markdown-table.ts';

type Of<K extends MarkdownBlock['kind']> = Extract<MarkdownBlock, { kind: K }>;
/** Told of every selectable label as it is built (`TextGuard`). */
type OnLabel = (label: Gtk.Label) => void;

interface BlockWidget {
  readonly kind: MarkdownBlock['kind'];
  readonly widget: Gtk.Widget;
  /** Show the block as it is now, in place; `false` when the widget has to be built again. */
  update(block: MarkdownBlock): boolean;
}

/** How long a copy button says that it copied. */
const COPIED_MS = 1500;
/**
 * A word longer than this may break. At 360 px and with text enlarged 1.5 times, a shorter one fits;
 * a capital counts one and a half (`WINDOW_MIN_WIDTH_PX`).
 */
const WORD_MAX_CHARS = 20;
const LIST_INDENT_PX = 22;
/** Deeper levels of a list are drawn at this one: a phone has no room to indent them further. */
const LIST_DEPTH_MAX = 5;
/** What one level of a list takes from `WORD_MAX_CHARS`: about its indent in characters. */
const LIST_INDENT_CHARS = 2;
/** Adwaita's own type scale. An answer's `#` is a section of a chat, not the title of a window. */
const HEADING_CLASSES = ['title-2', 'title-3', 'title-4', 'heading', 'heading', 'heading'];

export class MarkdownView {
  readonly #document = new MarkdownDocument();
  readonly #column: BlockColumn;

  constructor(onLabel: OnLabel) {
    this.#column = new BlockColumn(onLabel);
  }

  get widget(): Gtk.Widget {
    return this.#column.widget;
  }

  update(text: string, streaming: boolean): void {
    const first = this.#document.update(text, streaming);
    this.#column.show(this.#document.blocks, first);
  }
}

class BlockColumn {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    cssClasses: [CSS.agentText, CSS.transcriptText],
  });
  readonly #onLabel: OnLabel;
  readonly #drawn: BlockWidget[] = [];

  constructor(onLabel: OnLabel) {
    this.#onLabel = onLabel;
  }

  /** Draw `blocks`, of which the ones before `first` are drawn already. */
  show(blocks: readonly MarkdownBlock[], first: number): void {
    let index = first;
    for (; index < blocks.length; index++) {
      const block = blocks[index]!;
      const drawn = this.#drawn[index];
      if (drawn?.kind !== block.kind || !drawn.update(block)) break;
    }
    for (const gone of this.#drawn.splice(index)) this.widget.remove(gone.widget);
    for (const block of blocks.slice(index)) {
      const drawn = buildBlock(block, this.#onLabel);
      this.#drawn.push(drawn);
      this.widget.append(drawn.widget);
    }
  }
}

function buildBlock(block: MarkdownBlock, onLabel: OnLabel): BlockWidget {
  switch (block.kind) {
    case 'text': {
      const label = markupLabel(block.markup, onLabel);
      return inPlace('text', label, (next) => {
        setMarkup(label, next.markup);
        return true;
      });
    }
    case 'heading':
      return buildHeading(block, onLabel);
    case 'list':
      return new ListWidget(block, onLabel);
    case 'code':
      return buildCode(block, onLabel);
    case 'table': {
      const table = new MarkdownTable(block, onLabel);
      return inPlace('table', table.widget, (next) => table.update(next));
    }
    case 'quote':
      return buildQuote(block, onLabel);
    case 'rule':
      return inPlace('rule', new Gtk.Separator({ cssClasses: [CSS.mdRule] }), () => true);
  }
}

/** A block widget from its update, which only ever sees blocks of its own kind (`BlockColumn.show`). */
function inPlace<K extends MarkdownBlock['kind']>(
  kind: K,
  widget: Gtk.Widget,
  update: (block: Of<K>) => boolean,
): BlockWidget {
  return { kind, widget, update: (block) => update(block as Of<K>) };
}

function markupLabel(
  markup: string,
  onLabel: OnLabel,
  extra: Partial<Gtk.Label.ConstructorProps> = {},
  wordMax = WORD_MAX_CHARS,
): Gtk.Label {
  const label = new Gtk.Label({ useMarkup: true, wrap: true, selectable: true, xalign: 0, ...extra });
  setMarkup(label, markup, wordMax);
  onLabel(label);
  return label;
}

const CAPITALS = /\p{Lu}/gu;

function setMarkup(label: Gtk.Label, markup: string, wordMax = WORD_MAX_CHARS): void {
  const words = markup.replace(/<[^>]*>/g, '').split(/\s+/);
  const breaks = words.some((word) => word.length + (word.match(CAPITALS)?.length ?? 0) / 2 > wordMax);
  label.wrapMode = breaks ? Pango.WrapMode.WORD_CHAR : Pango.WrapMode.WORD;
  label.label = markup;
}

function buildHeading(block: Of<'heading'>, onLabel: OnLabel): BlockWidget {
  const heading = {
    accessibleRole: Gtk.AccessibleRole.HEADING,
    cssClasses: [CSS.mdHeading, HEADING_CLASSES[block.level - 1] ?? 'heading'],
  };
  const label = markupLabel(block.markup, onLabel, heading, 0);
  label.update_property([Gtk.AccessibleProperty.LEVEL], [block.level]);
  return inPlace('heading', label, (next) => {
    if (next.level !== block.level) return false;
    setMarkup(label, next.markup, 0);
    return true;
  });
}

function buildQuote(block: Of<'quote'>, onLabel: OnLabel): BlockWidget {
  const column = new BlockColumn(onLabel);
  column.widget.add_css_class(CSS.mdQuote);
  column.widget.accessibleRole = Gtk.AccessibleRole.BLOCK_QUOTE;
  let shown = block.blocks;
  column.show(shown, 0);
  return inPlace('quote', column.widget, (next) => {
    const changed = next.blocks.findIndex(
      (each, i) => each.kind !== shown[i]?.kind || each.source !== shown[i]?.source,
    );
    column.show(next.blocks, changed < 0 ? next.blocks.length : changed);
    shown = next.blocks;
    return true;
  });
}

const drawnDepth = (item: MarkdownListItem): number => Math.min(item.depth, LIST_DEPTH_MAX);
const itemWordMax = (item: MarkdownListItem): number => WORD_MAX_CHARS - drawnDepth(item) * LIST_INDENT_CHARS;

/**
 * Items with a hanging indent: the marker in a column of its own, the text beside it. Pango can only
 * indent a whole label, so an item is two widgets.
 */
class ListWidget implements BlockWidget {
  readonly kind = 'list';
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 4,
    accessibleRole: Gtk.AccessibleRole.LIST,
  });
  readonly #onLabel: OnLabel;
  #items: readonly MarkdownListItem[] = [];
  readonly #rows: { row: Gtk.Box; text: Gtk.Label; number: Gtk.Label | null }[] = [];

  constructor(block: Of<'list'>, onLabel: OnLabel) {
    this.#onLabel = onLabel;
    this.update(block);
  }

  update(block: MarkdownBlock): boolean {
    if (block.kind !== 'list') return false;
    const { items } = block;
    let keep = 0;
    for (; keep < this.#rows.length; keep++) {
      const before = this.#items[keep];
      const after = items[keep];
      if (!after || before?.depth !== after.depth || before.marker !== after.marker) break;
      if (before.markup !== after.markup) setMarkup(this.#rows[keep]!.text, after.markup, itemWordMax(after));
    }
    for (const { row } of this.#rows.splice(keep)) this.widget.remove(row);
    for (const item of items.slice(keep)) this.#add(item);
    this.#items = items;
    // Numbers of one level end at one edge, so "9." and "10." start their texts at the same place.
    const widest = new Map<number, number>();
    for (const { depth, marker } of items)
      if (/\d/.test(marker)) widest.set(depth, Math.max(widest.get(depth) ?? 2, marker.length));
    this.#rows.forEach(({ number }, i) => {
      if (number) number.widthChars = widest.get(items[i]!.depth) ?? 2;
    });
    return true;
  }

  #add(item: MarkdownListItem): void {
    const row = new Gtk.Box({
      spacing: 8,
      marginStart: 2 + drawnDepth(item) * LIST_INDENT_PX,
      accessibleRole: Gtk.AccessibleRole.LIST_ITEM,
    });
    const text = markupLabel(item.markup, this.#onLabel, { hexpand: true, yalign: 0 }, itemWordMax(item));
    let number: Gtk.Label | null = null;
    if (item.marker === 'todo' || item.marker === 'done') {
      const done = item.marker === 'done';
      const box = new Gtk.Image({
        iconName: done ? 'checkbox-checked-symbolic' : 'checkbox-symbolic',
        valign: Gtk.Align.START,
        cssClasses: [CSS.mdTask, ...(done ? ['accent'] : [CSS.dim])],
      });
      box.update_property([Gtk.AccessibleProperty.LABEL], [done ? _('Done') : _('Not done')]);
      row.append(box);
    } else {
      const marker = new Gtk.Label({
        label: item.marker,
        useMarkup: false,
        xalign: 1,
        yalign: 0,
        cssClasses: [CSS.dim, 'numeric'],
      });
      if (item.marker !== '•') number = marker;
      row.append(marker);
    }
    row.append(text);
    this.#rows.push({ row, text, number });
    this.widget.append(row);
  }
}

/** Code in a card: its language, a copy button, and lines that scroll sideways instead of wrapping. */
function buildCode(block: Of<'code'>, onLabel: OnLabel): BlockWidget {
  let { text } = block;
  const { language } = block;
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    accessibleRole: Gtk.AccessibleRole.GROUP,
    overflow: Gtk.Overflow.HIDDEN,
    cssClasses: ['card', CSS.mdCard],
  });
  const name = language === '' ? _('Code') : fmt(_('Code: {language}'), { language });
  card.update_property([Gtk.AccessibleProperty.LABEL], [name]);

  const head = new Gtk.Box({ cssClasses: [CSS.mdCodeHead] });
  head.append(
    new Gtk.Label({
      label: language === '' ? _('Code') : language,
      useMarkup: false,
      xalign: 0,
      hexpand: true,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: ['caption', CSS.dim],
    }),
  );
  head.append(copyButton(_('Copy code'), () => text));
  card.append(head);

  const body = new Gtk.Label({
    label: text,
    useMarkup: false,
    selectable: true,
    xalign: 0,
    yalign: 0,
    cssClasses: [CSS.mono, CSS.mdCode],
  });
  onLabel(body);
  card.append(
    new Gtk.ScrolledWindow({
      child: body,
      hscrollbarPolicy: Gtk.PolicyType.AUTOMATIC,
      vscrollbarPolicy: Gtk.PolicyType.NEVER,
      propagateNaturalHeight: true,
    }),
  );
  return inPlace('code', card, (next) => {
    if (next.language !== language) return false;
    if (next.text !== text) body.label = text = next.text;
    return true;
  });
}

/** A flat icon button that puts `text()` on the clipboard and says so, by icon and to a screen reader. */
export function copyButton(label: string, text: () => string): Gtk.Button {
  const button = new Gtk.Button({
    iconName: 'edit-copy-symbolic',
    tooltipText: label,
    valign: Gtk.Align.CENTER,
    cssClasses: ['flat', CSS.dim, CSS.mdCopy],
  });
  button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  let timer = 0;
  button.connect('clicked', () => {
    button.get_clipboard().set(text());
    button.iconName = 'object-select-symbolic';
    button.announce(_('Copied'), Gtk.AccessibleAnnouncementPriority.MEDIUM);
    if (timer) GLib.source_remove(timer);
    timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COPIED_MS, () => {
      timer = 0;
      button.iconName = 'edit-copy-symbolic';
      return GLib.SOURCE_REMOVE;
    });
  });
  return button;
}
