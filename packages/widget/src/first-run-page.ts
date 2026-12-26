/**
 * Draws `firstRunView` (`@lotsman/core`): the first page on a computer without an agent. One
 * button, what it fetches right under it, and the other ways in below. Decides nothing.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { _, adapterRowView, type AdapterOffer, type FirstRunView } from '@lotsman/core';

import { CSS } from './css.ts';
import { notOfferedRows } from './new-chat-card.ts';

const WIDTH_PX = 480;

export interface FirstRunHandlers {
  /** The one button: fetch what the page names. */
  readonly onFetch: () => void;
  readonly onStop: () => void;
  readonly onInstallAdapter: (offer: AdapterOffer) => void;
}

function text(cssClasses: string[] = []): Gtk.Label {
  return new Gtk.Label({ wrap: true, useMarkup: false, justify: Gtk.Justification.CENTER, cssClasses });
}

export class FirstRunPage {
  readonly widget: Adw.StatusPage;
  readonly #handlers: FirstRunHandlers;
  readonly #problem = text(['error']);
  readonly #button = new Gtk.Button({ cssClasses: ['suggested-action', 'pill'], halign: Gtk.Align.CENTER });
  readonly #detail = text(['dim-label', 'caption']);
  readonly #bar = new Gtk.ProgressBar({ showText: true });
  readonly #stop = new Gtk.Button({ label: _('Stop'), cssClasses: ['pill'], halign: Gtk.Align.CENTER });
  readonly #loading = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
  readonly #note = text();
  readonly #adapters = new Adw.PreferencesGroup({
    title: _('Already on This Computer'),
    description: _('These need one more part before they can be used.'),
  });
  readonly #refused = new Adw.PreferencesGroup({ title: _('Not Available in This App') });
  #rows: [Adw.PreferencesGroup, Gtk.Widget][] = [];
  #listed = '';

  /** `others`: the host's own ways in, at the end. */
  constructor(view: FirstRunView, handlers: FirstRunHandlers, others?: Gtk.Widget) {
    this.#handlers = handlers;
    this.#button.connect('clicked', handlers.onFetch);
    this.#stop.connect('clicked', handlers.onStop);
    this.#loading.append(this.#bar);
    this.#loading.append(this.#stop);
    const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 18 });
    for (const part of [
      this.#problem,
      this.#button,
      this.#loading,
      this.#detail,
      this.#note,
      this.#adapters,
      this.#refused,
      ...(others ? [others] : []),
    ])
      column.append(part);
    // In a bin of its own: Adwaita adds a wide gap of its own to a box right in a status page's clamp.
    const child = new Adw.Bin({ child: column });
    this.widget = new Adw.StatusPage({
      iconName: 'chat-message-new-symbolic',
      vexpand: true,
      cssClasses: ['compact', CSS.calm],
      child: new Adw.Clamp({ child, maximumSize: WIDTH_PX, tighteningThreshold: WIDTH_PX }),
    });
    this.update(view);
  }

  update(view: FirstRunView): void {
    this.widget.title = view.title;
    this.widget.description = view.body;
    this.#problem.label = view.problem ?? '';
    this.#problem.visible = view.problem !== null;
    this.#button.label = view.button ?? '';
    this.#button.visible = view.button !== null && view.progress === null;
    this.#loading.visible = view.progress !== null;
    this.#bar.fraction = view.progress?.fraction ?? 0;
    this.#bar.text = view.progress?.text ?? '';
    // Once everything is here it is a second, and stopping it would keep nothing.
    this.#stop.sensitive = (view.progress?.fraction ?? 0) < 1;
    this.#detail.label = view.detail;
    this.#detail.visible = view.detail !== '';
    this.#note.label = view.note ?? '';
    this.#note.visible = view.note !== null;
    this.#list(view);
  }

  #list({ adapters, notOffered }: FirstRunView): void {
    this.#adapters.visible = adapters.length > 0;
    this.#refused.visible = notOffered.length > 0;
    const listed = JSON.stringify([adapters, notOffered]);
    if (listed === this.#listed) return;
    this.#listed = listed;
    for (const [group, row] of this.#rows) group.remove(row);
    this.#rows = [
      ...adapters.map(
        (offer) => [this.#adapters, this.#adapterRow(offer)] as [Adw.PreferencesGroup, Gtk.Widget],
      ),
      ...notOfferedRows(notOffered).map((row) => [this.#refused, row] as [Adw.PreferencesGroup, Gtk.Widget]),
    ];
    for (const [group, row] of this.#rows) group.add(row);
  }

  #adapterRow(offer: AdapterOffer): Gtk.Widget {
    const view = adapterRowView(offer);
    const row = new Adw.ActionRow({ title: view.title, subtitle: view.subtitle, useMarkup: false });
    const install = new Gtk.Button({ label: view.button, valign: Gtk.Align.CENTER });
    install.connect('clicked', () => this.#handlers.onInstallAdapter(offer));
    row.add_suffix(install);
    row.activatableWidget = install;
    return row;
  }
}
