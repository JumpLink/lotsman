/**
 * The agent's slash commands on screen: the strip of suggestions over the entry while `/name` is typed,
 * and the full list behind the composer's `/` button for a person who does not know to type it.
 *
 * **This file draws; `core/slash-commands.ts` decides** what matches, in what order, and whether a tap
 * sends or fills the entry. Both surfaces hand the picked command back and do nothing with it
 * themselves: the composer owns the entry and the one send path. ADR 0018.
 *
 * **Every label says `useMarkup: false`**: names and descriptions are the agent's words, and Pango
 * would read a `<target>` in a hint as a tag.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { _, matchCommands, type SlashCommand } from '@lotsman/core';
import { openMenu, rootPage } from './config-row.ts';
import { boxedList } from './menu-rows.ts';

/** A row of either surface: `/name` and the agent's description; the hint, when there is one, after it. */
function commandRow(command: SlashCommand, lines: number): Adw.ActionRow {
  const subtitle = command.hint === null ? command.description : `${command.description} · ${command.hint}`;
  const row = new Adw.ActionRow({
    title: `/${command.name}`,
    subtitle,
    useMarkup: false,
    activatable: true,
    titleLines: 1,
    subtitleLines: lines,
  });
  // Read as what a tap does, since the sends-or-fills difference is not visible on the row.
  row.update_property(
    [Gtk.AccessibleProperty.DESCRIPTION],
    [command.hint === null ? _('Runs the command') : _('Puts the command into the message field')],
  );
  return row;
}

/**
 * The suggestions over the entry. **Inline, not a popover**: a popover takes the focus from the entry,
 * and on a phone that closes the on-screen keyboard after every letter typed.
 */
export class CommandStrip {
  readonly widget: Gtk.Revealer;
  readonly #list = boxedList();
  readonly #onPick: (command: SlashCommand) => void;

  constructor(onPick: (command: SlashCommand) => void) {
    this.#onPick = onPick;
    this.widget = new Gtk.Revealer({
      child: this.#list,
      transitionType: Gtk.RevealerTransitionType.SLIDE_UP,
      transitionDuration: 120,
      revealChild: false,
    });
    this.#list.update_property([Gtk.AccessibleProperty.LABEL], [_('Agent commands')]);
  }

  /** The matches to show; `[]` hides the strip. Rebuilt, not diffed: it is a handful of rows. */
  show(commands: readonly SlashCommand[]): void {
    this.#list.remove_all();
    for (const command of commands) {
      const row = commandRow(command, 1);
      row.connect('activated', () => this.#onPick(command));
      this.#list.append(row);
    }
    this.widget.revealChild = commands.length > 0;
  }

  get visible(): boolean {
    return this.widget.revealChild;
  }
}

/**
 * The whole list over `anchor` (popover on a wide window, bottom sheet on a phone), with a search
 * field, since an agent with skills announces a hundred commands.
 */
export function openCommandMenu(
  anchor: Gtk.Widget,
  commands: readonly SlashCommand[],
  onPick: (command: SlashCommand) => void,
): void {
  openMenu(anchor, (close, nav) => {
    const search = new Gtk.SearchEntry({ placeholderText: _('Search commands') });
    const list = boxedList();
    list.set_placeholder(
      new Gtk.Label({
        label: _('No matching command'),
        useMarkup: false,
        marginTop: 12,
        marginBottom: 12,
        cssClasses: ['dim-label'],
      }),
    );
    const rows = new Map<Gtk.ListBoxRow, string>();
    for (const command of commands) {
      const row = commandRow(command, 2);
      row.connect('activated', () => {
        close();
        onPick(command);
      });
      rows.set(row, command.name);
      list.append(row);
    }
    let shown = new Set(commands.map((command) => command.name));
    list.set_filter_func((row) => shown.has(rows.get(row) ?? ''));
    search.connect('search-changed', () => {
      shown = new Set(matchCommands(commands, search.text).map((command) => command.name));
      list.invalidate_filter();
    });
    const body = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
    body.append(
      new Gtk.Label({
        label: _('Agent commands'),
        useMarkup: false,
        xalign: 0,
        cssClasses: ['heading'],
      }),
    );
    body.append(search);
    body.append(list);
    nav.add(rootPage(body));
  });
}
