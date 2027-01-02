/**
 * What copying settings to another device shows (ADR 0070): on the device that has them what travels, then that
 * the other one is asked; on the device that gets them the card with every change, before anything is applied.
 *
 * What came from the other device is text here, never markup. No key is ever shown, only whose it is.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { VENDOR_NAMES, type SpeechVendor } from '@lotsman/core';

import { describeSettings, keyNames } from '../../core/settings-copy.ts';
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
  const lines = describeSettings(stock.settings);
  const { keys } = stock;
  if (lines.length === 0 && keys.length === 0) {
    const nothing = new Adw.AlertDialog({
      heading: _('Nothing to Copy'),
      body: _(
        'You have not changed anything about speaking and listening on this device, and no API key is stored.',
      ),
    });
    await show(parent, nothing, { no: _('Close') }).answer;
    return null;
  }
  const dialog = new Adw.AlertDialog({
    heading: fmt(_('Copy Settings to {device}?'), { device: to }),
    body: _('The other device shows what would change, and waits for a yes there.'),
  });
  const speech = textRow(
    new Adw.SwitchRow({ active: lines.length > 0, sensitive: lines.length > 0, subtitleLines: 0 }),
    _('Speaking and listening'),
    lines.length === 0 ? _('Nothing changed here') : shortened(lines),
  );
  const withKeys = textRow(
    new Adw.SwitchRow({ active: keys.length > 0, visible: keys.length > 0 }),
    fmt(_n('With {n} API key', 'With {n} API keys', keys.length), { n: keys.length }),
    keyNames(keys),
  );
  dialog.extraChild = list([speech, withKeys], _('What is copied'));
  const shown = show(parent, dialog, { no: _('Cancel'), yes: _('Copy Settings') });
  const follow = (): void => dialog.set_response_enabled(YES, speech.active || withKeys.active);
  speech.connect('notify::active', follow);
  withKeys.connect('notify::active', follow);
  if (!(await shown.answer)) return null;
  return { settings: speech.active ? stock.settings : {}, keys: withKeys.active ? keys : [] };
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
  const added = card.newKeys.map((vendor) =>
    textRow(new Adw.ActionRow(), keyTitle(vendor), _('New in the keyring')),
  );
  const replace = card.storedKeys.map((vendor) => ({
    vendor,
    row: textRow(
      new Adw.SwitchRow(),
      fmt(_('Replace the {service} API key'), { service: VENDOR_NAMES[vendor] }),
      _('One is stored here already'),
    ),
  }));
  const leftOut =
    card.leftOut.length > 0
      ? [
          textRow(
            new Adw.ActionRow({ subtitleLines: 0 }),
            _('Left out'),
            fmt(_('This Lotsman does not know it or cannot use it: {names}'), {
              names: card.leftOut.join(', '),
            }),
          ),
        ]
      : [];
  // The keys first: on a phone the end of the list has to be scrolled to.
  dialog.extraChild = list(
    [...replace.map(({ row }) => row), ...added, ...changes, ...leftOut],
    _('What would change'),
  );
  const shown = show(parent, dialog, { no: _('Not Now'), yes: _('Use Them Here') });
  if (changes.length + added.length === 0) {
    const follow = (): void =>
      dialog.set_response_enabled(
        YES,
        replace.some(({ row }) => row.active),
      );
    for (const { row } of replace) row.connect('notify::active', follow);
    follow();
  }
  const timer = setTimeout(shown.close, closeAfterMs);
  const yes = await shown.answer;
  clearTimeout(timer);
  return yes ? { replaceKeys: replace.flatMap(({ vendor, row }) => (row.active ? [vendor] : [])) } : null;
}

const keyTitle = (vendor: SpeechVendor): string =>
  fmt(_('{service} API key'), { service: VENDOR_NAMES[vendor] });
