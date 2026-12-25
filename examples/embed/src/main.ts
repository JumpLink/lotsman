import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';

import { NotesWindow } from './window.ts';

const app = new Adw.Application({ applicationId: 'eu.jumplink.LotsmanEmbedExample' });
let notes: NotesWindow | null = null;
app.connect('activate', () => {
  notes ??= new NotesWindow({
    application: app,
    data: join(GLib.get_user_data_dir(), 'lotsman-embed-example'),
    server: fileURLToPath(new URL('notes-server.gjs.mjs', import.meta.url)),
  });
  notes.window.present();
});
await app.runAsync([]);
