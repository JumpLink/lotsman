/**
 * A paired device without the *start sessions* right wants to start a session on this machine (plan
 * 4.7): the window asks its person. A yes lets that device drive that one session; closing the dialog,
 * or no window to show it on, is a no.
 */

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import Gtk from '@girs/gtk-4.0';

import type { StartRequest } from '@lotsman/core';

import { _, fmt } from '../../i18n.ts';

const ALLOW = 'allow';
const DENY = 'deny';

export function askToStart(request: StartRequest, deviceName: string, agentLabel: string): Promise<boolean> {
  const app = Gio.Application.get_default();
  const window = app instanceof Gtk.Application ? app.activeWindow : null;
  if (!window) return Promise.resolve(false);
  return new Promise((resolve) => {
    const dialog = new Adw.AlertDialog({
      heading: fmt(_('Start a session for {device}?'), { device: deviceName }),
      body: fmt(
        _(
          '“{device}” may not start sessions here. It asks to run {agent} in {folder}. Allowing lets it use this one session; its rights stay as they are.',
        ),
        { device: deviceName, agent: agentLabel, folder: request.cwd },
      ),
    });
    dialog.add_response(DENY, _('Deny'));
    dialog.add_response(ALLOW, _('Allow once'));
    dialog.set_response_appearance(ALLOW, Adw.ResponseAppearance.SUGGESTED);
    dialog.set_default_response(DENY);
    dialog.set_close_response(DENY);
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => resolve(response === ALLOW));
    dialog.present(window);
  });
}
