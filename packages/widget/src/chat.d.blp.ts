// GENERATED from chat.blp — do not edit. ADR 0088 says what these exports mean.
// Regenerate with `gjsify blueprint types`; `scripts/check-blueprint-sidecars.mjs` holds it.

import type Adw from 'gi://Adw?version=1';
import type Gtk from 'gi://Gtk?version=4.0';

/** The GtkBuilder XML this `.blp` compiles to. */
declare const xml: string;
export default xml;

/** The class `template $LotsmanChat` defines. */
export declare const GTypeName: 'LotsmanChat';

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
  'stack',
  'closedHost',
  'newChatCardHost',
  'checkingHost',
  'noAgentHost',
  'transcriptHost',
  'freeModelNotice',
  'freeModelLabel',
  'freeModelConnect',
  'freeModelDismiss',
  'talkModelNotice',
  'talkModelLabel',
  'talkModelBack',
  'talkModelDismiss',
  'limitNotice',
  'limitHeading',
  'limitBody',
  'limitAccountNote',
  'limitAccount',
  'limitAccountLabel',
  'limitConnect',
  'limitChooseModel',
  'limitDismiss',
  'folderNotice',
  'folderHeading',
  'folderBody',
  'folderProblem',
  'folderCreate',
  'folderChoose',
  'folderWithout',
  'setupNotice',
  'setupCommand',
  'setupStart',
  'adapterNotice',
  'adapterHeading',
  'adapterBody',
  'adapterRestart',
  'steerNotice',
  'steerLabel',
  'steerStop',
  'writeToParent',
  'compactionNotice',
  'compactionSpinner',
  'compactionFailed',
  'compactionLabel',
  'usageHost',
  'composerHost',
];

/** The `_`-prefixed members GJS installs for them. Merge it into the class interface. */
export interface Children {
  _stack: Gtk.Stack;
  _closedHost: Adw.Bin;
  _newChatCardHost: Adw.Bin;
  _checkingHost: Adw.Bin;
  _noAgentHost: Adw.Bin;
  _transcriptHost: Adw.Bin;
  _freeModelNotice: Gtk.Box;
  _freeModelLabel: Gtk.Label;
  _freeModelConnect: Gtk.Button;
  _freeModelDismiss: Gtk.Button;
  _talkModelNotice: Gtk.Box;
  _talkModelLabel: Gtk.Label;
  _talkModelBack: Gtk.Button;
  _talkModelDismiss: Gtk.Button;
  _limitNotice: Gtk.Box;
  _limitHeading: Gtk.Label;
  _limitBody: Gtk.Label;
  _limitAccountNote: Gtk.Label;
  _limitAccount: Gtk.Button;
  _limitAccountLabel: Gtk.Label;
  _limitConnect: Gtk.Button;
  _limitChooseModel: Gtk.Button;
  _limitDismiss: Gtk.Button;
  _folderNotice: Gtk.Box;
  _folderHeading: Gtk.Label;
  _folderBody: Gtk.Label;
  _folderProblem: Gtk.Label;
  _folderCreate: Gtk.Button;
  _folderChoose: Gtk.Button;
  _folderWithout: Gtk.Button;
  _setupNotice: Gtk.Box;
  _setupCommand: Gtk.Label;
  _setupStart: Gtk.Button;
  _adapterNotice: Gtk.Box;
  _adapterHeading: Gtk.Label;
  _adapterBody: Gtk.Label;
  _adapterRestart: Gtk.Button;
  _steerNotice: Gtk.Box;
  _steerLabel: Gtk.Label;
  _steerStop: Gtk.Button;
  _writeToParent: Gtk.Button;
  _compactionNotice: Gtk.Box;
  _compactionSpinner: Gtk.Spinner;
  _compactionFailed: Gtk.Image;
  _compactionLabel: Gtk.Label;
  _usageHost: Adw.Bin;
  _composerHost: Adw.Bin;
}
