/**
 * Archiving and deleting stored sessions (ADR 0055), in the process that holds the live ones: only it knows
 * what works, and only it can end an agent before its session goes. A window, a paired device and the window's
 * own process all come through `callShelf`.
 *
 * No `gi://`.
 */

import {
  archivedIds,
  isAgentChild,
  isFavourite,
  localParentOf,
  treeOf,
  withArchived,
  withFavourite,
  withoutArchived,
  withoutParent,
  withTouched,
  type SessionHead,
  type SessionStore,
} from '@lotsman/session';

import { parseAtStake, type ArchivedFolderView, type FolderAtStake } from '../disk/over-folder.ts';
import { mayCall, type Principal } from './host-calls.ts';
import { works, type SessionService } from './session-service.ts';

export interface ArchiveOutcome {
  /** What changed. */
  readonly done: readonly string[];
  /** Not archived: something in its tree works or waits for the person. */
  readonly busy: readonly string[];
  /** Those of `done` that were favourites until now, for an undo to make them so again. Absent: none. */
  readonly favourites?: readonly string[];
}

/** What a delete would do to the agent's own copy. */
export interface DeleteAnswer {
  readonly id: string;
  /** Which agent, e.g. `claude`. */
  readonly agent: string;
  /** Whether that agent deletes its copy too; `null`: it could not be asked. */
  readonly agentDeletes: boolean | null;
  /** What goes with it of the worktree Lotsman made for it (ADR 0060). Absent: nothing does. */
  readonly folder?: FolderAtStake;
}

export interface DeleteOutcome {
  /** Gone, with the subagents they ran. */
  readonly done: readonly string[];
  /** Still there: it works, and `stop` was not given. */
  readonly busy: readonly string[];
  /** Gone here, while the agent still has its own copy, and why. */
  readonly kept: readonly { readonly id: string; readonly agent: string; readonly why: string }[];
  /** Files that may still name them and could not be changed. */
  readonly left: readonly string[];
}

/** The agents' own copies of sessions (`agent-copies.ts`). */
export interface AgentCopies {
  /** Whether the agent of `record` can delete one; `null` when it cannot be asked. Never rejects. */
  deletes(record: SessionHead): Promise<boolean | null>;
  /** Delete them, and say for each one that stayed why. Never rejects. */
  remove(records: readonly SessionHead[]): Promise<ReadonlyMap<string, string>>;
}

/** The worktrees Lotsman made for chats, as far as the archive and a delete are about them (ADR 0060). */
export interface ShelfFolders {
  /** Another number whenever `about` may have another answer. */
  readonly changes: number;
  /** What the person reads about the worktree of an archived session; `null`: nothing. */
  about(id: string): ArchivedFolderView | null;
  /** The answer to `asks`, for exactly the files of `key`. */
  answer(id: string, key: string, remove: boolean): Promise<ArchivedFolderView | null>;
  /** What a delete of `going` takes of the worktree of `id`. */
  atStake(id: string, going: ReadonlySet<string>): Promise<FolderAtStake | null>;
  /** They are deleted. `told`: what the person was told of the worktree of each. */
  forget(gone: ReadonlySet<string>, told: (id: string) => FolderAtStake | null): void;
}

/** What this device remembers of the first time chats went into the archive by themselves. */
export interface AgedNews {
  isTold(): boolean;
  setTold(): void;
}

/** `touchedAt` is worth a write once in this time: days are counted with it. */
const TOUCHED_EVERY_MS = 60 * 60_000;

export interface ShelfPorts {
  readonly service: Pick<SessionService, 'find' | 'end' | 'restIdle'>;
  readonly store: Pick<
    SessionStore,
    'heads' | 'broughtBack' | 'update' | 'updateHead' | 'remove' | 'removeFromCopies'
  >;
  /** Write what waits for the store. */
  readonly flush: () => void;
  /** Which of the store's sessions are the person's: no other may be named here. */
  readonly mine?: (record: SessionHead) => boolean;
  /** Whether a question to the person is open in `id`, beside the cards of a live session. */
  readonly asks?: (id: string) => boolean;
  readonly agents: AgentCopies;
  /** Everything else this profile keeps by these ids. Returns the files that could not be changed. */
  readonly forget: (ids: readonly string[]) => readonly string[];
  readonly folders?: ShelfFolders;
  /** Whether the person knows that chats go into the archive by themselves (ADR 0067). Absent: none do here. */
  readonly aged?: AgedNews;
  readonly now?: () => string;
  readonly log?: (line: string) => void;
}

export class SessionShelf {
  readonly #ports: ShelfPorts;
  readonly #going = new Set<string>();
  /** What the last question about each session said of its worktree. */
  readonly #told = new Map<string, FolderAtStake>();
  #changes = 0;

  /**
   * Counts what this shelf changed and what a message brought back: a window that sees another number looks
   * at the store again.
   */
  get changes(): number {
    return this.#changes + this.#ports.store.broughtBack() + (this.#ports.folders?.changes ?? 0);
  }

  folder(id: string): ArchivedFolderView | null {
    return this.#isMine(id) ? (this.#ports.folders?.about(id) ?? null) : null;
  }

  async answerFolder(id: string, key: string, remove: boolean): Promise<ArchivedFolderView | null> {
    return this.#isMine(id) ? ((await this.#ports.folders?.answer(id, key, remove)) ?? null) : null;
  }

  #isMine(id: string): boolean {
    return !this.#going.has(id) && this.#heads().some((head) => head.id === id);
  }

  constructor(ports: ShelfPorts) {
    this.#ports = ports;
  }

  /** Throws for a session that is being deleted: opened now, its agent would write a new copy. */
  assertThere(id: string): void {
    if (this.#going.has(id)) throw new Error('this session is being deleted');
  }

  archive(ids: readonly string[]): ArchiveOutcome {
    return this.#archive(ids);
  }

  /**
   * The same for sessions nobody touched for a while (ADR 0067), by the same check. **For the process that holds the
   * sessions**, from its timer: no call over a link leads here.
   */
  archiveAged(ids: readonly string[]): ArchiveOutcome {
    return this.#archive(ids, 'age');
  }

  #archive(ids: readonly string[], by?: 'age'): ArchiveOutcome {
    const heads = this.#heads();
    const away = archivedIds(heads);
    const done: string[] = [];
    const busy: string[] = [];
    const favourites: string[] = [];
    const at = this.#now();
    for (const id of new Set(ids)) {
      const head = heads.find((one) => one.id === id);
      // A subagent goes where its parent goes.
      if (!head || isAgentChild(head) || away.has(id) || this.#going.has(id)) continue;
      const tree = treeOf(heads, id);
      if (tree.some((one) => this.#works(one))) {
        busy.push(id);
        continue;
      }
      this.#ports.store.updateHead(id, (record) => withArchived(record, at, by));
      done.push(id);
      if (isFavourite(head)) favourites.push(id);
      // Its agent does nothing and nobody looks at it: give the memory back. Not waited for, an agent may
      // take seconds to end.
      for (const one of tree) void this.#ports.service.restIdle(one).catch(() => 0);
    }
    if (done.length > 0) this.#changes++;
    return { done, busy, ...(favourites.length > 0 ? { favourites } : {}) };
  }

  /** Back into the list, with what each one hangs under: a session is found below its parent. */
  unarchive(ids: readonly string[]): ArchiveOutcome {
    const byId = new Map(this.#heads().map((head) => [head.id, head]));
    const done = new Set<string>();
    const now = this.#now();
    for (const id of ids) {
      const seen = new Set<string>();
      for (let at: string | null = id; at !== null && !seen.has(at);) {
        seen.add(at);
        const head = byId.get(at);
        if (!head) break;
        if (head.archivedAt !== undefined && !done.has(at)) {
          // Somebody wanted it back, so its time begins anew.
          this.#ports.store.updateHead(at, (record) => withTouched(withoutArchived(record), now));
          done.add(at);
        }
        at = localParentOf(head);
      }
    }
    if (done.size > 0) this.#changes++;
    return { done: [...done], busy: [] };
  }

  /** Mark sessions as favourites, or take the mark off (ADR 0067). One that another session started has none. */
  favourite(ids: readonly string[], on: boolean): ArchiveOutcome {
    const byId = new Map(this.#heads().map((head) => [head.id, head]));
    const at = this.#now();
    const done: string[] = [];
    for (const id of new Set(ids)) {
      const head = byId.get(id);
      if (!head || this.#going.has(id) || head.parent !== undefined || head.archivedAt !== undefined)
        continue;
      if (isFavourite(head) === on) continue;
      this.#ports.store.updateHead(id, (record) => withFavourite(record, on ? at : null));
      done.push(id);
    }
    if (done.length > 0) this.#changes++;
    return { done, busy: [] };
  }

  /** The person has these open (ADR 0067). In the archive that changes nothing (ADR 0055), and no list shows it. */
  opened(ids: readonly string[]): void {
    const heads = this.#heads();
    const away = archivedIds(heads);
    const at = this.#now();
    for (const head of heads) {
      if (!ids.includes(head.id) || away.has(head.id) || this.#going.has(head.id)) continue;
      const before = Date.parse(head.touchedAt ?? '');
      if (Math.abs(Date.parse(at) - before) < TOUCHED_EVERY_MS) continue;
      this.#ports.store.updateHead(head.id, (record) => withTouched(record, at));
    }
  }

  /** How many went into the archive by themselves, until the person has been told of it once. */
  agedNews(): number {
    const { aged } = this.#ports;
    return !aged || aged.isTold() ? 0 : this.#aged().length;
  }

  /** The person has read it. From now on it happens without a word. */
  agedTold(): void {
    this.#ports.aged?.setTold();
    this.#changes++;
  }

  /** All those back in one go. */
  agedUndo(): ArchiveOutcome {
    const { aged } = this.#ports;
    if (!aged || aged.isTold()) return { done: [], busy: [] };
    const outcome = this.unarchive(this.#aged());
    this.agedTold();
    return outcome;
  }

  #aged(): string[] {
    return this.#heads().flatMap(({ id, archivedBy }) => (archivedBy === 'age' ? [id] : []));
  }

  #now(): string {
    return this.#ports.now?.() ?? new Date().toISOString();
  }

  /** What the question before a delete has to say about the agents' own copies. */
  async ask(ids: readonly string[]): Promise<DeleteAnswer[]> {
    const wanted = new Set(ids);
    const heads = this.#heads().filter((head) => wanted.has(head.id));
    return Promise.all(
      heads.map(async (head) => {
        const [agentDeletes, folder] = await Promise.all([
          this.#ports.agents.deletes(head),
          this.#ports.folders?.atStake(head.id, wanted).catch(() => null) ?? null,
        ]);
        if (folder === null) this.#told.delete(head.id);
        else this.#told.set(head.id, folder);
        return { id: head.id, agent: head.agent, agentDeletes, ...(folder === null ? {} : { folder }) };
      }),
    );
  }

  /**
   * For good. In this order, so that a crash leaves the session listed or gone and never a copy nobody knows
   * of: its agent ends, the agent's copy goes, the record goes, then everything else that has its id.
   *
   * `toldOfFolders`: the person has read what goes with their worktrees. A window from before there was that question
   * does not say so, and then nothing of them goes.
   */
  async delete(ids: readonly string[], stop: boolean, toldOfFolders = false): Promise<DeleteOutcome> {
    const { service, store, agents } = this.#ports;
    const before = this.#heads();
    const busy: string[] = [];
    const targets = before.filter((head) => {
      if (!ids.includes(head.id) || isAgentChild(head) || this.#going.has(head.id)) return false;
      if (stop || !this.#works(head.id)) return true;
      busy.push(head.id);
      return false;
    });
    const going = new Set(targets.map(({ id }) => id));
    for (const id of going) this.#going.add(id);
    try {
      await Promise.all([...going].map((id) => service.end(id)));
      const kept = await agents.remove(targets);
      this.#flush();
      this.#letGo(going);
      const gone = [...going].flatMap((id) => store.remove(id));
      this.#changes++;
      // Someone may have looked into it meanwhile. What it still has to write finds no record.
      await Promise.all([...going].map((id) => service.end(id)));
      this.#flush();
      const left = [...store.removeFromCopies(gone), ...this.#ports.forget(gone)];
      try {
        const told = (id: string): FolderAtStake | null =>
          toldOfFolders ? (this.#told.get(id) ?? null) : null;
        this.#ports.folders?.forget(new Set(gone), told);
      } catch (error) {
        left.push(error instanceof Error ? error.message : String(error));
      }
      for (const id of gone) this.#told.delete(id);
      if (left.length > 0) this.#ports.log?.(`could not clean ${left.join(', ')}`);
      return {
        done: [...going].filter((id) => gone.includes(id)),
        busy,
        kept: targets.flatMap(({ id, agent }) => {
          const why = kept.get(id);
          return why === undefined ? [] : [{ id, agent, why }];
        }),
        left,
      };
    } finally {
      for (const id of going) this.#going.delete(id);
    }
  }

  /**
   * What the going sessions started and what stays is a session of its own from now on, and stays in the
   * archive when it was there only because of its parent.
   */
  #letGo(going: ReadonlySet<string>): void {
    const heads = this.#heads();
    const away = archivedIds(heads);
    const at = this.#now();
    for (const head of heads) {
      const up = localParentOf(head);
      if (up === null || !going.has(up) || going.has(head.id) || isAgentChild(head)) continue;
      const hide = away.has(head.id) && head.archivedAt === undefined;
      this.#ports.store.update(head.id, (record) => {
        const own = withoutParent(record);
        return hide ? withArchived(own, at) : own;
      });
    }
  }

  #heads(): SessionHead[] {
    this.#flush();
    const { mine } = this.#ports;
    const heads = this.#ports.store.heads();
    return mine ? heads.filter(mine) : heads;
  }

  /** A line that cannot be written is the writer's to try again; it must not keep a session from going. */
  #flush(): void {
    try {
      this.#ports.flush();
    } catch (error) {
      this.#ports.log?.(error instanceof Error ? error.message : String(error));
    }
  }

  #works(id: string): boolean {
    const hosted = this.#ports.service.find(id);
    return (hosted !== undefined && works(hosted)) || this.#ports.asks?.(id) === true;
  }
}

export const SHELF_OPS = [
  'archive',
  'unarchive',
  'delete.ask',
  'delete',
  'shelf.changes',
  'archive.folder',
  'archive.folder.answer',
  'favourite',
  'opened',
  'aged',
  'aged.told',
  'aged.undo',
] as const;
export type ShelfOp = (typeof SHELF_OPS)[number];

export function isShelfOp(value: unknown): value is ShelfOp {
  return typeof value === 'string' && (SHELF_OPS as readonly string[]).includes(value);
}

/** How many sessions one call may name. */
const MAX_IDS = 1000;

const texts = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((one): one is string => typeof one === 'string' && one !== '').slice(0, MAX_IDS)
    : [];

/** Serve one call; `args` came off a wire and is checked here. Throws the reason when it may not. */
export async function callShelf(
  shelf: SessionShelf,
  principal: Principal,
  op: ShelfOp,
  args: Readonly<Record<string, unknown>>,
): Promise<ArchiveOutcome | DeleteOutcome | DeleteAnswer[] | ArchivedFolderView | number | null> {
  // The answer can lose files, as a delete does.
  const deletes = op === 'delete' || op === 'delete.ask' || op === 'archive.folder.answer';
  // Whoever may read a session here may say that a person has it open. An agent is no person.
  const isPerson = principal.kind === 'person' || principal.kind === 'device';
  const allowed = mayCall(principal, deletes ? 'delete' : op === 'opened' && isPerson ? 'read' : 'archive');
  if (!allowed.ok) throw new Error(allowed.why);
  if (op === 'shelf.changes') return shelf.changes;
  if (op === 'aged' || op === 'aged.told' || op === 'aged.undo') {
    if (principal.kind !== 'person') throw new Error('only a window of this machine asks that');
    if (op === 'aged.undo') return shelf.agedUndo();
    if (op === 'aged.told') shelf.agedTold();
    return shelf.agedNews();
  }
  const ids = texts(args['ids']);
  if (ids.length === 0) throw new Error('no session ids');
  switch (op) {
    case 'archive':
      return shelf.archive(ids);
    case 'unarchive':
      return shelf.unarchive(ids);
    case 'favourite':
      if (typeof args['on'] !== 'boolean') throw new Error('favourite: on or off');
      return shelf.favourite(ids, args['on']);
    case 'opened':
      shelf.opened(ids);
      return null;
    case 'delete.ask':
      return shelf.ask(ids);
    case 'delete':
      return shelf.delete(ids, args['stop'] === true, args['folders'] === true);
    case 'archive.folder':
      return shelf.folder(ids[0]!);
    case 'archive.folder.answer':
      if (typeof args['key'] !== 'string' || typeof args['remove'] !== 'boolean')
        throw new Error('no answer about the folder');
      return shelf.answerFolder(ids[0]!, args['key'], args['remove']);
  }
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** `archive`'s, `unarchive`'s and `favourite`'s answer as it came off a link. */
export function parseArchived(value: unknown): ArchiveOutcome {
  const { done, busy, favourites } = fields(value);
  const starred = texts(favourites);
  return { done: texts(done), busy: texts(busy), ...(starred.length > 0 ? { favourites: starred } : {}) };
}

/** `delete.ask`'s answer; an entry that does not have the shape is dropped. */
export function parseDeleteAnswers(value: unknown): DeleteAnswer[] {
  return (Array.isArray(value) ? value : []).flatMap((one: unknown) => {
    const { id, agent, agentDeletes, folder } = fields(one);
    if (typeof id !== 'string' || typeof agent !== 'string') return [];
    const stake = parseAtStake(folder);
    return [
      {
        id,
        agent,
        agentDeletes: typeof agentDeletes === 'boolean' ? agentDeletes : null,
        ...(stake === null ? {} : { folder: stake }),
      },
    ];
  });
}

/** `delete`'s answer. */
export function parseDeleted(value: unknown): DeleteOutcome {
  const { done, busy, kept, left } = fields(value);
  return {
    done: texts(done),
    busy: texts(busy),
    kept: (Array.isArray(kept) ? kept : []).flatMap((one: unknown) => {
      const { id, agent, why } = fields(one);
      return typeof id === 'string' && typeof agent === 'string' && typeof why === 'string'
        ? [{ id, agent, why }]
        : [];
    }),
    left: texts(left),
  };
}
