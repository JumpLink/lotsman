/**
 * Which local media files a transcript row refers to: an image the agent read, a screenshot a command
 * wrote, a recording or a PDF an answer names. The surface draws a preview for each (`media-preview.ts`).
 *
 * **Only what the row itself names.** A tool call's recorded input (`ToolCallView.rawInput`, the path a
 * `Read` was given, the command that wrote a screenshot) and the text of an answer — nothing else, and
 * never a guess from a directory listing. The file is opened by this window only, to draw it; nothing is
 * sent anywhere, and the agent gains no access it did not already use.
 *
 * **By extension, not by content.** The type decides which preview to build before anything is read;
 * the decoder that reads the file is the real test, and a file that is not what its name says shows
 * the plain tile. No `gi://` import, so Node tests this as well as GJS.
 */

export type MediaKind = 'image' | 'video' | 'audio' | 'pdf';

export interface MediaRef {
  /** Absolute, with `~` and `file://` resolved. */
  readonly path: string;
  readonly kind: MediaKind;
  /** The last path segment, for the tile and the viewer's title. */
  readonly name: string;
}

/**
 * Formats the toolkit decodes everywhere. SVG stays out, as in Curlew: drawing foreign vector markup
 * is not worth the parser it runs.
 */
const KIND_BY_EXTENSION: Readonly<Record<string, MediaKind>> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  avif: 'image',
  mp4: 'video',
  webm: 'video',
  mkv: 'video',
  mov: 'video',
  ogv: 'video',
  mp3: 'audio',
  ogg: 'audio',
  oga: 'audio',
  opus: 'audio',
  flac: 'audio',
  wav: 'audio',
  m4a: 'audio',
  pdf: 'pdf',
};

/** At most this many previews under one row: a glob over a screenshot folder is not a gallery. */
export const MEDIA_PER_ROW_MAX = 6;

/** Strings looked at in one tool input, and how deep — a large input is bounded, not walked whole. */
const INPUT_STRINGS_MAX = 64;
const INPUT_DEPTH_MAX = 4;

const EXTENSIONS = Object.keys(KIND_BY_EXTENSION).join('|');

/**
 * A path inside running text: starts at `/`, `~/` or `file://`, after a boundary a sentence or
 * markup puts there (not `:`, which would make `https://host/a.png` a path `//host/a.png`), and ends in a known extension followed by another boundary. No whitespace inside
 * — a path with a space is only recognised as a whole input value (`mediaRefsOfInput`).
 */
const PATH_IN_TEXT = new RegExp(
  `(?:^|(?<=[\\s"'\`(\\[<=,]))((?:file://|~/|/(?!/))[^\\s"'\`()<>\\[\\]{}|*]*?\\.(?:${EXTENSIONS}))(?=$|[\\s"'\`)\\]>,;:!?.])`,
  'gi',
);

/** The kind for a path by its extension, or `null` for anything this does not preview. */
export function mediaKindOf(path: string): MediaKind | null {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  return KIND_BY_EXTENSION[base.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * `candidate` as an absolute local path, or `null`. `~/` needs a home; `file://` is decoded; a
 * relative path is refused, because which directory it was relative to is the agent's, not ours.
 */
export function resolveLocalPath(candidate: string, home: string | null | undefined): string | null {
  let path = candidate.trim();
  if (/^file:\/\//i.test(path)) {
    const rest = path.slice('file://'.length);
    // `file://host/…` names another machine; only an empty host (or `localhost`) is this one.
    const local = rest.startsWith('/') ? rest : rest.startsWith('localhost/') ? rest.slice(9) : null;
    if (local === null) return null;
    try {
      path = decodeURIComponent(local);
    } catch {
      return null;
    }
  } else if (path === '~' || path.startsWith('~/')) {
    if (!home || !home.startsWith('/')) return null;
    path = home.replace(/\/+$/, '') + path.slice(1);
  }
  if (!path.startsWith('/') || path.includes('\0')) return null;
  // `/a/../b` is a real path too, but the preview's title should name the file the agent meant.
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.length === 0 ? null : `/${parts.join('/')}`;
}

/** A ref for `candidate` if it resolves to a local path with a previewable extension. */
function refOf(candidate: string, home: string | null | undefined): MediaRef | null {
  const path = resolveLocalPath(candidate, home);
  if (path === null) return null;
  const kind = mediaKindOf(path);
  if (kind === null) return null;
  return { path, kind, name: path.slice(path.lastIndexOf('/') + 1) };
}

/** Collect into `into`, deduplicated by path, up to `MEDIA_PER_ROW_MAX`. */
function add(into: MediaRef[], ref: MediaRef | null): void {
  if (ref === null || into.length >= MEDIA_PER_ROW_MAX) return;
  if (!into.some((known) => known.path === ref.path)) into.push(ref);
}

/** The media paths named in running text — an answer, a command line — in order of appearance. */
export function mediaRefsInText(text: string, home: string | null | undefined): MediaRef[] {
  const found: MediaRef[] = [];
  for (const match of text.matchAll(PATH_IN_TEXT)) {
    if (match[1] !== undefined) add(found, refOf(match[1], home));
    if (found.length >= MEDIA_PER_ROW_MAX) break;
  }
  return found;
}

/**
 * The media paths in a tool call's recorded input. A string that is a path as a whole counts as one,
 * spaces included (`{"file_path": "/tmp/a b.png"}`); any other string is scanned like text, which is
 * what finds `grim /tmp/shot.png` in a command.
 */
export function mediaRefsOfInput(rawInput: unknown, home: string | null | undefined): MediaRef[] {
  const found: MediaRef[] = [];
  let budget = INPUT_STRINGS_MAX;
  const visit = (value: unknown, depth: number): void => {
    if (budget <= 0 || found.length >= MEDIA_PER_ROW_MAX) return;
    if (typeof value === 'string') {
      budget--;
      // The text scan first: `/tmp/a.png && cp /tmp/b.png` starts and ends like one path but is two.
      // Only a value the scan finds nothing in may be a single path with a space in it.
      const inText = mediaRefsInText(value, home);
      if (inText.length > 0) for (const each of inText) add(found, each);
      else if (!value.includes('\n')) add(found, refOf(value, home));
      return;
    }
    if (depth >= INPUT_DEPTH_MAX || typeof value !== 'object' || value === null) return;
    const children = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
    for (const child of children) visit(child, depth + 1);
  };
  visit(rawInput, 0);
  return found;
}
