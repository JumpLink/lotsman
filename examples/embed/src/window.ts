/** The window of the app: its notes, and the assistant in a panel beside them. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';

import type { McpServer } from '@lotsman/core';
import { EmbeddedChat, initWidgetI18n, type EmbeddedChatOptions } from '@lotsman/widget';

import { readNotes } from './notes.ts';

/** The whole embedding. `more` is for a test of the app, which names a stand-in as the agent. */
export function assistant(
  dir: string,
  tools: McpServer,
  more: Partial<EmbeddedChatOptions> = {},
): EmbeddedChat {
  // The chat's texts in the person's language: the catalogues that `npm run build` puts beside the program.
  initWidgetI18n(fileURLToPath(new URL('locale', import.meta.url)));
  return new EmbeddedChat({
    // A folder of the app's own, only for the chat: conversations, a downloaded agent, the last choice.
    dir,
    // All an agent can use. The person is asked about each call, except of the tools named in `unasked`.
    mcpServers: [tools],
    limits: { unasked: [{ kind: 'read' }] },
    // The tool of that server that shows data as a card. It only reads, so nobody is asked.
    showTool: { server: tools.name, tool: 'show' },
    // Your own words for your own tools. `null`: Lotsman's.
    toolPresenter: (call) => (call.title?.endsWith('add_note') ? { title: 'Write a note' } : null),
    onNotice: (line) => console.error(`assistant: ${line}`),
    ...more,
  });
}

/** The app's MCP server, started by the agent. `program` is the built `notes-server`. */
export function notesServer(program: string, file: string): McpServer {
  return {
    name: 'notes',
    command: 'gjs',
    args: ['-m', program],
    env: [{ name: 'NOTES_FILE', value: file }],
  };
}

export interface NotesWindowOptions {
  readonly application?: Adw.Application;
  /** The app's data folder. */
  readonly data: string;
  /** The built `notes-server`. */
  readonly server: string;
  readonly chat?: Partial<EmbeddedChatOptions>;
}

export class NotesWindow {
  readonly window: Adw.ApplicationWindow;
  readonly chat: EmbeddedChat;
  readonly #file: string;
  readonly #list = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
  readonly #toggle = new Gtk.ToggleButton({
    iconName: 'sidebar-show-right-symbolic',
    tooltipText: 'Assistant',
  });
  readonly #watch: Gio.FileMonitor;

  constructor({ application, data, server, chat }: NotesWindowOptions) {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    this.#file = join(data, 'notes.txt');
    this.chat = assistant(join(data, 'assistant'), notesServer(server, this.#file), chat);

    const split = new Adw.OverlaySplitView({
      content: this.#notes(),
      sidebar: this.#panel(),
      sidebarPosition: Gtk.PackType.END,
      minSidebarWidth: 360,
      maxSidebarWidth: 360,
    });
    this.window = new Adw.ApplicationWindow({
      ...(application ? { application } : {}),
      title: 'Notes',
      defaultWidth: 900,
      defaultHeight: 740,
      widthRequest: 360,
      heightRequest: 400,
      content: split,
    });
    // On a phone the panel lies over the notes.
    const narrow = new Adw.Breakpoint({ condition: Adw.BreakpointCondition.parse('max-width: 720sp') });
    narrow.add_setter(split, 'collapsed', true);
    this.window.add_breakpoint(narrow);
    const both = GObject.BindingFlags.BIDIRECTIONAL | GObject.BindingFlags.SYNC_CREATE;
    split.bind_property('show-sidebar', this.#toggle, 'active', both);

    this.#draw();
    this.#watch = Gio.File.new_for_path(this.#file).monitor_file(Gio.FileMonitorFlags.NONE, null);
    this.#watch.connect('changed', () => this.#draw());

    // Hold the window until the agent's process is gone, then close for real.
    this.window.connect('close-request', () => {
      this.#watch.cancel();
      void this.chat.shutdown().finally(() => this.window.destroy());
      return true;
    });
  }

  #notes(): Gtk.Widget {
    const bar = new Adw.HeaderBar();
    bar.pack_end(this.#toggle);
    const view = new Adw.ToolbarView({
      content: new Gtk.ScrolledWindow({
        child: new Adw.Clamp({
          marginTop: 12,
          marginBottom: 12,
          marginStart: 12,
          marginEnd: 12,
          child: this.#list,
        }),
      }),
    });
    view.add_top_bar(bar);
    return view;
  }

  #panel(): Gtk.Widget {
    const bar = new Adw.HeaderBar({ titleWidget: new Adw.WindowTitle({ title: 'Assistant' }) });
    const view = new Adw.ToolbarView({ content: this.chat });
    view.add_top_bar(bar);
    return view;
  }

  /** The notes as they are in the file, whoever wrote them. */
  #draw(): void {
    this.#list.remove_all();
    for (const title of readNotes(this.#file))
      this.#list.append(new Adw.ActionRow({ title, useMarkup: false }));
  }
}
