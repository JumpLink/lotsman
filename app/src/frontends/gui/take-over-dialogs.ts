/**
 * What a move between devices asks the person (ADR 0040). On the taking device: whether to accept what
 * the old agent reported, whether a folder this device never worked in may be used, and which folder to
 * use when the old one is not here. On the device the session leaves, when it starts the move: where to,
 * and whether to go on with the agent's report.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { deviceLookLabel, mcpTitle } from '@lotsman/core';

import type { MoveTarget } from '../../core/session-offer.ts';
import { _, fmt } from '../../i18n.ts';
import { deviceRowIcon } from './device-icon.ts';

const ACCEPT = 'accept';
const DECLINE = 'decline';

/** Ask in a dialog; resolves with the response id, `fallback` when it is closed some other way. */
function ask(
  parent: Gtk.Widget,
  dialog: Adw.AlertDialog,
  responses: readonly [string, string][],
  fallback: string,
  suggested?: string,
  /** Close it, as `fallback`, after this long. */
  closeAfterMs?: number,
): Promise<string> {
  return new Promise((resolve) => {
    const timer = closeAfterMs === undefined ? null : setTimeout(() => dialog.close(), closeAfterMs);
    for (const [id, label] of responses) dialog.add_response(id, label);
    if (suggested) dialog.set_response_appearance(suggested, Adw.ResponseAppearance.SUGGESTED);
    dialog.set_close_response(fallback);
    dialog.set_default_response(fallback);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
      if (timer !== null) clearTimeout(timer);
      resolve(response);
    });
    dialog.present(parent);
  });
}

/**
 * The card of the hand-over round: what the old agent reported (or that no round ran), to accept or to
 * decline. The report is the other agent's own words, shown as text and nothing else.
 */
export function askTakeOver(
  parent: Gtk.Widget,
  from: string,
  report: string | null,
): Promise<'accept' | 'decline'> {
  return askReport(
    parent,
    fmt(_('Continue the session from {device} here?'), { device: from }),
    report?.trim() || _('No hand-over was asked for. What the other device did not save will not be here.'),
    _('Continue here'),
  );
}

/**
 * Another device moves a session here, and the person here wants to be asked first. After `closeAfterMs`
 * the card closes as a no: the reservation it is about has run out.
 */
export function askOffered(
  parent: Gtk.Widget,
  from: string,
  title: string,
  report: string | null,
  closeAfterMs: number,
): Promise<'accept' | 'decline'> {
  return askReport(
    parent,
    fmt(_('{device} wants to move “{title}” here'), { device: from, title }),
    report?.trim() || _('It comes without a report. What the other device did not save will not be here.'),
    _('Continue here'),
    closeAfterMs,
  );
}

/** The same card on the device the session leaves, after the round ran there. */
export function askMoveAway(
  parent: Gtk.Widget,
  to: string,
  report: string | null,
): Promise<'accept' | 'decline'> {
  return askReport(
    parent,
    fmt(_('Move the session to {device}?'), { device: to }),
    report?.trim() || _('The agent wrote no report. What is not saved here will not be there.'),
    _('Move'),
  );
}

async function askReport(
  parent: Gtk.Widget,
  heading: string,
  body: string,
  accept: string,
  closeAfterMs?: number,
): Promise<'accept' | 'decline'> {
  const dialog = new Adw.AlertDialog({ heading, body });
  dialog.set_body_use_markup(false);
  const answer = await ask(
    parent,
    dialog,
    [
      [DECLINE, _('Not now')],
      [ACCEPT, accept],
    ],
    DECLINE,
    ACCEPT,
    closeAfterMs,
  );
  return answer === ACCEPT ? 'accept' : 'decline';
}

/** A folder this device has not worked in is named by the other device: the person says yes or no. */
export async function askFolderAllowed(parent: Gtk.Widget, folder: string): Promise<boolean> {
  const dialog = new Adw.AlertDialog({
    heading: _('Let the agent work in this folder?'),
    body: fmt(
      _('The other device wants the agent to work in {folder}. Nothing on this device has worked there yet.'),
      { folder },
    ),
  });
  dialog.set_body_use_markup(false);
  const answer = await ask(
    parent,
    dialog,
    [
      [DECLINE, _('Cancel')],
      [ACCEPT, _('Allow')],
    ],
    DECLINE,
  );
  return answer === ACCEPT;
}

/** The session had MCP servers that are off by default here (ADR 0052). A no moves it without them. */
export async function askServersAllowed(parent: Gtk.Widget, names: readonly string[]): Promise<boolean> {
  const dialog = new Adw.AlertDialog({
    heading: _('Give the Session These MCP Servers?'),
    body: fmt(
      _('It had {names} on the other device. Here they are off by default. Without them it still moves.'),
      { names: names.map(mcpTitle).join(', ') },
    ),
  });
  dialog.set_body_use_markup(false);
  const answer = await ask(
    parent,
    dialog,
    [
      [DECLINE, _('Leave Off')],
      [ACCEPT, _('Switch On')],
    ],
    DECLINE,
  );
  return answer === ACCEPT;
}

/** The old folder is not on this device: pick another one (`Gtk.FileDialog`, a portal inside a Flatpak). */
export function chooseLocalFolder(parent: Gtk.Widget, missing: string): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = new Gtk.FileDialog({
      title: fmt(_('Choose the folder for {folder}'), { folder: missing }),
    });
    const root = parent.get_root();
    dialog.select_folder(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
      try {
        resolve(dialog.select_folder_finish(result)?.get_path() ?? null);
      } catch {
        resolve(null);
      }
    });
  });
}

export interface MoveChoice {
  readonly target: MoveTarget;
  /** Let the agent hand over first (one turn). */
  readonly round: boolean;
}

/**
 * Where a session goes. A device that lacks a right is shown greyed out with what to allow, so nobody
 * has to guess why it is missing. `null`: nothing was chosen.
 */
export async function askMoveTarget(
  parent: Gtk.Widget,
  title: string,
  agent: string,
  targets: readonly MoveTarget[],
): Promise<MoveChoice | null> {
  const dialog = new Adw.AlertDialog({
    heading: fmt(_('Move “{title}” to another device?'), { title }),
    body:
      targets.length === 0
        ? fmt(_('No paired device that is connected now runs {agent}.'), { agent })
        : _('The session continues there. Here it stays as a read-only copy. Files are not copied.'),
  });
  dialog.set_body_use_markup(false);
  if (targets.length === 0) {
    await ask(parent, dialog, [[DECLINE, _('Close')]], DECLINE);
    return null;
  }

  let chosen = targets.find((target) => target.problem === null) ?? null;
  const devices = new Gtk.ListBox({
    selectionMode: Gtk.SelectionMode.NONE,
    cssClasses: ['boxed-list'],
  });
  devices.update_property([Gtk.AccessibleProperty.LABEL], [_('Devices')]);
  let group: Gtk.CheckButton | null = null;
  for (const target of targets) {
    const check = new Gtk.CheckButton({ active: target === chosen, valign: Gtk.Align.CENTER });
    if (group) check.set_group(group);
    group ??= check;
    check.connect('toggled', () => {
      if (check.active) chosen = target;
    });
    const row = new Adw.ActionRow({
      useMarkup: false,
      sensitive: target.problem === null,
      activatableWidget: check,
    });
    // A device chose its own name: text, never markup. Set after `useMarkup`, which the constructor may
    // apply later than a title given beside it.
    row.title = target.name;
    row.subtitle = target.problem ?? (target.look ? deviceLookLabel(target.look) : '');
    row.add_prefix(deviceRowIcon(target.look));
    row.add_prefix(check);
    devices.append(row);
  }
  const round = new Adw.SwitchRow({
    title: _('Hand over first'),
    subtitle: _('The agent saves its work and reports what is open. This takes one turn.'),
    active: true,
  });
  const options = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
  options.append(round);
  const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
  box.append(devices);
  box.append(options);
  dialog.extraChild = box;

  const answered = ask(
    parent,
    dialog,
    [
      [DECLINE, _('Cancel')],
      [ACCEPT, _('Move')],
    ],
    DECLINE,
    ACCEPT,
  );
  // The responses exist once `ask` ran.
  dialog.set_response_enabled(ACCEPT, chosen !== null);
  const answer = await answered;
  return answer === ACCEPT && chosen ? { target: chosen, round: round.active } : null;
}

/**
 * The other device has accepted and is fetching the session; it may ask its person first. Returns the way
 * to close this once it is over. Hiding it changes nothing about the move.
 */
export function showMoving(parent: Gtk.Widget, to: string): () => void {
  const dialog = new Adw.AlertDialog({
    heading: fmt(_('Moving to {device}…'), { device: to }),
    body: fmt(_('{device} may ask for a yes or for a folder. The session stays here until it is there.'), {
      device: to,
    }),
  });
  dialog.set_body_use_markup(false);
  let open = true;
  void ask(parent, dialog, [[DECLINE, _('Hide')]], DECLINE).then(() => (open = false));
  return () => {
    if (open) dialog.force_close();
  };
}
