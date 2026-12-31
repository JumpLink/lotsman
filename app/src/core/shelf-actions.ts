/**
 * Archive, bring back, delete, as the window does them (ADR 0055): ask every device that holds one of the
 * sessions, show at once what was asked for, and say what came of it. The window supplies the calls, the
 * toasts and the dialog, so the order is tested without a display.
 */

import {
  parseArchived,
  parseDeleteAnswers,
  parseDeleted,
  type DeleteAnswer,
  type DeleteOutcome,
  type ShelfOp,
} from '@lotsman/core';
import { labelOf, type SessionRecord } from '@lotsman/session';

import { _ } from '../i18n.ts';
import type { RemoteRows } from './remote-rows.ts';
import { shelfTargets, startedBy, type ShelfTarget } from './session-archive.ts';
import {
  agentCopyText,
  archivedText,
  deleteLeftovers,
  deleteQuestion,
  folderText,
  unarchivedText,
  type DeleteQuestion,
} from './shelf-words.ts';

export interface ShelfActionPorts {
  /** This device's records, and the rows of the others. */
  readonly local: () => readonly SessionRecord[];
  readonly remote: () => RemoteRows;
  /** Every row there is, of every device. */
  readonly rows: () => readonly SessionRecord[];
  /** Whether a row works or waits, as far as the window knows; its host looks again. */
  readonly works: (key: string) => boolean;
  /** One call to the host that holds the sessions; `device` is `null` for this one. */
  readonly call: (
    device: string | null,
    op: ShelfOp,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  /** What was asked for and not answered yet, by row, for the list. */
  readonly setAsked: (asked: ReadonlyMap<string, boolean>) => void;
  /** Read again what this device and the asked ones have now. */
  readonly refresh: (devices: readonly string[]) => Promise<void>;
  /** These rows left the list: nothing of them stays on screen. */
  readonly left: (keys: readonly string[]) => void;
  /** A short line, with an undo when there is one. */
  readonly say: (text: string, undo?: () => void) => void;
  readonly askDelete: (
    question: DeleteQuestion,
    copies: (all: boolean) => Promise<string>,
    onDelete: (all: boolean) => void,
  ) => void;
  /** Something of a deleted session stayed. */
  readonly tellLeftovers: (text: string) => void;
}

/** Ids are each device's own, so a copy is named by both. */
const copyOf = (device: string | null, id: string): string => `${device ?? ''}\u001f${id}`;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Shelved {
  readonly done: ShelfTarget[];
  readonly busy: number;
  readonly failed: string[];
  /** Those of `done` that were favourites until then. */
  readonly favourites: ShelfTarget[];
}

export class ShelfActions {
  readonly #ports: ShelfActionPorts;
  readonly #asked = new Map<string, boolean>();

  constructor(ports: ShelfActionPorts) {
    this.#ports = ports;
  }

  async archive(keys: readonly string[]): Promise<void> {
    const ports = this.#ports;
    const free = keys.filter((key) => !ports.works(key));
    const { calls, unreachable } = shelfTargets(free, ports.local(), ports.remote(), 'devices');
    const { done, busy, failed, favourites } = await this.#shelve(free, calls, 'archive', true);
    const sessionOf = (key: string): string => ports.remote().of(key)?.sessionId ?? key;
    const went = free.filter((key) => done.some(({ ids }) => ids.includes(sessionOf(key))));
    ports.left(went);
    const text = archivedText(went.length, keys.length - free.length + busy);
    const undo = (): void => void this.#undo(went, done, favourites);
    if (text !== null) ports.say(text, done.length > 0 ? undo : undefined);
    if (went.length === 0 && failed.length === 0 && unreachable.length > 0)
      failed.push(unreachable.join(', '));
    for (const why of new Set(failed)) ports.say(`${_('Not archived')}: ${why}`);
  }

  async unarchive(keys: readonly string[]): Promise<void> {
    const { calls } = shelfTargets(keys, this.#ports.local(), this.#ports.remote(), 'devices');
    const { done, failed } = await this.#shelve(keys, calls, 'unarchive', false);
    if (done.length > 0) this.#ports.say(unarchivedText(keys.length));
    for (const why of new Set(failed)) this.#ports.say(`${_('Still archived')}: ${why}`);
  }

  /** Mark one session as a favourite, or take the mark off (ADR 0067). Its own device keeps it. */
  async favourite(key: string, on: boolean): Promise<void> {
    const ports = this.#ports;
    const origin = ports.remote().of(key);
    const device = origin?.device ?? null;
    try {
      const args = { ids: [origin?.sessionId ?? key], on };
      const { done } = parseArchived(await ports.call(device, 'favourite', args));
      await ports.refresh(device === null ? [] : [device]);
      if (done.length > 0) ports.say(on ? _('Added to Favorites') : _('Removed from Favorites'));
    } catch (error) {
      ports.say(`${_('Favorites not changed')}: ${reason(error)}`);
    }
  }

  /** Exactly what the archive changed goes back: what was archived before stays there. */
  async #undo(
    keys: readonly string[],
    calls: readonly ShelfTarget[],
    favourites: readonly ShelfTarget[],
  ): Promise<void> {
    const { failed } = await this.#shelve(keys, calls, 'unarchive', false, favourites);
    for (const why of new Set(failed)) this.#ports.say(`${_('Still archived')}: ${why}`);
  }

  async #shelve(
    keys: readonly string[],
    calls: readonly ShelfTarget[],
    op: 'archive' | 'unarchive',
    away: boolean,
    stars: readonly ShelfTarget[] = [],
  ): Promise<Shelved> {
    const ports = this.#ports;
    for (const key of keys) this.#asked.set(key, away);
    ports.setAsked(this.#asked);
    const done: ShelfTarget[] = [];
    const failed: string[] = [];
    const favourites: ShelfTarget[] = [];
    let busy = 0;
    await Promise.all(
      calls.map(async (target) => {
        try {
          const outcome = parseArchived(await ports.call(target.device, op, { ids: target.ids }));
          if (outcome.done.length > 0) done.push({ ...target, ids: outcome.done });
          busy += outcome.busy.length;
          if (outcome.favourites) favourites.push({ ...target, ids: outcome.favourites });
          for (const { device, ids } of stars)
            if (device === target.device) await ports.call(device, 'favourite', { ids, on: true });
        } catch (error) {
          failed.push(target.device === null ? reason(error) : `${target.name}: ${reason(error)}`);
        }
      }),
    );
    try {
      await ports.refresh(calls.flatMap(({ device }) => (device === null ? [] : [device])));
    } finally {
      for (const key of keys) this.#asked.delete(key);
      ports.setAsked(this.#asked);
    }
    return { done, busy, failed, favourites };
  }

  /** Ask, then delete `key`, and with it what it started when the person ticked that. */
  delete(key: string): void {
    const ports = this.#ports;
    const record = ports.rows().find(({ id }) => id === key);
    if (!record) return;
    const below = startedBy(key, ports.rows());
    const targets = (all: boolean) =>
      shelfTargets([key], ports.local(), ports.remote(), all ? 'all' : 'none');
    // What the question says that it is stopped, and nothing else, may be stopped.
    const said = new Set(ports.works(key) ? [key] : []);
    // The agents' copies the question says stay for sure: those are no news afterwards, everything else is.
    const announced = new Set<string>();
    const { calls, unreachable } = targets(false);
    ports.askDelete(
      deleteQuestion({
        label: labelOf(record),
        below: below.length,
        works: said.has(key),
        alsoOn: calls.flatMap(({ name, keys }) => (keys.includes(key) ? [] : [name || _('this device')])),
        unreachable,
      }),
      async (all) => {
        const working = all ? below.filter((id) => ports.works(id)) : [];
        for (const id of working) said.add(id);
        const answers = (
          await Promise.all(
            targets(all).calls.map(async (target) => {
              const told = await this.#answers(target);
              for (const { id, agentDeletes } of told)
                if (agentDeletes === false) announced.add(copyOf(target.device, id));
              return told;
            }),
          )
        ).flat();
        return [
          folderText(answers),
          agentCopyText(answers),
          ...(working.length > 0 ? [_('A session it started works right now, and is stopped.')] : []),
        ]
          .filter((part) => part !== '')
          .join('\n\n');
      },
      (all) => void this.#delete(key, targets(all).calls, said, announced),
    );
  }

  /** One answer for every session of `target`: what nobody answered for is not known. */
  async #answers({ device, ids, keys }: ShelfTarget): Promise<DeleteAnswer[]> {
    const told = await this.#ports
      .call(device, 'delete.ask', { ids })
      .then(parseDeleteAnswers, (): DeleteAnswer[] => []);
    const rows = this.#ports.rows();
    return ids.map(
      (id, index) =>
        told.find((one) => one.id === id) ?? {
          id,
          agent: rows.find((row) => row.id === keys[index])?.agent ?? '?',
          agentDeletes: null,
        },
    );
  }

  async #delete(
    key: string,
    calls: readonly ShelfTarget[],
    said: ReadonlySet<string>,
    announced: ReadonlySet<string>,
  ): Promise<void> {
    const ports = this.#ports;
    const kept: DeleteOutcome['kept'][number][] = [];
    const left: string[] = [];
    const failed: { device: string; why: string }[] = [];
    let done = 0;
    // First: its agent ends now, and a page that shows that would look like a failure.
    ports.left([key]);
    await Promise.all(
      calls.map(async ({ device, name, ids, keys }) => {
        const stop = keys.some((one) => said.has(one));
        try {
          const outcome = parseDeleted(await ports.call(device, 'delete', { ids, stop, folders: true }));
          done += outcome.done.length;
          kept.push(...outcome.kept.filter(({ id }) => !announced.has(copyOf(device, id))));
          left.push(...outcome.left);
          if (outcome.busy.length > 0)
            failed.push({ device: name, why: _('It has started to work. Try again.') });
        } catch (error) {
          failed.push({ device: name, why: reason(error) });
        }
      }),
    );
    await ports.refresh(calls.flatMap(({ device }) => (device === null ? [] : [device])));
    const rest = deleteLeftovers({ kept, left }, failed);
    if (rest !== null) ports.tellLeftovers(rest);
    else ports.say(done === 1 || done === 0 ? _('Session deleted') : _('Sessions deleted'));
  }
}
