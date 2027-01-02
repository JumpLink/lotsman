/**
 * What copying settings to another device shows (ADR 0070): on the device that has them what travels, then that
 * the other one is asked; on the device that gets them the card with every change, before anything is applied.
 *
 * What came from the other device is text here, never markup. No key is ever shown, only whose it is.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { isVendorKey, keyNames, type CopyKey } from '../../core/copied-servers.ts';
import { describeSettings, inGroup, raisesIn, type CopyField } from '../../core/settings-copy.ts';
import type { CopyCard, CopyOutcome, CopySent, CopyStock, CopyYes } from '../../core/settings-copy-desk.ts';
import { missingWords } from '../../core/settings-copy-desk.ts';
import { _, _n, fmt } from '../../i18n.ts';

const YES = 'yes';
const NO = 'no';

/** More settings than this are counted in the one line that describes them. */
const NAMED_MAX = 3;

interface Shown {
  readonly answer: Promise<boolean>;
  readonly close: () => void;
}

/** A dialog that resolves with whether `yes` was chosen; closing it is a no. */
function show(
  parent: Gtk.Widget,
  dialog: Adw.AlertDialog,
  labels: { readonly no: string; readonly yes?: string },
): Shown {
  dialog.set_body_use_markup(false);
  dialog.add_response(NO, labels.no);
  if (labels.yes !== undefined) {
    dialog.add_response(YES, labels.yes);
    dialog.set_response_appearance(YES, Adw.ResponseAppearance.SUGGESTED);
  }
  dialog.set_close_response(NO);
  dialog.set_default_response(NO);
  let settle!: (isYes: boolean) => void;
  const answer = new Promise<boolean>((resolve) => (settle = resolve));
  dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => settle(response === YES));
  dialog.present(parent);
  // Settled by hand too: a dialog whose window is gone sends no response any more.
  const close = (): void => {
    dialog.force_close();
    settle(false);
  };
  return { answer, close };
}

function list(rows: readonly Gtk.Widget[], label: string): Gtk.ListBox {
  const box = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
  box.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  for (const row of rows) box.append(row);
  return box;
}

/** Title and subtitle are set after `useMarkup`, which the constructor may apply later than what is given beside it. */
function textRow<Row extends Adw.ActionRow>(row: Row, title: string, subtitle: string): Row {
  row.useMarkup = false;
  row.title = title;
  row.subtitle = subtitle;
  return row;
}

/** What is copied to `to`, with a switch for the keys. `null`: nothing was chosen. */
export async function askWhatToCopy(
  parent: Gtk.Widget,
  to: string,
  stock: CopyStock,
): Promise<CopyStock | null> {
  const { servers } = stock;
  if (Object.keys(stock.settings).length + servers.length + stock.keys.length === 0) {
    const nothing = new Adw.AlertDialog({
      heading: _('Nothing to Copy'),
      body: _('Everything on this device is as Lotsman came, and no MCP server and no key is stored.'),
    });
    await show(parent, nothing, { no: _('Close') }).answer;
    return null;
  }
  const dialog = new Adw.AlertDialog({
    heading: fmt(_('Copy Settings to {device}?'), { device: to }),
    body: _('The other device shows what would change, and waits for a yes there.'),
  });
  const groups = [
    { group: 'speech', title: _('Speaking and listening') },
    { group: 'agents', title: _('Agents and models') },
    { group: 'other', title: _('Other preferences') },
  ] as const;
  const switches = groups.flatMap(({ group, title }) => {
    const settings = inGroup(stock.settings, group);
    const words = describeSettings(settings);
    if (words.length === 0) return [];
    const row = textRow(new Adw.SwitchRow({ active: true, subtitleLines: 0 }), title, shortened(words));
    return [{ row, settings }];
  });
  // Never in passing: agents that act without a question are asked about here as well as there.
  const raises = raisesIn(stock.settings);
  if (Object.keys(raises).length > 0) {
    const row = textRow(
      new Adw.SwitchRow({ subtitleLines: 0 }),
      _('Auto: agents read and edit without asking'),
      describeSettings(raises).join('\n'),
    );
    switches.push({ row, settings: raises });
  }
  const mcp = textRow(
    new Adw.SwitchRow({ active: servers.length > 0, visible: servers.length > 0, subtitleLines: 0 }),
    _('MCP servers'),
    servers.map(({ name }) => name).join(', '),
  );
  const withKeys = new Adw.SwitchRow({ active: true, subtitleLines: 0 });
  // The key of an MCP server goes with it, or not at all.
  const keys = (): CopyKey[] => stock.keys.filter((key) => mcp.active || isVendorKey(key));
  const follow = (): void => {
    const { length } = keys();
    textRow(
      withKeys,
      fmt(_n('With {n} API key', 'With {n} API keys', length), { n: length }),
      keyNames(keys()),
    );
    withKeys.visible = length > 0;
    dialog.set_response_enabled(
      YES,
      switches.some(({ row }) => row.active) || mcp.active || (withKeys.active && length > 0),
    );
  };
  const rows = [
    ...switches.slice(0, 1).map(({ row }) => row),
    mcp,
    withKeys,
    ...switches.slice(1).map(({ row }) => row),
  ];
  dialog.extraChild = list(rows, _('What is copied'));
  const shown = show(parent, dialog, { no: _('Cancel'), yes: _('Copy Settings') });
  for (const row of rows) row.connect('notify::active', follow);
  follow();
  if (!(await shown.answer)) return null;
  return {
    settings: Object.assign({}, ...switches.flatMap(({ row, settings }) => (row.active ? [settings] : []))),
    servers: mcp.active ? servers : [],
    keys: withKeys.active ? keys() : [],
  };
}

function shortened(lines: readonly string[]): string {
  const more = lines.length - NAMED_MAX;
  if (more <= 0) return lines.join('\n');
  return [...lines.slice(0, NAMED_MAX), fmt(_n('and {n} more', 'and {n} more', more), { n: more })].join(
    '\n',
  );
}

/** Wait for the yes on the other device, then say how it went. */
export async function showCopying(
  parent: Gtk.Widget,
  to: string,
  sent: Extract<CopySent, { sent: true }>,
): Promise<void> {
  const waiting = show(
    parent,
    new Adw.AlertDialog({
      heading: fmt(_('Say Yes on {device}'), { device: to }),
      body: _('Lotsman shows there what would change. Nothing is copied before that.'),
    }),
    { no: _('Withdraw') },
  );
  let outcome: CopyOutcome | null = null;
  void waiting.answer.then(() => outcome === null && sent.withdraw());
  outcome = await sent.outcome;
  waiting.close();
  sayOutcome(parent, to, outcome);
}

export function sayOutcome(parent: Gtk.Widget, to: string, outcome: CopyOutcome): void {
  const isCopied = outcome.state === 'copied';
  const body = isCopied
    ? outcome.missing.length > 0
      ? missingWords(outcome.missing)
      : fmt(_('{device} uses them now.'), { device: to })
    : outcome.message;
  const heading = isCopied ? _('Settings Copied') : _('Nothing Was Copied');
  tell(parent, heading, body);
}

/** Something to read at leisure, with nothing to decide. */
export function tell(parent: Gtk.Widget, heading: string, body: string): void {
  void show(parent, new Adw.AlertDialog({ heading, body }), { no: _('Close') });
}

/** The card on the device that gets the settings. Closes as a no after `closeAfterMs`. */
export async function askForCopy(
  parent: Gtk.Widget,
  card: CopyCard,
  closeAfterMs: number,
): Promise<CopyYes | null> {
  const withoutKeyring = fmt(
    _('This device has no keyring, so the API keys for {services} do not come along.'),
    { services: keyNames(card.noKeyring) },
  );
  const dialog = new Adw.AlertDialog({
    heading: fmt(_('{device} wants to copy settings here'), { device: card.from }),
    body: [...(card.noKeyring.length > 0 ? [withoutKeyring] : []), _('This would change:')].join('\n\n'),
  });
  const changes = card.changes.map(({ title, from, to }) =>
    textRow(new Adw.ActionRow({ subtitleLines: 0 }), title, fmt(_('{from} → {to}'), { from, to })),
  );
  const raises = card.raises.map(({ field, title, from, to }) => ({
    field,
    row: textRow(
      new Adw.SwitchRow({ subtitleLines: 0 }),
      title,
      `${fmt(_('{from} → {to}'), { from, to })}\n${_('Agents here would read and edit without asking you.')}`,
    ),
  }));
  const servers = card.servers.map(({ name, words, was, off }) => ({
    name,
    row: textRow(
      new Adw.SwitchRow({ active: was === null, subtitleLines: 0 }),
      fmt(was === null ? _('MCP server {name}') : _('Replace the MCP server {name}'), { name }),
      [
        ...(was === null
          ? [words]
          : [fmt(_('Here: {words}'), { words: was }), fmt(_('New: {words}'), { words })]),
        ...(off === null ? [] : [off]),
      ].join('\n'),
    ),
  }));
  const added = card.newKeys.map((key) =>
    textRow(new Adw.ActionRow(), keyTitle(key), _('New in the keyring')),
  );
  const replace = card.storedKeys.map((key) => ({
    key,
    row: textRow(
      new Adw.SwitchRow(),
      fmt(_('Replace the {service} API key'), { service: keyNames([key]) }),
      _('One is stored here already'),
    ),
  }));
  const without = [
    ...(card.notHere.length > 0
      ? [fmt(_('Not on this device: {names}'), { names: card.notHere.join(', ') })]
      : []),
    ...(card.leftOut.length > 0
      ? [
          fmt(_('This Lotsman does not know it or cannot use it: {names}'), {
            names: card.leftOut.join(', '),
          }),
        ]
      : []),
  ];
  const leftOut =
    without.length > 0
      ? [textRow(new Adw.ActionRow({ subtitleLines: 0 }), _('Left out'), without.join('\n'))]
      : [];
  // What runs here and the keys first: on a phone the end of the list has to be scrolled to.
  dialog.extraChild = list(
    [
      ...raises.map(({ row }) => row),
      ...servers.map(({ row }) => row),
      ...replace.map(({ row }) => row),
      ...added,
      ...changes,
      ...leftOut,
    ],
    _('What would change'),
  );
  const shown = show(parent, dialog, { no: _('Not Now'), yes: _('Use Them Here') });
  if (changes.length + added.length === 0) {
    const choices = [...raises, ...servers, ...replace];
    const follow = (): void =>
      dialog.set_response_enabled(
        YES,
        choices.some(({ row }) => row.active),
      );
    for (const { row } of choices) row.connect('notify::active', follow);
    follow();
  }
  const timer = setTimeout(shown.close, closeAfterMs);
  const yes = await shown.answer;
  clearTimeout(timer);
  if (!yes) return null;
  return {
    raises: raises.flatMap(({ field, row }): CopyField[] => (row.active ? [field] : [])),
    servers: servers.flatMap(({ name, row }) => (row.active ? [name] : [])),
    replaceKeys: replace.flatMap(({ key, row }) => (row.active ? [key] : [])),
  };
}

const keyTitle = (key: CopyKey): string => fmt(_('{service} API key'), { service: keyNames([key]) });
