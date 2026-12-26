# GUI design

The lotsman window follows the GNOME HIG and libadwaita. Its layout borrows from established chat
apps (Claude, ChatGPT, LibreChat): one reading column, quiet chrome, one composer. This look is
the baseline `@lotsman/widget` inherits ([ADR 0001](../adr/0001-lotsman-as-an-embeddable-widget.md)).

## Principles

- **One reading column.** The transcript sits in an `Adw.Clamp`. Prompts are right-aligned
  bubbles; agent replies are unboxed body text under a small caption (agent · time).
- **An answer is blocks, not one label** (`markdown-view.ts`). Text is unboxed; only a table and code get
  a card, a flat one with a hairline, in the view colour so the background pattern does not run through.
- **A table is a grid where its columns fit and entries where they do not** (`markdown-table.ts`). A column
  needs about twelve characters; below that each row becomes `header: value` lines. Not a grid that
  scrolls sideways: at 360 px it shows a column and a half, and the first cell, which says what the row is
  about, scrolls away. A small table stays a grid on a phone too. Past 20 columns, or 1,000 cells, the rest
  is literal text: every cell is a widget, and nobody reads such a table in a chat.
- **A list is indented five levels at most**; deeper items are drawn at the fifth. 14 levels were 402 px.
- **Code scrolls sideways, prose never does.** The code card takes only horizontal scrolling, so a wheel
  over it still moves the transcript.
- **One composer card.** The entry, the model / effort / mode dropdowns and a round Send button
  share one floating card. The dropdowns wrap at the 360 px window floor; they never overflow.
- **Cards only for machinery.** Tool calls and the agent's thinking are quiet, collapsible cards
  with a status pill. A tool line that carries only a status is a caption, not a card.
- **Calm empty states.** Compact status pages with one action and no feature tours.
- **Adwaita first.** Style classes and named colors before custom CSS. The custom CSS lives as
  named classes in `app/src/frontends/gui/css.ts`, so light and dark both work.
- **Visuals only.** The redesign kept the permission-dialog response order, focus, the default
  response, fail-closed answers, hooks, the transcript format and Enter / Shift+Enter unchanged.

The planned page of the main session is in [assistant.md](assistant.md).

## Screenshots

Shot on a headless mutter against the stand-in agent and a synthetic home under `/tmp`, so no
real path or conversation appears. The stand-in agent and the dev hooks that reach each state are
in [dev-fixtures.md](../dev-fixtures.md).

| State | 1280 px | 360 px |
|---|---|---|
| Conversation with thought and tool cards | ![](screenshots/conversation.png) | ![](screenshots/conversation-360.png) |
| Answer with tables, lists and code | ![](screenshots/markdown.png) | ![](screenshots/markdown-360.png) |
| The same, dark | ![](screenshots/markdown-dark.png) | ![](screenshots/markdown-dark-360.png) |
| Composer with model, effort and mode | ![](screenshots/config-row.png) | ![](screenshots/config-row-360.png) |
| Permission request | ![](screenshots/permission.png) | |
| First run (new chat) | ![](screenshots/first-run.png) | |
| Start with earlier chats, none open | ![](screenshots/startup.png) | |
| First run without an agent | ![](screenshots/no-agent.png) | |
| Notice banner | ![](screenshots/notice.png) | |
| Provider onboarding (no provider connected) | ![](screenshots/onboarding.png) | |
| Composer blocked by a host's model policy | ![](screenshots/model-policy.png) | |
