/**
 * Preferences → Voice → the voices of the person's ElevenLabs account (ADR 0069): chosen by name, and heard
 * before they are chosen. A sample is one short sentence in the person's own language, said by the service
 * like an answer: the ready-made samples are mostly English and say little about a German voice.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import type { SpeechVoice } from '@lotsman/core';

import { _, fmt } from '../../i18n.ts';

export interface VoicesPageActions {
  /** Rejects with a sentence for the person. */
  list(): Promise<SpeechVoice[]>;
  /** Resolves when `text` was said or `signal` aborted. */
  listen(voice: string, text: string, signal: AbortSignal): Promise<void>;
}

export function voicesPage(
  actions: VoicesPageActions,
  chosen: string | null,
  choose: (voice: SpeechVoice) => void,
): Adw.NavigationPage {
  const toolbar = new Adw.ToolbarView();
  toolbar.add_top_bar(new Adw.HeaderBar());
  const page = new Adw.NavigationPage({ title: _('Choose a Voice'), child: toolbar });

  let sounding: AbortController | null = null;
  const silence = (): void => {
    sounding?.abort();
    sounding = null;
  };
  page.connect('hidden', silence);

  const load = (): void => {
    silence();
    toolbar.set_content(
      new Adw.StatusPage({ title: _('Asking ElevenLabs…'), child: new Adw.Spinner({ heightRequest: 32 }) }),
    );
    actions.list().then(
      (voices) =>
        toolbar.set_content(voices.length > 0 ? list(voices) : empty(_('The account has no voices.'))),
      (error: unknown) => toolbar.set_content(empty(error instanceof Error ? error.message : String(error))),
    );
  };

  const empty = (reason: string): Gtk.Widget => {
    const again = new Gtk.Button({
      label: _('Try Again'),
      halign: Gtk.Align.CENTER,
      cssClasses: ['pill'],
    });
    again.connect('clicked', load);
    return new Adw.StatusPage({
      iconName: 'dialog-warning-symbolic',
      title: _('No Voices'),
      // The reasons are written for the middle of a sentence.
      description: fmt(_('ElevenLabs gave no list: {reason}.'), { reason: reason.replace(/\.$/, '') }),
      child: again,
    });
  };

  const list = (voices: readonly SpeechVoice[]): Gtk.Widget => {
    const content = new Adw.PreferencesPage();
    const note = new Gtk.Label({ wrap: true, xalign: 0, useMarkup: false, cssClasses: ['error'] });
    const noteGroup = new Adw.PreferencesGroup({ visible: false });
    noteGroup.add(note);
    const tell = (problem: string | null): void => {
      note.label = problem ?? '';
      noteGroup.visible = problem !== null;
    };
    content.add(noteGroup);
    let first: Gtk.CheckButton | null = null;
    const group = (title: string, members: readonly SpeechVoice[], description = ''): void => {
      if (members.length === 0) return;
      const box = new Adw.PreferencesGroup({ title, description });
      for (const voice of members) {
        const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: voice.id === chosen });
        if (first) check.set_group(first);
        else first = check;
        const row = new Adw.ActionRow({
          title: voice.name,
          subtitle: voice.about,
          useMarkup: false,
          activatableWidget: check,
        });
        row.add_prefix(check);
        row.add_suffix(listenButton(voice, tell));
        check.connect('toggled', () => check.active && choose(voice));
        box.add(row);
      }
      content.add(box);
    };
    const hint = _(
      'The speaker button has the voice say one short sentence. That costs as much as an answer of that length.',
    );
    const own = voices.filter((voice) => voice.own);
    const fits = voices.filter((voice) => !voice.own && voice.fits);
    const rest = voices.filter((voice) => !voice.own && !voice.fits);
    const groups: Array<[string, readonly SpeechVoice[]]> = [
      [_('Your voices'), own],
      [_('Checked for your language'), fits],
      [own.length + fits.length > 0 ? _('More voices') : _('Voices'), rest],
    ];
    let described = false;
    for (const [title, members] of groups) {
      group(title, members, described ? '' : hint);
      described ||= members.length > 0;
    }
    return content;
  };

  const listenButton = (voice: SpeechVoice, tell: (problem: string | null) => void): Gtk.Button => {
    const button = new Gtk.Button({ valign: Gtk.Align.CENTER, cssClasses: ['flat', 'circular'] });
    const show = (on: boolean): void => {
      button.iconName = on ? 'media-playback-stop-symbolic' : 'audio-speakers-symbolic';
      const label = on ? _('Stop') : fmt(_('Listen to {name}'), { name: voice.name });
      button.tooltipText = label;
      button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
    };
    show(false);
    button.connect('clicked', () => {
      const mine = sounding;
      const was = button.iconName === 'media-playback-stop-symbolic';
      silence();
      if (was && mine) return;
      const controller = (sounding = new AbortController());
      tell(null);
      show(true);
      actions
        .listen(voice.id, _('Hello, I am Lotsman. This is how I sound.'), controller.signal)
        .catch((error: unknown) => {
          tell(
            fmt(_('This voice could not be heard: {reason}.'), {
              reason: error instanceof Error ? error.message : String(error),
            }),
          );
        })
        .finally(() => {
          show(false);
          if (sounding === controller) sounding = null;
        });
    });
    return button;
  };

  load();
  return page;
}
