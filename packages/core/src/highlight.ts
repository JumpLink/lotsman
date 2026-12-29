/**
 * Code as Pango markup with its words coloured, for a label.
 *
 * The grammars are highlight.js's. Its result is HTML of one shape only: escaped text and
 * `<span class="…">`. Each class becomes a colour of `CODE_COLOURS`, or a span without one, so the nesting stays
 * whole. Nothing here guesses a language: an unknown one is plain text, not wrong colours.
 */

import hljs from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

import { escapeMarkup } from './markdown.ts';

const GRAMMARS: Record<string, LanguageFn> = {
  bash,
  c,
  cpp,
  css,
  diff,
  go,
  ini,
  java,
  javascript,
  json,
  markdown,
  php,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};

/** The other names an agent writes behind a fence. */
const ALIASES: Record<string, string> = {
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  h: 'c',
  'c++': 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  scss: 'css',
  patch: 'diff',
  golang: 'go',
  toml: 'ini',
  conf: 'ini',
  desktop: 'ini',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsonc: 'json',
  json5: 'json',
  md: 'markdown',
  py: 'python',
  python3: 'python',
  rs: 'rust',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  html: 'xml',
  svg: 'xml',
  yml: 'yaml',
};

type Shade = 'keyword' | 'string' | 'number' | 'comment' | 'name' | 'variable' | 'added' | 'removed';

/** On a code card's background (`@view_bg_color`: white, or #1d1d20), each at a contrast of 4.5 or more. */
export const CODE_COLOURS: Record<'light' | 'dark', Record<Shade, string>> = {
  light: {
    keyword: '#813d9c',
    string: '#1b7340',
    number: '#a34300',
    comment: '#6a6a70',
    name: '#1a5fb4',
    variable: '#865e3c',
    added: '#1b7340',
    removed: '#b8182a',
  },
  dark: {
    keyword: '#dc8add',
    string: '#8fd9a0',
    number: '#ffbe6f',
    comment: '#9a9aa2',
    name: '#99c1f1',
    variable: '#e0c4a0',
    added: '#8fd9a0',
    removed: '#ff9a91',
  },
};

/** highlight.js's classes by the shade they get; one that is missing keeps the text's own colour. */
const SHADES: Record<string, Shade> = {
  keyword: 'keyword',
  literal: 'keyword',
  'selector-tag': 'keyword',
  'template-tag': 'keyword',
  string: 'string',
  regexp: 'string',
  quote: 'comment',
  comment: 'comment',
  meta: 'comment',
  number: 'number',
  symbol: 'number',
  bullet: 'number',
  title: 'name',
  name: 'name',
  section: 'name',
  built_in: 'name',
  type: 'name',
  'selector-class': 'name',
  'selector-id': 'name',
  attr: 'variable',
  attribute: 'variable',
  property: 'variable',
  variable: 'variable',
  'template-variable': 'variable',
  addition: 'added',
  deletion: 'removed',
};

/** Longer code stays plain: a frame must not wait for it (20,000 characters: 13 ms on a PC, a phone is slower). */
export const HIGHLIGHT_MAX_CHARS = 12_000;

/** The grammar for the name behind a fence, or `null` when there is none. */
export function codeLanguage(name: string): string | null {
  const wanted = name.trim().toLowerCase();
  const grammar = Object.hasOwn(ALIASES, wanted) ? ALIASES[wanted]! : wanted;
  return Object.hasOwn(GRAMMARS, grammar) ? grammar : null;
}

/** `code` as Pango markup in the colours for a light or dark window; escaped and plain without a grammar. */
export function highlightMarkup(code: string, language: string, dark: boolean): string {
  const grammar = codeLanguage(language);
  if (grammar === null || code.length > HIGHLIGHT_MAX_CHARS) return escapeMarkup(code);
  // Registered on first use: a grammar costs time to build, and most chats need one or two.
  if (!hljs.getLanguage(grammar)) hljs.registerLanguage(grammar, GRAMMARS[grammar]!);
  const html = hljs.highlight(code, { language: grammar, ignoreIllegals: true }).value;
  const colours = CODE_COLOURS[dark ? 'dark' : 'light'];
  return html.replace(/<span class="([^"]*)">/g, (_tag, classes: string) => {
    const first = classes.split(' ')[0]!.replace(/^hljs-/, '');
    const shade = Object.hasOwn(SHADES, first) ? SHADES[first] : undefined;
    return shade === undefined ? '<span>' : `<span foreground="${colours[shade]}">`;
  });
}
