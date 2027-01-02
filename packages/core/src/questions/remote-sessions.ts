/**
 * Sessions of other devices, read only (ADR 0034 §4–§8, plan 4.1–4.2).
 *
 * **On the wire.** `s.list` answers the origin's sessions as `WireSession`s: id, agent, the working
 * folder's last segment (never the full path), label, `updatedAt`, `parent` and `activity`. `s.read`
 * answers a window of the transcript as `WireEntry`s: kind, text, time and a tool line's kind, title and
 * status, plus which line is a sent message (and how many pictures it had) and why a turn failed, so the
 * viewer can say it and offer the message again. **No tool input, no images, no host payload** cross. Both need `view`, checked when a call
 * arrives (`DeviceNode`).
 *
 * **In memory.** `RemoteSessions` keeps what a viewer was told, per device, and nothing else: no file,
 * no store. A device that disconnects or loses `view` is dropped with `forget`; the window drops the
 * whole cache when it closes. Phase 3 (prompting a remote session) adds a call of the same shape
 * (`s.prompt`); nothing here assumes the transcript cannot grow from this side.
 *
 * Pure: no `gi://`, no timer. The window drives the polls.
 */

import { createHash } from 'node:crypto';

import {
  archivedIds,
  byRecency,
  isAgentChild,
  isFavourite,
  isPageName,
  type Delivery,
  type EntryKind,
  type EntryFragment,
  type EntryNotice,
  type FragmentAnswer,
  type ListedSession,
  type TranscriptEntry,
  type TranscriptTail,
  type TurnFailure,
} from '@lotsman/session';

import { readAnswer } from '../fragment/answer.ts';
import { readFragment } from '../fragment/fragment.ts';
import { isAvatarGlyph } from '../naming.ts';

export const METHOD_SESSIONS = 's.list';
export const METHOD_READ = 's.read';
/** How many entries a snapshot carries: the transcript window's own size. */
export const READ_WINDOW = 150;
/** What the lines of one answer may take: a message on the channel holds 1 MiB. */
const READ_MAX_BYTES = 1000 * 1024;
const TEXT_MAX = 20_000;
const LIST_MAX = 500;
const REASON_MAX = TEXT_MAX;
/** How many messages one line may speak of. */
const DELIVERY_MAX = 100;
const FRAGMENT_ID_MAX = 300;

export type RemoteActivity = 'waiting' | 'running';

export interface WireSession {
  readonly id: string;
  readonly agent: string;
  /** The working folder's last segment, never the full path. */
  readonly folder: string;
  readonly label: string;
  readonly updatedAt: string;
  readonly parent?: string;
  /**
   * Where `parent` runs, when not on the serving device (ADR 0034 amendment §11): `here` means the
   * device that asked for the list, any other value a paired device's id. Absent: on the serving device.
   */
  readonly parentDevice?: string;
  readonly activity?: RemoteActivity;
  /** Its agent runs, and the device that asked for the list may restart it (#433). */
  readonly mayRestart?: true;
  /** Put away there, by itself or with the session that started it (ADR 0055). */
  readonly archived?: true;
  /** The device that asked for the list may archive and delete it. Absent also: a Lotsman from before that. */
  readonly mayArchive?: true;
  /** A favourite there (ADR 0067), and whether the device that asked may change that. Absent also: an older Lotsman. */
  readonly favourite?: true;
  readonly mayFavourite?: true;
  /**
   * Set when another device took this session over (ADR 0040): where it went. `device` is `here` for
   * the device that asked for the list, otherwise a paired device's id. Display only.
   */
  readonly movedTo?: { readonly device: string; readonly name: string; readonly at: string };
  /** The agent of `parent` runs it by itself, as a subagent (ADR 0051): it can only be read. */
  readonly agentChild?: true;
  /** The avatar's symbol the naming agent picked (ADR 0039), one of `AVATAR_GLYPHS`. Absent: hashed. */
  readonly icon?: string;
}

/** `WireSession.parentDevice` for a parent on the device that reads the list. */
export const PARENT_ON_READER = 'here';

export interface WireEntry {
  readonly kind: EntryKind;
  readonly text: string;
  readonly at: string;
  readonly tool?: { readonly kind?: string; readonly title?: string; readonly status?: string };
  readonly prompt?: true;
  /** How many pictures the message had; they stay on the origin. */
  readonly pictures?: number;
  readonly failure?: TurnFailure;
  readonly notice?: EntryNotice;
  readonly delivery?: Delivery;
  /** What the agent showed (ADR 0065). `data` is checked by whoever draws it (`readFragment`). */
  readonly fragment?: EntryFragment;
  /** The fragment this message answers. */
  readonly answers?: FragmentAnswer;
}

export interface WireTranscript {
  readonly id: string;
  /** How many entries the session has now. */
  readonly total: number;
  /** The index of `entries[0]`. */
  readonly from: number;
  readonly entries: readonly WireEntry[];
  /** `SessionRecord.revision`. Absent: never cut, or a device from before the field. */
  readonly revision?: number;
}

const cap = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? '';
}

/**
 * `reader` is the asking device's id: a parent there is sent as `PARENT_ON_READER`. `mayRestart`: that
 * device may restart the agent, which runs. `shelf`: whether the session is archived, and whether that device
 * may change it.
 */
export function toWireSession(
  record: ListedSession,
  activity?: RemoteActivity,
  reader?: string,
  mayRestart = false,
  shelf: {
    readonly archived?: boolean;
    readonly mayArchive?: boolean;
    readonly mayFavourite?: boolean;
  } = {},
): WireSession {
  const parentDevice =
    record.parent === undefined || record.parentDevice === undefined
      ? undefined
      : record.parentDevice === reader
        ? PARENT_ON_READER
        : record.parentDevice;
  return {
    id: record.id,
    agent: cap(record.agent, 100),
    folder: cap(lastSegment(record.cwd), 200),
    label: cap(record.label, 300),
    updatedAt: record.updatedAt,
    ...(record.parent !== undefined ? { parent: record.parent } : {}),
    ...(parentDevice !== undefined ? { parentDevice } : {}),
    ...(isAgentChild(record) ? { agentChild: true as const } : {}),
    ...(activity !== undefined ? { activity } : {}),
    ...(mayRestart ? { mayRestart: true as const } : {}),
    ...(shelf.archived ? { archived: true as const } : {}),
    ...(shelf.mayArchive ? { mayArchive: true as const } : {}),
    ...(isFavourite(record) && !shelf.archived ? { favourite: true as const } : {}),
    ...(shelf.mayFavourite ? { mayFavourite: true as const } : {}),
    ...(record.movedTo !== undefined
      ? {
          movedTo: {
            device: record.movedTo.device === reader ? PARENT_ON_READER : record.movedTo.device,
            name: cap(record.movedTo.name, 100),
            at: record.movedTo.at,
          },
        }
      : {}),
    ...(record.avatarIcon !== undefined && isAvatarGlyph(record.avatarIcon)
      ? { icon: record.avatarIcon }
      : {}),
  };
}

/**
 * What `s.list` answers with: a list the other side takes whole, so subagents never push a session out, nor
 * do the archived ones push out what is in the list.
 */
export function wireListed(
  records: readonly ListedSession[],
  archived: ReadonlySet<string> = archivedIds(records),
): ListedSession[] {
  const sessions = records.filter((record) => !isAgentChild(record));
  const listed = sessions.filter(({ id }) => !archived.has(id));
  const own = [
    // However old: they are the ones that always stay in sight.
    ...listed.filter(isFavourite),
    ...listed.filter((record) => !isFavourite(record)),
    ...sessions.filter(({ id }) => archived.has(id)),
  ];
  const subagents = records.filter((record) => isAgentChild(record)).sort(byRecency);
  return [...own.slice(0, LIST_MAX), ...subagents.slice(0, Math.max(0, LIST_MAX - own.length))];
}

/** One line of a record as it may cross: the line's own text and a tool line's head, nothing else. */
export function toWireEntry(entry: TranscriptEntry): WireEntry {
  const { tool, failure, notice, delivery, fragment, answers } = entry;
  const pictures = entry.images?.length ?? entry.picturesLeft ?? 0;
  return {
    kind: entry.kind,
    text: cap(entry.text, TEXT_MAX),
    at: entry.at,
    ...(tool
      ? {
          tool: {
            ...(tool.kind !== undefined ? { kind: cap(tool.kind, 40) } : {}),
            ...(tool.title !== undefined ? { title: cap(tool.title, 500) } : {}),
            ...(tool.status !== undefined ? { status: cap(tool.status, 40) } : {}),
          },
        }
      : {}),
    ...(entry.prompt ? { prompt: true as const } : {}),
    ...(entry.kind === 'user' && pictures > 0 ? { pictures } : {}),
    ...(failure
      ? {
          failure: {
            kind: cap(failure.kind, 40),
            ...(failure.reason !== undefined ? { reason: cap(failure.reason, REASON_MAX) } : {}),
            ...(failure.until !== undefined ? { until: failure.until } : {}),
            ...(failure.bytes !== undefined ? { bytes: failure.bytes } : {}),
          },
        }
      : {}),
    ...(notice
      ? {
          notice: {
            title: cap(notice.title, 500),
            ...(notice.detail !== undefined ? { detail: cap(notice.detail, TEXT_MAX) } : {}),
            ...(notice.severity !== undefined ? { severity: cap(notice.severity, 40) } : {}),
            ...(notice.model !== undefined ? { model: cap(notice.model, 200) } : {}),
            ...(notice.effort !== undefined ? { effort: cap(notice.effort, 200) } : {}),
            ...(notice.before !== undefined ? { before: cap(notice.before, 200) } : {}),
          },
        }
      : {}),
    ...(delivery
      ? { delivery: { of: delivery.of.slice(0, DELIVERY_MAX), state: cap(delivery.state, 40) } }
      : {}),
    // Shown to the person, so it is no tool input that stays here.
    ...(fragment ? { fragment: { ...fragment } } : {}),
    ...(answers ? { answers: { fragment: answers.fragment, values: [...answers.values] } } : {}),
  };
}

/**
 * The answer to `s.read`: without `after` the newest `READ_WINDOW` entries, with `after` the entries
 * from that index on (at most `READ_WINDOW`, so a long gap is a snapshot again; `windowStart`). Only the
 * newest of them that fit into one message.
 */
export function toWireTranscript({ head, total, from, entries }: TranscriptTail): WireTranscript {
  const wire = entries.map(toWireEntry);
  let start = wire.length;
  for (let bytes = 0; start > 0; start--) {
    bytes += Buffer.byteLength(JSON.stringify(wire[start - 1])) + 1;
    if (bytes > READ_MAX_BYTES) break;
  }
  return {
    id: head.id,
    total,
    from: from + start,
    entries: wire.slice(start),
    ...(head.revision !== undefined ? { revision: head.revision } : {}),
  };
}

/** A line of the wire as a transcript draws it. A host line lost its payload on the way: it is a note. */
export function transcriptEntryOf(entry: WireEntry): TranscriptEntry {
  return {
    kind: entry.kind === 'host' ? 'system' : entry.kind,
    text: entry.text,
    at: entry.at,
    ...(entry.tool ? { tool: { ...entry.tool } } : {}),
    ...(entry.prompt ? { prompt: true as const } : {}),
    ...(entry.pictures ? { picturesLeft: entry.pictures } : {}),
    ...(entry.failure ? { failure: { ...entry.failure } } : {}),
    ...(entry.notice ? { notice: { ...entry.notice } } : {}),
    ...(entry.delivery ? { delivery: { ...entry.delivery } } : {}),
    ...(entry.fragment ? { fragment: { ...entry.fragment } } : {}),
    ...(entry.answers ? { answers: { ...entry.answers } } : {}),
  };
}

const KINDS: ReadonlySet<string> = new Set(['user', 'agent', 'thought', 'tool', 'system', 'host']);
const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max + 1;
const isDate = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

/** `movedTo` from a peer: whole or not at all, like the store's own check. */
function wireMovedTo(value: unknown): { movedTo?: WireSession['movedTo'] } {
  if (typeof value !== 'object' || value === null) return {};
  const v = value as Record<string, unknown>;
  if (!isText(v['device'], 200) || !isText(v['name'], 101) || !isDate(v['at'])) return {};
  return { movedTo: { device: v['device'], name: v['name'], at: v['at'] } };
}

/** A line's extras from a peer, each one whole or dropped: the line itself is still worth showing. */
function wireExtras(
  e: Record<string, unknown>,
): Pick<WireEntry, 'prompt' | 'pictures' | 'failure' | 'notice' | 'delivery' | 'fragment' | 'answers'> {
  const { prompt, pictures } = e;
  const failure = e['failure'] as Record<string, unknown> | null | undefined;
  const notice = e['notice'] as Record<string, unknown> | null | undefined;
  const delivery = e['delivery'] as Record<string, unknown> | null | undefined;
  const of = delivery?.['of'];
  const fragment = e['fragment'] as Record<string, unknown> | null | undefined;
  const shown = e['kind'] === 'agent' ? readFragment(fragment?.['data']) : null;
  const answers = e['kind'] === 'user' ? readAnswer(e['answers']) : null;
  const count = Number.isInteger(pictures) && (pictures as number) > 0 ? (pictures as number) : 0;
  return {
    ...(e['kind'] === 'user' && prompt === true ? { prompt: true as const } : {}),
    ...(e['kind'] === 'user' && count > 0 ? { pictures: count } : {}),
    ...(e['kind'] === 'system' && typeof failure === 'object' && failure && isText(failure['kind'], 41)
      ? {
          failure: {
            kind: failure['kind'],
            ...(isText(failure['reason'], REASON_MAX) ? { reason: failure['reason'] } : {}),
            ...(isDate(failure['until']) ? { until: failure['until'] } : {}),
            ...(Number.isSafeInteger(failure['bytes']) ? { bytes: failure['bytes'] as number } : {}),
          },
        }
      : {}),
    ...(e['kind'] === 'system' && typeof notice === 'object' && notice && isText(notice['title'], 501)
      ? {
          notice: {
            title: notice['title'],
            ...(isText(notice['detail'], TEXT_MAX) ? { detail: notice['detail'] } : {}),
            ...(isText(notice['severity'], 41) ? { severity: notice['severity'] } : {}),
            ...(isText(notice['model'], 201) ? { model: notice['model'] } : {}),
          },
        }
      : {}),
    ...(e['kind'] === 'system' &&
    isText(delivery?.['state'], 41) &&
    Array.isArray(of) &&
    of.length <= DELIVERY_MAX &&
    of.every(isDate)
      ? { delivery: { of, state: delivery['state'] } }
      : {}),
    // One this version cannot read is its text. The data is what the check built, not what was sent.
    ...(shown && isText(fragment?.['id'], FRAGMENT_ID_MAX)
      ? {
          fragment: {
            id: fragment['id'],
            data: shown,
            ...(isPageName(fragment['page']) ? { page: fragment['page'] } : {}),
          },
        }
      : {}),
    ...(answers ? { answers } : {}),
  };
}

export function parseWireSessions(value: unknown): WireSession[] | null {
  const list = (value as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(list) || list.length > LIST_MAX) return null;
  const out: WireSession[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) return null;
    const v = item as Record<string, unknown>;
    if (!isText(v['id'], 200) || !isText(v['agent'], 101) || !isText(v['folder'], 201)) return null;
    if (!isText(v['label'], 301) || !isDate(v['updatedAt'])) return null;
    const activity = v['activity'] === 'waiting' || v['activity'] === 'running' ? v['activity'] : undefined;
    out.push({
      id: v['id'],
      agent: v['agent'],
      folder: v['folder'],
      label: v['label'],
      updatedAt: v['updatedAt'],
      ...(isText(v['parent'], 200) ? { parent: v['parent'] } : {}),
      ...(isText(v['parent'], 200) && isText(v['parentDevice'], 200)
        ? { parentDevice: v['parentDevice'] }
        : {}),
      ...(isText(v['parent'], 200) && v['agentChild'] === true ? { agentChild: true as const } : {}),
      ...(activity ? { activity } : {}),
      ...(v['mayRestart'] === true ? { mayRestart: true as const } : {}),
      ...(v['archived'] === true ? { archived: true as const } : {}),
      ...(v['mayArchive'] === true ? { mayArchive: true as const } : {}),
      ...(v['favourite'] === true ? { favourite: true as const } : {}),
      ...(v['mayFavourite'] === true ? { mayFavourite: true as const } : {}),
      ...wireMovedTo(v['movedTo']),
      // An icon off the list is dropped, not refused: the row keeps its hashed symbol.
      ...(isAvatarGlyph(v['icon']) ? { icon: v['icon'] } : {}),
    });
  }
  return out;
}

/**
 * What an answer to `s.list` is called: the same for the same sessions. A reader names the list it has
 * (`have`), and an origin that still has that one answers `{ same: tag }` instead of the list. A device from
 * before the field ignores `have` and sends the list; one that does not ask gets no tag.
 */
export function listTag(sessions: readonly WireSession[]): string {
  return createHash('sha256').update(JSON.stringify(sessions)).digest('base64').slice(0, 24);
}

/** The answer to `s.list` and `devices.list` for a reader that has the list `have`. */
export function listAnswer(sessions: readonly WireSession[], have: unknown, tag = listTag): unknown {
  if (typeof have !== 'string') return { sessions };
  const now = tag(sessions);
  return have === now ? { same: now } : { sessions, tag: now };
}

/**
 * The reader's end of `listAnswer`, one list per device. **A list that did not change is the very same array
 * as before**: it is not sent, not checked and not compared again, and whoever draws it sees that by `===`.
 */
export class KnownLists {
  readonly #lists = new Map<string, { tag: string | null; sessions: WireSession[] }>();

  /** Ask through `call`; `null` when the answer is no session list. */
  async ask(device: string, call: (have: string) => Promise<unknown>): Promise<WireSession[] | null> {
    const known = this.#lists.get(device);
    let reply: unknown;
    try {
      reply = await call(known?.tag ?? '');
    } catch (error) {
      if (isRefusal(error)) this.#lists.delete(device);
      throw error;
    }
    const { same, tag } = (reply ?? {}) as { same?: unknown; tag?: unknown };
    if (known && known.tag !== null && same === known.tag) return known.sessions;
    const sessions = parseWireSessions(reply);
    if (!sessions) return null;
    this.#lists.set(device, { tag: isText(tag, 100) && tag !== '' ? tag : null, sessions });
    return sessions;
  }

  forget(device: string): void {
    this.#lists.delete(device);
  }

  clear(): void {
    this.#lists.clear();
  }
}

export function parseWireTranscript(value: unknown): WireTranscript | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const { total, from, entries } = v;
  if (!isText(v['id'], 200) || !Number.isInteger(total) || !Number.isInteger(from)) return null;
  if (!Array.isArray(entries) || entries.length > READ_WINDOW) return null;
  const out: WireEntry[] = [];
  for (const item of entries) {
    if (typeof item !== 'object' || item === null) return null;
    const e = item as Record<string, unknown>;
    if (!KINDS.has(e['kind'] as string) || !isText(e['text'], TEXT_MAX) || !isDate(e['at'])) return null;
    const t =
      typeof e['tool'] === 'object' && e['tool'] !== null ? (e['tool'] as Record<string, unknown>) : null;
    out.push({
      kind: e['kind'] as EntryKind,
      text: e['text'],
      at: e['at'],
      ...(t
        ? {
            tool: {
              ...(isText(t['kind'], 41) ? { kind: t['kind'] } : {}),
              ...(isText(t['title'], 501) ? { title: t['title'] } : {}),
              ...(isText(t['status'], 41) ? { status: t['status'] } : {}),
            },
          }
        : {}),
      ...wireExtras(e),
    });
  }
  const revision = v['revision'];
  return {
    id: v['id'],
    total: total as number,
    from: from as number,
    entries: out,
    ...(Number.isInteger(revision) ? { revision: revision as number } : {}),
  };
}

/**
 * A device said no, by code: `@gjsify/peer`'s `RpcError` and the local link both carry it. Matched
 * like a code, never by wording.
 */
function isRefusal(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'forbidden';
}

/** What a viewer asks of another device: `DeviceNode.listSessions` / `readSession`. */
export interface SessionFetcher {
  /** The same array as last time when nothing changed there (`KnownLists`); not to be written to. */
  listSessions(device: string): Promise<WireSession[]>;
  readSession(device: string, id: string, after?: number): Promise<WireTranscript>;
  /** One piece of a page there, unchecked (`fetchPage`). Absent: no page comes this way. */
  readPagePiece?(device: string, id: string, page: string, at: number): Promise<unknown>;
}

/** One device's sessions as the viewer last heard them. */
export interface RemoteDevice {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly sessions: readonly WireSession[];
}

interface Followed {
  entries: WireEntry[];
  /** The index of `entries[0]` on the origin. */
  from: number;
  total: number;
  revision: number;
}

/**
 * The viewer's memory of other devices' sessions. Lists are kept while a device is offline (greyed,
 * "last heard") until `forget` or the window closes; transcripts only while followed.
 */
export class RemoteSessions {
  readonly #fetcher: SessionFetcher;
  readonly #devices = new Map<string, { name: string; online: boolean; sessions: WireSession[] }>();
  readonly #followed = new Map<string, Followed>();
  #changes = 0;

  constructor(fetcher: SessionFetcher) {
    this.#fetcher = fetcher;
  }

  /** Another number whenever `devices()` says something else: what was drawn for one need not be drawn again. */
  get changes(): number {
    return this.#changes;
  }

  /** Every device heard from, in the order first seen. */
  devices(): RemoteDevice[] {
    return [...this.#devices].map(([id, d]) => ({ id, ...d }));
  }

  has(device: string, sessionId: string): boolean {
    return this.#devices.get(device)?.sessions.some((session) => session.id === sessionId) === true;
  }

  session(device: string, sessionId: string): WireSession | null {
    return this.#devices.get(device)?.sessions.find((session) => session.id === sessionId) ?? null;
  }

  /**
   * Ask a device for its list. `online: false` keeps the last list, greyed; a refusal (`forbidden`:
   * revoked, no `view` any more) forgets the device. Any other failure — a timeout, a channel that
   * closed inside presence's grace, a malformed answer — keeps the last list as it was: forgetting
   * there made the rows vanish and return on the next poll (#334). Returns whether anything shown
   * changed.
   */
  async refresh(device: string, name: string, online: boolean): Promise<boolean> {
    if (!online) return this.presence(device, name, false);
    let sessions: WireSession[];
    try {
      sessions = await this.#fetcher.listSessions(device);
    } catch (error) {
      return isRefusal(error) ? this.forget(device) : false;
    }
    const known = this.#devices.get(device);
    if (known && (known.sessions === sessions || same(known.sessions, sessions)))
      return this.presence(device, name, true);
    this.#devices.set(device, { name, online: true, sessions });
    this.#changes++;
    return true;
  }

  /** What is known of a device without asking it: its name, and whether it is there. Its list stays. */
  presence(device: string, name: string, online: boolean): boolean {
    const known = this.#devices.get(device);
    if (!known || (known.online === online && (known.name === name || !online))) return false;
    known.online = online;
    if (online) known.name = name;
    this.#changes++;
    return true;
  }

  /** Drop everything about a device (revoked, `view` taken away). */
  forget(device: string): boolean {
    for (const key of [...this.#followed.keys()])
      if (key.startsWith(`${device}\u001f`)) this.#followed.delete(key);
    if (!this.#devices.delete(device)) return false;
    this.#changes++;
    return true;
  }

  /** The transcript as last read; empty before the first `follow`. */
  transcript(device: string, sessionId: string): readonly WireEntry[] {
    return this.#followed.get(keyOf(device, sessionId))?.entries ?? [];
  }

  /**
   * Read on from where the viewer is: a snapshot the first time, then only new entries. A shorter
   * `total` means the session started over, and the viewer takes a new snapshot. So does another
   * `revision`: the transcript was cut, and may have grown past the viewer's position since. Returns
   * whether the transcript changed.
   */
  async follow(device: string, sessionId: string): Promise<boolean> {
    const key = keyOf(device, sessionId);
    const known = this.#followed.get(key);
    const after = known ? known.from + known.entries.length : undefined;
    let answer = await this.#fetcher.readSession(device, sessionId, after);
    const cut = known !== undefined && (answer.revision ?? 0) !== known.revision;
    // What came is only the lines after a position that means nothing any more.
    if (cut) answer = await this.#fetcher.readSession(device, sessionId);
    if (!known || cut || answer.total < known.total || answer.from !== after) {
      this.#followed.set(key, {
        entries: [...answer.entries],
        from: answer.from,
        total: answer.total,
        revision: answer.revision ?? 0,
      });
      return true;
    }
    known.total = answer.total;
    if (answer.entries.length === 0) return false;
    known.entries.push(...answer.entries);
    // Keep the window the size a snapshot has, so a long watch does not grow without end.
    const over = known.entries.length - READ_WINDOW * 2;
    if (over > 0) {
      known.entries.splice(0, over);
      known.from += over;
    }
    return true;
  }

  /** Stop following a transcript (its page closed). */
  unfollow(device: string, sessionId: string): void {
    this.#followed.delete(keyOf(device, sessionId));
  }

  /** The window closes: nothing stays. */
  clear(): void {
    this.#devices.clear();
    this.#followed.clear();
    this.#changes++;
  }
}

/** A device from before `listTag` sends the same list as another array each time. */
function same(a: readonly WireSession[], b: readonly WireSession[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

function keyOf(device: string, sessionId: string): string {
  return `${device}\u001f${sessionId}`;
}
