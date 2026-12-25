// GENERATED from window.blp — do not edit. ADR 0088 says what these exports mean.
// Regenerate with `gjsify blueprint types`; `scripts/check-blueprint-sidecars.mjs` holds it.

import type Adw from 'gi://Adw?version=1';
import type Gtk from 'gi://Gtk?version=4.0';

/** The GtkBuilder XML this `.blp` compiles to. */
declare const xml: string;
export default xml;

/** The class `template $LotsmanMainWindow` defines. */
export declare const GTypeName: 'LotsmanMainWindow';

/**
 * Every id inside the template, in source order — what `registerClass` is given.
 *
 * A MUTABLE tuple, and the `readonly` is missing for a reason that is not ours: `@girs`
 * declares `GObject.MetaInfo['InternalChildren']` as `string[]`, so a `readonly` tuple is
 * refused at the call site with TS4104 and the consumer would have to spread it — the
 * boilerplate ADR 0088 exists to remove. The tuple still pins the exact ids and arity,
 * which is the property that matters. `status/open-todos/blueprint.md` carries the
 * upstream half.
 */
export declare const InternalChildren: [
  'toasts',
  'split',
  'sidebarPage',
  'sidebarNav',
  'listPage',
  'sidebarHost',
  'sidebarTitle',
  'searchButton',
  'searchBar',
  'searchEntry',
  'archivePage',
  'archiveHost',
  'contentPage',
  'chatHost',
  'contentHeader',
  'contentTitle',
  'parentButton',
  'noticeBanner',
  'archivedBanner',
  'archivedFolderHost',
];

/** The `_`-prefixed members GJS installs for them. Merge it into the class interface. */
export interface Children {
  _toasts: Adw.ToastOverlay;
  _split: Adw.NavigationSplitView;
  _sidebarPage: Adw.NavigationPage;
  _sidebarNav: Adw.NavigationView;
  _listPage: Adw.NavigationPage;
  _sidebarHost: Adw.Bin;
  _sidebarTitle: Adw.WindowTitle;
  _searchButton: Gtk.ToggleButton;
  _searchBar: Gtk.SearchBar;
  _searchEntry: Gtk.SearchEntry;
  _archivePage: Adw.NavigationPage;
  _archiveHost: Adw.Bin;
  _contentPage: Adw.NavigationPage;
  _chatHost: Adw.Bin;
  _contentHeader: Adw.HeaderBar;
  _contentTitle: Adw.WindowTitle;
  _parentButton: Gtk.Button;
  _noticeBanner: Adw.Banner;
  _archivedBanner: Adw.Banner;
  _archivedFolderHost: Adw.Bin;
}
