// Texts of the windows that nobody marked for translation.
//
// `check-i18n.js` compares catalogues with what the source marks, so a text without `_()` is invisible to it: the
// page for an API key stayed English for months. This looks where a text can only be for the person:
//   · in the GUI folders: what is handed to a widget property (`title`, `label`, …) or to a function that
//     draws its first argument, and the same properties in a Blueprint,
//   · in every file of the core: each sentence, except in the files of FOR_OTHERS, where sentences are also for an
//     agent, a log, a record or a terminal. A new file of that kind is added there by hand.
import { readFileSync } from 'node:fs';

import ts from 'typescript';

const MARKS = new Set(['_', 'N_', '_n', '_p', 'C_']);

/** Files of the core with sentences that are not, or not only, for the person at the window. */
const FOR_OTHERS = new Set([
  // For an agent.
  'packages/core/src/disk/folder-ready.ts',
  'packages/core/src/restore-folder.ts',
  'packages/core/src/take-over.ts',
  'app/src/core/mcp-reach.ts',
  'app/src/core/folder-proposal.ts',
  'app/src/core/memory-notice.ts',
  'app/src/core/processor-notice.ts',
  'app/src/core/self-control.ts',
  'app/src/core/session-desk.ts',
  'app/src/core/sent-messages.ts',
  'app/src/core/session-reset.ts',
  'app/src/core/agent-calls.ts',
  'app/src/core/disk-notice.ts',
  'app/src/core/main-session.ts',
  'app/src/core/quota.ts',
  'app/src/core/voice-notices.ts',
  'packages/core/src/dictation-context.ts',
  'packages/core/src/job.ts',
  'packages/core/src/limits/agent-limits.ts',
  'packages/core/src/fragment/blocks.ts',
  'packages/core/src/fragment/checker.ts',
  'packages/core/src/fragment/form.ts',
  'packages/core/src/fragment/expression.ts',
  'packages/core/src/fragment/sliders.ts',
  'packages/core/src/fragment/fragment.ts',
  'packages/core/src/fragment/page.ts',
  'packages/core/src/fragment/show-tool.ts',
  'packages/core/src/limits/relay.ts',
  'packages/core/src/naming.ts',
  'packages/core/src/questions/person-ask.ts',
  'packages/core/src/questions/person-server.ts',
  'packages/core/src/task/precheck.ts',
  'packages/core/src/voice-context.ts',
  'packages/core/src/voice-tags.ts',
  // For the record of a session, which stays English and is translated where it is drawn.
  'packages/core/src/agent-session.ts',
  // For a log, a terminal, another device or whoever writes a settings file, a skill or a host.
  'packages/core/src/agents/claude.ts',
  'packages/core/src/limits/host-limits.ts',
  'packages/core/src/new-session.ts',
  'packages/core/src/questions/answer.ts',
  'packages/core/src/questions/device-node.ts',
  'packages/core/src/questions/take-over-link.ts',
  'packages/core/src/task/skill.ts',
  'app/src/core/continue-sessions.ts',
  'app/src/core/memory-agent.ts',
  'app/src/core/session-host.ts',
  'app/src/core/answer-inbox.ts',
  'app/src/core/auto-updates.ts',
  'app/src/core/config-files.ts',
  'app/src/core/devices-state.ts',
  'app/src/core/folder-keeper.ts',
  'app/src/core/global-mcp.ts',
  'app/src/core/host-turns.ts',
  'app/src/core/interrupted.ts',
  'app/src/core/mcp-oauth.ts',
  'app/src/core/notices.ts',
  'app/src/core/session-list.ts',
  'app/src/core/session-tmp.ts',
  'app/src/core/settings.ts',
  'packages/core/src/agents/accounts.ts',
  'packages/core/src/agents/detect.ts',
  'packages/core/src/agents/dev-agent.ts',
  'packages/core/src/agents/install.ts',
  'packages/core/src/agents/stdio.ts',
  'packages/core/src/auth.ts',
  'packages/core/src/custom/api.ts',
  'packages/core/src/custom/file.ts',
  'packages/core/src/host/remote-backend.ts',
  'packages/core/src/host/unwatched-cards.ts',
  'packages/core/src/mcp/client.ts',
  'packages/core/src/mcp/connect-server.ts',
  'packages/core/src/parse.ts',
  'packages/core/src/profile/profile.ts',
  'packages/core/src/profile/schema.ts',
  'packages/core/src/questions/ask.ts',
  'packages/core/src/questions/question.ts',
  'packages/core/src/quota.ts',
  'packages/core/src/run.ts',
  'packages/core/src/schema.ts',
  'packages/core/src/task/gate.ts',
  'packages/core/src/turn.ts',
  'packages/core/src/users/schema.ts',
  'packages/core/src/users/users.ts',
  // Names of programs and models.
  'packages/core/src/agents/opencode.ts',
  'packages/core/src/transcribe.ts',
  // Options of a question on the wire: `permission.ts` draws them by their kind.
  'packages/core/src/limits/relay-question.ts',
  'packages/core/src/questions/window-publish.ts',
  // Shell scripts.
  'app/src/core/own-folders.ts',
  'app/src/core/worktree-desk.ts',
  'packages/core/src/disk/old-files.ts',
  'packages/core/src/disk/session-folders.ts',
  'packages/core/src/disk/lost-folder.ts',
  'packages/core/src/disk/saved-folder.ts',
]);

const PROPERTIES = new Set(
  'title subtitle label heading body description tooltip tooltipText placeholderText text buttonLabel'.split(
    ' ',
  ),
);
/** Methods and functions whose text argument is drawn: the argument's index. */
const DRAWS = new Map([
  ...'set_title set_subtitle set_label set_text set_heading set_body set_description set_tooltip_text'
    .split(' ')
    .map((name) => [name, 0]),
  ...'set_placeholder_text plainLabel button whole'.split(' ').map((name) => [name, 0]),
  ['add_response', 1],
  ['set_response_label', 1],
]);

/** Names that are the same in every language. */
const NAMES = /\b(Lotsman|OpenCode|Claude Code|Claude|Pi|Codex|Ollama|LM Studio|GNOME|Dev)\b/g;
const WORD = /\p{L}{3,}/u;
const isText = (text) => WORD.test(text.replace(NAMES, '')) && !/^[a-z0-9_.:/-]+$/.test(text.trim());
/** Two words side by side and a capital at the start: a sentence, not an id, a path or a command. */
const isSentence = (text) =>
  isText(text) && /^\s*[\p{Lu}{"“]/u.test(text) && /\p{L}{2,} \p{L}{2,}/u.test(text.replace(NAMES, ''));

/** The text of a literal, `{}` for what is put into it; `null` for anything else. */
function textOf(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('');
  if (ts.isParenthesizedExpression(node)) return textOf(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [textOf(node.left), textOf(node.right)];
    return left === null && right === null ? null : `${left ?? '{}'}${right ?? '{}'}`;
  }
  return null;
}

/** The literals an expression can turn out to be: through `a ? b : c` and `a ?? b`, never into a call. */
function* outcomes(node) {
  if (textOf(node) !== null) yield node;
  else if (ts.isParenthesizedExpression(node)) yield* outcomes(node.expression);
  else if (ts.isConditionalExpression(node)) {
    yield* outcomes(node.whenTrue);
    yield* outcomes(node.whenFalse);
  } else if (ts.isBinaryExpression(node)) {
    yield* outcomes(node.left);
    yield* outcomes(node.right);
  }
}

const calledName = (call) =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText();

function inTypeScript(file, source, everySentence) {
  const found = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const report = (node, text) =>
    found.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, text });
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isCallExpression(node)) {
      const name = calledName(node);
      if (MARKS.has(name) || name.startsWith('console.')) return;
      const drawn = node.arguments[DRAWS.get(name) ?? -1];
      if (!everySentence && drawn)
        for (const literal of outcomes(drawn)) if (isText(textOf(literal))) report(literal, textOf(literal));
    }
    if (!everySentence && ts.isPropertyAssignment(node) && PROPERTIES.has(node.name.getText()))
      for (const literal of outcomes(node.initializer))
        if (isText(textOf(literal))) report(literal, textOf(literal));
    if (everySentence && textOf(node) !== null) {
      if (isSentence(textOf(node))) report(node, textOf(node));
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

function inBlueprint(file, source) {
  return source.split('\n').flatMap((line, index) => {
    const text =
      /^\s*(?:title|subtitle|label|heading|body|description|tooltip-text|placeholder-text): "([^"]*)"/.exec(
        line,
      )?.[1];
    return text !== undefined && isText(text) ? [{ file, line: index + 1, text }] : [];
  });
}

const GUI = ['packages/widget/src/', 'app/src/frontends/gui/'];
const CORE = ['packages/core/src/', 'packages/page/src/', 'app/src/core/'];

/** `files`: sources of the app and its packages, relative to `root`. */
export function unmarkedTexts(root, files) {
  return files.flatMap((file) => {
    // A stand-in for tests and pictures is never on a person's screen.
    if (file.endsWith('-hook.ts')) return [];
    const source = readFileSync(`${root}/${file}`, 'utf8');
    if (file.endsWith('.blp')) return inBlueprint(file, source);
    if (GUI.some((folder) => file.startsWith(folder))) return inTypeScript(file, source, false);
    const checked = CORE.some((folder) => file.startsWith(folder)) && !FOR_OTHERS.has(file);
    return checked ? inTypeScript(file, source, true) : [];
  });
}

/** Files of the app that translate with the packages' catalogue, which does not have the app's texts. */
export function wrongTranslator(root, files) {
  return files.filter(
    (file) =>
      file.startsWith('app/') &&
      [
        ...readFileSync(`${root}/${file}`, 'utf8').matchAll(/^import \{([^}]*)\} from '@lotsman\/core';$/gm),
      ].some(([, names]) => names.split(',').some((name) => MARKS.has(name.trim()))),
  );
}
