# Notes, with an assistant

A small app that embeds the Lotsman chat, for the [host guide](../../docs/embedding.md). The window shows a list of notes;
the chat is in a panel of 360 px beside it, and over it on a narrow window. The agent can use three tools of the app: one
reads the notes and one shows data as a card, both without a question, and one writes a note after a yes.

- `src/window.ts`: the window. `assistant()` in it is the whole embedding.
- `src/notes-server.ts`: the MCP server with `read_notes`, `add_note` and `show`. The agent starts it.
- `src/notes.ts`: the notes, one per line in a text file.
- `src/main.ts`: starts the app. `NOTES_DATA` names its folder; without it, one in your data directory.
- `npm run locale`, a part of the build: compiles the translations of the chat, which `assistant()` names.
- `test/check.ts`: drives the window with an agent that needs no model.

## Try it

In a folder of its own, with the published packages:

```bash
npm install
npm run build
npm start
```

With the packages of this checkout, from the root of the repository, headless and checked at the end:

```bash
scripts/check-embed-host /tmp/notes   # the built app stays in /tmp/notes
```

The version numbers in `package.json` are those of the last release; the check puts the packed packages in their place.
