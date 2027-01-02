/**
 * The two dialogs of reading aloud's first use: the question ("download the voice, N MB?") and the
 * progress, which can be cancelled. What they say is `core/voice-setup.ts`; this file only draws.
 *
 * **Esc is Cancel in both.** libadwaita binds Esc to `close`, and `close-response` names it `cancel`,
 * so the keyboard cannot start a download and can always stop one.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  _,
  voiceDownloadingHeading,
  voiceProgressFraction,
  voiceProgressText,
  type VoiceDownloadNotice,
  type VoiceProgress,
  type VoiceProgressView,
} from '@lotsman/core';

const CANCEL = 'cancel';
const DOWNLOAD = 'download';

export class VoiceDialogs {
  #dialog: Adw.AlertDialog | null = null;

  /** The one-time download question. Resolves `true` only for the Download button. */
  confirm(notice: VoiceDownloadNotice, parent: Gtk.Widget): Promise<boolean> {
    this.close();
    return new Promise<boolean>((resolve) => {
      const dialog = new Adw.AlertDialog({
        heading: notice.heading,
        body: notice.body,
      });
      dialog.add_response(CANCEL, notice.cancel);
      dialog.add_response(DOWNLOAD, notice.accept);
      dialog.set_response_appearance(DOWNLOAD, Adw.ResponseAppearance.SUGGESTED);
      dialog.set_default_response(DOWNLOAD);
      dialog.set_close_response(CANCEL);
      let settled = false;
      const settle = (answer: boolean) => {
        if (settled) return;
        settled = true;
        if (this.#dialog === dialog) this.#dialog = null;
        resolve(answer);
      };
      dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) =>
        settle(response === DOWNLOAD),
      );
      // libadwaita says `closed` before `response`, also for a button (see `permission-dialog.ts`): one turn of the
      // main loop later the answer is there, and only a dialog torn down without one is a no.
      dialog.connect('closed', () => {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
          settle(false);
          return GLib.SOURCE_REMOVE;
        });
      });
      this.#dialog = dialog;
      dialog.present(parent);
    });
  }

  /** A progress dialog with a bar and Cancel, driven by the gate. */
  progressView(parent: Gtk.Widget): VoiceProgressView {
    let bar: Gtk.ProgressBar | null = null;
    let dialog: Adw.AlertDialog | null = null;
    return {
      open: (cancel) => {
        this.close();
        const progress = new Gtk.ProgressBar({ showText: false, marginTop: 6 });
        const alert = new Adw.AlertDialog({
          heading: voiceDownloadingHeading(),
          body: voiceProgressText({ done: 0, total: null }),
          extraChild: progress,
        });
        alert.add_response(CANCEL, _('Cancel'));
        alert.set_close_response(CANCEL);
        // Both a button press and Esc end up here; the gate ignores a second abort.
        alert.connect('response', () => cancel());
        alert.connect('closed', () => cancel());
        bar = progress;
        dialog = alert;
        this.#dialog = alert;
        alert.present(parent);
      },
      update: (value: VoiceProgress) => {
        if (!dialog || !bar) return;
        dialog.body = voiceProgressText(value);
        const fraction = voiceProgressFraction(value);
        if (fraction === null) bar.pulse();
        else bar.fraction = fraction;
      },
      close: () => {
        const finished = dialog;
        dialog = null;
        bar = null;
        if (finished && this.#dialog === finished) this.#dialog = null;
        finished?.force_close();
      },
    };
  }

  close(): void {
    const dialog = this.#dialog;
    this.#dialog = null;
    dialog?.force_close();
  }
}
