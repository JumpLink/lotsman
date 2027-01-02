/**
 * Preferences → "Devices" (ADR 0030, plan 2.8): the paired devices, and pairing a new one.
 *
 * **This file only draws.** What a device is, what a switch does, what a pairing code says and when it
 * ends is `DeviceManager` (`@lotsman/core`), the same object `lotsman devices …` uses; the QR code is
 * `encodeQr` (`@lotsman/core`, tested against `qrencode`). Nothing here reads or writes a file.
 *
 * Built for 360 px: one expander row per device (its four rights, rename, revoke inside), the code as a
 * square picture over a wrapping text, no row wider than the screen.
 *
 * "Over the internet" (ADR 0059) is the relay: set up with one line, then a switch per device, off at first.
 *
 * A right is a switch **here, for that device**; pairing turns them all on (ADR 0030, amendment). A
 * revoked device keeps its row so it stays recognised and refused; its switches are off and disabled.
 *
 * "Copy Settings to…" (ADR 0070) sends what is set up here to a device that is connected, and "Undo" takes back what
 * another one sent here.
 *
 * Under the paste field, "Scan a code" reads the other device's code with the camera or from a picture
 * file (`qr-scanner.ts`, ADR 0033). A scanned text goes through `classifyScannedCode`: a pairing code
 * fills the field and the person confirms before pairing starts; anything else is shown as rejected.
 */

import { _, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  classifyScannedCode,
  DEVICE_RIGHTS,
  deviceLookLabel,
  deviceStatus,
  encodeQr,
  internetStatus,
  qrPixels,
  rightLabel,
  type DeviceLook,
  type DeviceManager,
  type DeviceView,
  type KeeperState,
  type PairingOffer,
  type RelayView,
} from '@lotsman/core';

import type { CopySent, CopyStock } from '../../core/settings-copy-desk.ts';
import { keyNames } from '../../core/copied-servers.ts';
import { titleOf } from '../../core/settings-copy.ts';
import type { LastCopy, UndoneCopy } from '../../core/settings-copy-undo.ts';
import { askWhatToCopy, sayOutcome, showCopying, tell } from './copy-dialogs.ts';
import { deviceRowIcon } from './device-icon.ts';
import { scanWithCamera, systemQrScanner, type QrScanner } from './qr-scanner.ts';

export interface DevicesPageActions {
  readonly manager: DeviceManager;
  /** Who runs the device node of this profile: this window, `lotsman listen`, or nobody yet. */
  readonly nodeState: () => KeeperState;
  /** What a device last said it is. */
  readonly look?: (id: string) => DeviceLook | undefined;
  /** Copying settings to a device and taking back what came from one (ADR 0070). Absent: neither is offered. */
  readonly copy?: {
    stock(): Promise<CopyStock>;
    send(device: string, name: string, stock: CopyStock): Promise<CopySent>;
    last(): LastCopy | null;
    undo(): Promise<UndoneCopy | null>;
  };
  /** Camera and file scanning; the system one when absent. */
  readonly scanner?: QrScanner;
}

/** How often the list is read again while the page is open. */
const POLL_SECONDS = 3;
/** For a sentence that says what to do. */
const LONG_TOAST_SECONDS = 12;

const REVOKE = 'revoke';
const REMOVE = 'remove';
const PAIR = 'pair';
const CANCEL = 'cancel';

/** How to run a relay, for somebody who has never seen one. */
const RELAY_GUIDE = 'https://gjsify.org/gjsify/guides/relay/';

/** The picture of a pairing code: 8 px per module, so it scales down cleanly to any width. */
function qrTexture(text: string): Gdk.Texture {
  const { width, pixels } = qrPixels(encodeQr(text, 'L'), 8, 3);
  return Gdk.MemoryTexture.new(width, width, Gdk.MemoryFormat.G8, GLib.Bytes.new(pixels), width);
}

export class DevicesPage {
  readonly page: Adw.PreferencesPage;
  readonly #actions: DevicesPageActions;
  readonly #devices: Adw.PreferencesGroup;
  readonly #internet: Adw.PreferencesGroup;
  readonly #pair: Adw.PreferencesGroup;
  readonly #show: Adw.ActionRow;
  readonly #paste: Adw.EntryRow;
  readonly #scanner: QrScanner;
  #rows: Gtk.Widget[] = [];
  #relayRows: Gtk.Widget[] = [];
  #signature = '';
  #open = new Set<string>();
  #timer: number | null = null;
  #relayShown = false;
  #offer: PairingOffer | null = null;
  #offerBox: Gtk.Box | null = null;
  #offerTimer: number | null = null;

  constructor(actions: DevicesPageActions) {
    this.#actions = actions;
    this.page = new Adw.PreferencesPage({
      name: 'devices',
      title: _('Devices'),
      iconName: 'phone-symbolic',
    });
    this.#devices = new Adw.PreferencesGroup({
      title: _('Paired devices'),
      description: this.#nodeLine(),
    });
    this.#internet = new Adw.PreferencesGroup({ title: _('Over the internet') });
    this.#pair = new Adw.PreferencesGroup({
      title: _('Pair a device'),
      description: _(
        'Show this device’s code and enter it on the other device, or paste the other device’s code here. A new device gets every right; you can turn each off above.',
      ),
    });
    const showButton = new Gtk.Button({ label: _('Show code'), valign: Gtk.Align.CENTER });
    showButton.add_css_class('suggested-action');
    showButton.connect('clicked', () => void this.#showCode());
    this.#show = new Adw.ActionRow({
      title: _('This device’s pairing code'),
      subtitle: _('Valid for 5 minutes, used once'),
    });
    this.#show.add_suffix(showButton);
    this.#pair.add(this.#show);
    const paste = new Adw.EntryRow({ title: _('Code from another device'), showApplyButton: true });
    paste.connect('apply', () => this.#pairWithField());
    this.#paste = paste;
    this.#pair.add(paste);
    this.#scanner = actions.scanner ?? systemQrScanner();
    this.#pair.add(this.#scanRow());
    this.page.add(this.#devices);
    this.page.add(this.#internet);
    this.page.add(this.#pair);
    this.#refresh(true);
    this.#timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
      this.#refresh(false);
      return GLib.SOURCE_CONTINUE;
    });
  }

  #pairWithField(): void {
    const paste = this.#paste;
    const code = paste.text.trim();
    if (code === '') return;
    paste.sensitive = false;
    void this.#actions.manager.pairWith(code).then((result) => {
      paste.sensitive = true;
      if (result.ok) paste.text = '';
      this.#toast(result.message);
      this.#refresh(true);
    });
  }

  /** "Scan a code": camera and picture file. Without a camera its button is off and the row says why. */
  #scanRow(): Adw.ActionRow {
    const subtitle = _('With the camera, or from a screenshot');
    const row = new Adw.ActionRow({ title: _('Scan a code'), subtitle });
    const camera = new Gtk.Button({
      iconName: 'camera-photo-symbolic',
      tooltipText: _('Scan QR code'),
      valign: Gtk.Align.CENTER,
      sensitive: false,
    });
    camera.update_property([Gtk.AccessibleProperty.LABEL], [_('Scan QR code')]);
    camera.add_css_class('flat');
    camera.connect('clicked', () => {
      void scanWithCamera(this.page, () => this.#scanner.openCamera()).then((text) => {
        if (text !== null) this.#scanned(text);
      });
    });
    const file = new Gtk.Button({
      iconName: 'image-x-generic-symbolic',
      tooltipText: _('Scan from an image file'),
      valign: Gtk.Align.CENTER,
    });
    file.update_property([Gtk.AccessibleProperty.LABEL], [_('Scan from an image file')]);
    file.add_css_class('flat');
    file.connect('clicked', () => {
      void this.#scanner.scanFile(this.page).then(({ text, dismissed }) => {
        if (dismissed) return;
        if (text === null) this.#toast(_('No QR code found in that picture'));
        else this.#scanned(text);
      });
    });
    row.add_suffix(camera);
    row.add_suffix(file);
    void this.#scanner.cameraProblem().then((problem) => {
      camera.sensitive = problem === null;
      if (problem !== null) {
        row.subtitle = problem;
        camera.tooltipText = problem;
      }
    });
    return row;
  }

  /** A scanned text: a pairing code is put in the field and confirmed; anything else is refused. */
  #scanned(text: string): void {
    const scanned = classifyScannedCode(text);
    if (scanned.kind === 'rejected') {
      const dialog = new Adw.AlertDialog({
        heading: _('Not a pairing code'),
        body: fmt(_('The scanned code is {reason}, so nothing was paired:\n\n{text}'), {
          reason: scanned.reason,
          text: scanned.preview,
        }),
      });
      dialog.add_response(CANCEL, _('Close'));
      dialog.present(this.page);
      return;
    }
    this.#paste.text = scanned.uri;
    const dialog = new Adw.AlertDialog({
      heading: fmt(_('Pair with {name}?'), { name: scanned.name }),
      body: fmt(
        _(
          'The scanned code is from “{name}” ({id}). It will get all rights ({rights}); you can turn each off afterwards.',
        ),
        {
          rights: DEVICE_RIGHTS.join(', '),
          name: scanned.name,
          id: scanned.id,
        },
      ),
    });
    dialog.add_response(CANCEL, _('Cancel'));
    dialog.add_response(PAIR, _('Pair'));
    dialog.set_response_appearance(PAIR, Adw.ResponseAppearance.SUGGESTED);
    dialog.set_default_response(PAIR);
    dialog.set_close_response(CANCEL);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
      if (response === PAIR) this.#pairWithField();
    });
    dialog.present(this.page);
  }

  /** Stop polling and close an open pairing code; called when the dialog closes. */
  dispose(): void {
    if (this.#timer !== null) GLib.source_remove(this.#timer);
    this.#timer = null;
    this.#stopOffer();
    void this.#offer?.close();
  }

  #nodeLine(): string {
    switch (this.#actions.nodeState()) {
      case 'running':
        return _('This window receives questions from your devices and takes your answers.');
      case 'listen':
        return _('`lotsman listen` runs on this device and carries the questions.');
      default:
        return _('Devices reach this one while the window or `lotsman listen` runs.');
    }
  }

  #toast(text: string, seconds?: number): void {
    const root = this.page.get_ancestor(Adw.PreferencesDialog.$gtype);
    if (root instanceof Adw.PreferencesDialog)
      root.add_toast(new Adw.Toast({ title: text, ...(seconds ? { timeout: seconds } : {}) }));
  }

  /** After the signal that asked for it has returned: a row is not removed from inside its own handler. */
  #refreshSoon(): void {
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      this.#refresh(true);
      return GLib.SOURCE_REMOVE;
    });
  }

  /** Read the list; rebuild the rows only when something changed, so an open row and a typed name stay. */
  #refresh(force: boolean): void {
    const { devices, problem } = this.#actions.manager.list();
    this.#devices.set_description(problem ?? this.#nodeLine());
    const { relay, problem: relayProblem } = this.#actions.manager.relay();
    const lastCopy = this.#actions.copy?.last() ?? null;
    const signature = JSON.stringify([devices, relay, relayProblem, lastCopy]);
    if (!force && signature === this.#signature) return;
    this.#signature = signature;
    for (const row of this.#rows) this.#devices.remove(row);
    this.#rows = [];
    this.#drawRelay(relay, relayProblem);
    if (devices.length === 0) {
      const empty = new Adw.ActionRow({
        title: _('No paired devices'),
        subtitle: _('A device you pair gets all rights; turn off what it may not do.'),
      });
      this.#devices.add(empty);
      this.#rows.push(empty);
      return;
    }
    for (const device of devices) {
      const row = this.#row(device, relay !== null);
      this.#devices.add(row);
      this.#rows.push(row);
    }
    const copying = this.#actions.copy ? [this.#copyRow(devices), this.#undoRow(lastCopy)] : [];
    for (const row of copying) {
      if (!row) continue;
      this.#devices.add(row);
      this.#rows.push(row);
    }
    if (devices.some((device) => !device.revoked)) {
      const lost = this.#lostRow();
      this.#devices.add(lost);
      this.#rows.push(lost);
    }
  }

  /** Not inside a device's own row: whoever looks for this is in a hurry. */
  #lostRow(): Adw.ActionRow {
    const row = new Adw.ActionRow({
      title: _('Lost a device?'),
      subtitle: _('Lock it out, so that nobody reaches this device with it'),
      activatable: true,
    });
    row.add_prefix(new Gtk.Image({ iconName: 'dialog-warning-symbolic' }));
    row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    row.connect('activated', () => this.#chooseLost());
    return row;
  }

  #chooseLost(): void {
    const devices = this.#actions.manager.list().devices.filter((device) => !device.revoked);
    if (devices.length === 1) return this.#confirmRevoke(devices[0]!);
    this.#choose(_('Which device is lost?'), devices, (device) => this.#confirmRevoke(device));
  }

  #choose(heading: string, devices: readonly DeviceView[], chosen: (device: DeviceView) => void): void {
    const list = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
    const dialog = new Adw.AlertDialog({ heading, extraChild: list });
    for (const device of devices) {
      const row = new Adw.ActionRow({
        title: GLib.markup_escape_text(device.name, -1),
        subtitle: GLib.markup_escape_text(deviceStatus(device), -1),
        activatable: true,
      });
      row.add_prefix(deviceRowIcon(this.#actions.look?.(device.id)));
      row.connect('activated', () => {
        dialog.close();
        chosen(device);
      });
      list.append(row);
    }
    dialog.add_response(CANCEL, _('Cancel'));
    dialog.present(this.page);
  }

  /** To a device that is connected: the other side has to answer. `null` where there is none to copy to. */
  #copyRow(devices: readonly DeviceView[]): Adw.ActionRow | null {
    const paired = devices.filter((device) => !device.revoked);
    if (paired.length === 0) return null;
    const online = paired.filter((device) => device.connected);
    const only = paired.length === 1 ? paired[0]! : null;
    const row = new Adw.ActionRow({ useMarkup: false, activatable: true, sensitive: online.length > 0 });
    row.title = only ? fmt(_('Copy Settings to {device}…'), { device: only.name }) : _('Copy Settings to…');
    row.subtitle =
      online.length > 0
        ? _('Voice, listening, MCP servers and their keys, so you need not set them up again')
        : only
          ? _('It is not connected now')
          : _('No device is connected now');
    row.add_prefix(new Gtk.Image({ iconName: 'edit-copy-symbolic' }));
    row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    row.connect('activated', () => {
      if (online.length === 1) return void this.#copyTo(online[0]!);
      this.#choose(_('Copy to Which Device?'), online, (device) => void this.#copyTo(device));
    });
    return row;
  }

  async #copyTo({ id, name }: DeviceView): Promise<void> {
    const { copy } = this.#actions;
    if (!copy) return;
    const stock = await askWhatToCopy(this.page, name, await copy.stock());
    if (!stock) return;
    const sent = await copy.send(id, name, stock);
    if (!sent.sent) return sayOutcome(this.page, name, { state: 'not-copied', message: sent.message });
    await showCopying(this.page, name, sent);
  }

  #undoRow(last: LastCopy | null): Adw.ActionRow | null {
    if (!last) return null;
    const row = new Adw.ActionRow({ useMarkup: false });
    row.title = fmt(_('Settings copied from {device}'), { device: last.from });
    row.subtitle = new Date(last.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const undo = new Gtk.Button({
      label: _('Undo'),
      valign: Gtk.Align.CENTER,
      cssClasses: ['copy-undo'],
    });
    undo.connect('clicked', () => {
      undo.sensitive = false;
      void this.#actions
        .copy!.undo()
        .then(
          (undone) => undone && this.#sayUndone(undone),
          () => this.#toast(_('Could not undo it. Unlock the keyring and try again.'), LONG_TOAST_SECONDS),
        )
        .then(() => this.#refreshSoon());
    });
    row.add_prefix(new Gtk.Image({ iconName: 'edit-undo-symbolic' }));
    row.add_suffix(undo);
    return row;
  }

  #sayUndone({ keptFields, keptServers, keptKeys }: UndoneCopy): void {
    const kept = [
      ...keptFields.map(titleOf),
      ...keptServers,
      ...(keptKeys.length > 0 ? [keyNames(keptKeys)] : []),
    ];
    if (kept.length === 0) return this.#toast(_('Copied settings undone'));
    tell(
      this.page,
      _('Copied settings undone'),
      fmt(_('You changed this since, so it stays as it is: {names}'), { names: kept.join(', ') }),
    );
  }

  /** The relay as it is set up, or the field to set one up. A line somebody is typing stays. */
  #drawRelay(relay: RelayView | null, problem: string | undefined): void {
    this.#internet.set_description(
      problem ??
        (relay
          ? null
          : _(
              'Your devices find each other at home. To reach them on the way too, you need a relay: a small program on a server of your own. It passes everything on and can read none of it.',
            )),
    );
    const isSame = this.#relayRows.length > 0 && this.#relayShown === (relay !== null);
    if (isSame && relay === null) return;
    this.#relayShown = relay !== null;
    for (const row of this.#relayRows) this.#internet.remove(row);
    this.#relayRows = relay ? [this.#relayRow(relay)] : [this.#relayField(), this.#relayGuide()];
    for (const row of this.#relayRows) this.#internet.add(row);
  }

  #relayRow(relay: RelayView): Adw.ActionRow {
    const row = new Adw.ActionRow({
      title: GLib.markup_escape_text(relay.host, -1),
      subtitle: GLib.markup_escape_text(relay.status, -1),
    });
    const remove = new Gtk.Button({ label: _('Remove…'), valign: Gtk.Align.CENTER });
    remove.connect('clicked', () => this.#confirmRemoveRelay(relay));
    row.add_suffix(remove);
    return row;
  }

  #relayField(): Adw.EntryRow {
    const field = new Adw.EntryRow({ title: _('Line from your relay'), showApplyButton: true });
    field.connect('apply', () => {
      if (field.text.trim() === '') return;
      field.sensitive = false;
      void this.#actions.manager.setUpRelay(field.text).then((result) => {
        field.sensitive = true;
        this.#toast(
          result.ok ? _('Relay set up. Now turn it on for each device.') : result.message,
          result.ok ? undefined : LONG_TOAST_SECONDS,
        );
        this.#refresh(true);
      });
    });
    return field;
  }

  #relayGuide(): Adw.ActionRow {
    const row = new Adw.ActionRow({
      title: _('How to set up a relay'),
      subtitle: _('“gjsify-relay add phone” then prints the line'),
      activatable: true,
    });
    row.add_suffix(new Gtk.Image({ iconName: 'adw-external-link-symbolic' }));
    row.connect('activated', () => {
      new Gtk.UriLauncher({ uri: RELAY_GUIDE }).launch(this.page.get_root() as Gtk.Window | null, null, null);
    });
    return row;
  }

  #confirmRemoveRelay(relay: RelayView): void {
    const dialog = new Adw.AlertDialog({
      heading: _('Remove the relay?'),
      body: fmt(
        _(
          'This device is then reached on the same network only. To use {host} again you need a new line from it.',
        ),
        { host: relay.host },
      ),
    });
    dialog.add_response(CANCEL, _('Cancel'));
    dialog.add_response(REMOVE, _('Remove'));
    dialog.set_response_appearance(REMOVE, Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.set_default_response(CANCEL);
    dialog.set_close_response(CANCEL);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
      if (response !== REMOVE) return;
      this.#actions.manager.removeRelay();
      this.#refresh(true);
    });
    dialog.present(this.page);
  }

  #row(device: DeviceView, hasRelay: boolean): Adw.ExpanderRow {
    const look = this.#actions.look?.(device.id);
    const status = deviceStatus(device);
    const row = new Adw.ExpanderRow({
      title: GLib.markup_escape_text(device.name, -1),
      // The device chose the words of its system itself: text, never markup.
      subtitle: GLib.markup_escape_text(look ? `${deviceLookLabel(look)} · ${status}` : status, -1),
      expanded: this.#open.has(device.id),
    });
    row.connect('notify::expanded', () => {
      if (row.expanded) this.#open.add(device.id);
      else this.#open.delete(device.id);
    });
    const icon = deviceRowIcon(look);
    if (!device.connected) icon.add_css_class('dim-label');
    row.add_prefix(icon);
    if (!device.revoked) row.add_row(this.#internetSwitch(device, hasRelay));
    for (const right of DEVICE_RIGHTS) {
      const sw = new Adw.SwitchRow({
        title: rightLabel(right),
        active: device.rights.includes(right),
        sensitive: !device.revoked,
      });
      sw.connect('notify::active', () => {
        if (sw.active === device.rights.includes(right)) return;
        const result = this.#actions.manager.setRight(device.id, right, sw.active);
        if (!result.ok) this.#toast(result.message);
        this.#refreshSoon();
      });
      row.add_row(sw);
    }
    const name = new Adw.EntryRow({ title: _('Name'), text: device.name, showApplyButton: true });
    name.connect('apply', () => {
      const result = this.#actions.manager.rename(device.id, name.text);
      if (!result.ok) this.#toast(result.message);
      this.#refreshSoon();
    });
    row.add_row(name);
    if (!device.revoked) {
      const revoke = new Gtk.Button({ label: _('Lock out…'), valign: Gtk.Align.CENTER });
      revoke.add_css_class('destructive-action');
      revoke.connect('clicked', () => this.#confirmRevoke(device));
      const action = new Adw.ActionRow({
        title: _('Lock out this device'),
        subtitle: _('It is refused from now on. Pair it again to bring it back.'),
      });
      action.add_suffix(revoke);
      row.add_row(action);
    }
    return row;
  }

  #internetSwitch(device: DeviceView, hasRelay: boolean): Adw.SwitchRow {
    const row = new Adw.SwitchRow({
      title: _('Reach over the internet'),
      subtitle: GLib.markup_escape_text(internetStatus(device, hasRelay), -1),
      active: device.internet,
      // Without a relay it can still be turned off.
      sensitive: hasRelay || device.internet,
    });
    row.connect('notify::active', () => {
      if (row.active === device.internet) return;
      const result = this.#actions.manager.setInternet(device.id, row.active);
      if (!result.ok) this.#toast(result.message);
      this.#refreshSoon();
    });
    return row;
  }

  #confirmRevoke(device: DeviceView): void {
    const dialog = new Adw.AlertDialog({
      heading: fmt(_('Lock out {name}?'), { name: device.name }),
      body: [
        _('It can no longer reach this device, at home or over the internet. You can pair it again later.'),
        ...this.#actions.manager.lostSteps(device.id),
      ].join('\n\n'),
    });
    dialog.add_response(CANCEL, _('Cancel'));
    dialog.add_response(REVOKE, _('Lock Out'));
    dialog.set_response_appearance(REVOKE, Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.set_default_response(CANCEL);
    dialog.set_close_response(CANCEL);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
      if (response !== REVOKE) return;
      const result = this.#actions.manager.revoke(device.id);
      if (!result.ok) this.#toast(result.message);
      this.#refresh(true);
    });
    dialog.present(this.page);
  }

  async #showCode(): Promise<void> {
    if (this.#offer) return;
    this.#show.sensitive = false;
    const offer = await this.#actions.manager.offerPairing();
    if ('ok' in offer) {
      this.#show.sensitive = true;
      this.#toast(offer.message);
      return;
    }
    this.#offer = offer;
    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12, marginTop: 12 });
    const picture = new Gtk.Picture({
      paintable: qrTexture(offer.uri),
      canShrink: true,
      contentFit: Gtk.ContentFit.CONTAIN,
      halign: Gtk.Align.CENTER,
      widthRequest: 240,
      heightRequest: 240,
      tooltipText: _('Scan with the other device'),
    });
    picture.add_css_class('card');
    const left = new Gtk.Label({ xalign: 0.5, cssClasses: ['caption'] });
    const code = new Gtk.Label({
      label: offer.uri,
      selectable: true,
      wrap: true,
      wrapMode: 2, // Pango.WrapMode.WORD_CHAR: a code has no spaces, so it breaks anywhere
      xalign: 0,
      cssClasses: ['monospace', 'caption'],
    });
    const buttons = new Gtk.Box({ spacing: 8, halign: Gtk.Align.CENTER });
    const copy = new Gtk.Button({ label: _('Copy code') });
    copy.connect('clicked', () => {
      Gdk.Display.get_default()?.get_clipboard().set(offer.uri);
      this.#toast(_('Code copied'));
    });
    const cancel = new Gtk.Button({ label: _('Cancel') });
    cancel.connect('clicked', () => void offer.close());
    buttons.append(copy);
    buttons.append(cancel);
    for (const child of [picture, left, code, buttons]) box.append(child);
    this.#pair.add(box);
    this.#offerBox = box;
    const tick = () => {
      const seconds = Math.max(0, Math.round((offer.expiresAt.getTime() - Date.now()) / 1000));
      left.label = fmt(_('Valid for {time}'), {
        time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
      });
    };
    tick();
    this.#offerTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
      tick();
      return GLib.SOURCE_CONTINUE;
    });
    void offer.done.then((result) => {
      if (this.#offer !== offer) return;
      this.#stopOffer();
      this.#offer = null;
      this.#show.sensitive = true;
      this.#toast(result.message);
      this.#refresh(true);
    });
  }

  #stopOffer(): void {
    if (this.#offerTimer !== null) GLib.source_remove(this.#offerTimer);
    this.#offerTimer = null;
    if (this.#offerBox) this.#pair.remove(this.#offerBox);
    this.#offerBox = null;
  }
}
