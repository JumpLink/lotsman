/** The list and the row that picks a value, for every menu of the composer (`config-row.ts`, `model-list.ts`). */
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

const CHECK_ICON = 'object-select-symbolic';

export function boxedList(): Gtk.ListBox {
  return new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
}

/** A row that picks a value: title, a one-line description, a check on the current one. */
export function choiceRow(title: string, description: string | null, checked: boolean): Adw.ActionRow {
  const row = new Adw.ActionRow({
    title,
    subtitle: description ?? '',
    useMarkup: false,
    activatable: true,
    titleLines: 1,
    subtitleLines: 1,
  });
  row.add_suffix(new Gtk.Image({ iconName: CHECK_ICON, visible: checked }));
  return row;
}
