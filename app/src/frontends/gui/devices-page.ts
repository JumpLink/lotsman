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
 * A right is a switch the person turns on **here, for that device**; pairing grants none (ADR 0030). A
 * revoked device keeps its row so it stays recognised and refused; its switches are off and disabled.
 */

import { _, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  DEVICE_RIGHTS,
  deviceStatus,
  encodeQr,
  qrPixels,
  rightLabel,
  type DeviceManager,
  type DeviceView,
  type KeeperState,
  type PairingOffer,
} from '@lotsman/core';

export interface DevicesPageActions {
  readonly manager: DeviceManager;
  /** Who runs the device node of this profile: this window, `lotsman listen`, or nobody yet. */
  readonly nodeState: () => KeeperState;
}

/** How often the list is read again while the page is open. */
const POLL_SECONDS = 3;

const REVOKE = 'revoke';
const CANCEL = 'cancel';

/** The picture of a pairing code: 8 px per module, so it scales down cleanly to any width. */
function qrTexture(text: string): Gdk.Texture {
  const { width, pixels } = qrPixels(encodeQr(text, 'L'), 8, 3);
  return Gdk.MemoryTexture.new(width, width, Gdk.MemoryFormat.G8, GLib.Bytes.new(pixels), width);
}

export class DevicesPage {
  readonly page: Adw.PreferencesPage;
  readonly #actions: DevicesPageActions;
  readonly #devices: Adw.PreferencesGroup;
  readonly #pair: Adw.PreferencesGroup;
  readonly #show: Adw.ActionRow;
  #rows: Gtk.Widget[] = [];
  #signature = '';
  #open = new Set<string>();
  #timer: number | null = null;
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
    this.#pair = new Adw.PreferencesGroup({
      title: _('Pair a device'),
      description: _(
        'Show this device’s code and enter it on the other device, or paste the other device’s code here. A new device may do nothing until you turn a right on.',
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
    paste.connect('apply', () => {
      const code = paste.text.trim();
      if (code === '') return;
      paste.sensitive = false;
      void this.#actions.manager.pairWith(code).then((result) => {
        paste.sensitive = true;
        if (result.ok) paste.text = '';
        this.#toast(result.message);
        this.#refresh(true);
      });
    });
    this.#pair.add(paste);
    this.page.add(this.#devices);
    this.page.add(this.#pair);
    this.#refresh(true);
    this.#timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
      this.#refresh(false);
      return GLib.SOURCE_CONTINUE;
    });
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

  #toast(text: string): void {
    const root = this.page.get_ancestor(Adw.PreferencesDialog.$gtype);
    if (root instanceof Adw.PreferencesDialog) root.add_toast(new Adw.Toast({ title: text }));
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
    const signature = JSON.stringify(devices);
    if (!force && signature === this.#signature) return;
    this.#signature = signature;
    for (const row of this.#rows) this.#devices.remove(row);
    this.#rows = [];
    if (devices.length === 0) {
      const empty = new Adw.ActionRow({
        title: _('No paired devices'),
        subtitle: _('Pair one below, then turn on what it may do.'),
      });
      this.#devices.add(empty);
      this.#rows.push(empty);
      return;
    }
    for (const device of devices) {
      const row = this.#row(device);
      this.#devices.add(row);
      this.#rows.push(row);
    }
  }

  #row(device: DeviceView): Adw.ExpanderRow {
    const row = new Adw.ExpanderRow({
      title: GLib.markup_escape_text(device.name, -1),
      subtitle: deviceStatus(device),
      expanded: this.#open.has(device.id),
    });
    row.connect('notify::expanded', () => {
      if (row.expanded) this.#open.add(device.id);
      else this.#open.delete(device.id);
    });
    const dot = new Gtk.Image({
      iconName: device.connected ? 'emblem-ok-symbolic' : 'network-offline-symbolic',
    });
    row.add_prefix(dot);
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
      const revoke = new Gtk.Button({ label: _('Revoke…'), valign: Gtk.Align.CENTER });
      revoke.add_css_class('destructive-action');
      revoke.connect('clicked', () => this.#confirmRevoke(device));
      const action = new Adw.ActionRow({
        title: _('Revoke this device'),
        subtitle: _('It is refused from now on. Pair it again to bring it back.'),
      });
      action.add_suffix(revoke);
      row.add_row(action);
    }
    return row;
  }

  #confirmRevoke(device: DeviceView): void {
    const dialog = new Adw.AlertDialog({
      heading: fmt(_('Revoke {name}?'), { name: device.name }),
      body: _('It can no longer see or answer questions. You can pair it again later.'),
    });
    dialog.add_response(CANCEL, _('Cancel'));
    dialog.add_response(REVOKE, _('Revoke'));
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
