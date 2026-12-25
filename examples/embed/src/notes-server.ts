/**
 * The app's MCP server, a program of its own: one tool that reads and one that writes. This is all the assistant
 * can use. What a tool must never do is kept from it here, not in the chat.
 */
import { createInterface } from 'node:readline';

import GLib from '@girs/glib-2.0';

import { createToolServer } from '@lotsman/core';

import { addNote, readNotes } from './notes.ts';

const file = process.env['NOTES_FILE'] ?? '';
const server = createToolServer({
  name: 'notes',
  version: '1',
  tools: [
    {
      name: 'read_notes',
      description: 'All notes of the person, one per line.',
      inputSchema: { type: 'object', properties: {} },
      // This is what makes it a `read` for the app's `unasked`.
      annotations: { readOnlyHint: true },
      run: () => ({ text: readNotes(file).join('\n') || 'There are no notes.' }),
    },
    {
      name: 'add_note',
      description: 'Write down one new note.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      run: ({ text }) => {
        addNote(file, String(text ?? ''));
        return { text: 'Written down.' };
      },
    },
  ],
});

// One message per line. Stdout is the protocol and nothing else.
const loop = new GLib.MainLoop(null, false);
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  void server.handleLine(line).then((reply) => {
    if (reply !== null) process.stdout.write(`${reply}\n`);
  });
});
lines.on('close', () => process.exit(0));
loop.run();
