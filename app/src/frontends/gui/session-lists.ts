/**
 * The two places a session is listed in: the list, and the archive (ADR 0055), which is built when its page
 * opens and gone when it closes. The window speaks to both as one, so neither misses a change.
 */

import type { SessionRecord } from '@lotsman/session';

import { RemoteRows } from '../../core/remote-rows.ts';
import type { RowActivity } from './chat-pool.ts';
import { SessionList, type SessionListOptions } from './session-list.ts';

const NO_ROWS: ReadonlySet<string> = new Set();

export class SessionLists {
  /** The list; pack its `widget`. */
  readonly main: SessionList;
  #archive: SessionList | null = null;
  readonly #options: SessionListOptions;
  #records: readonly SessionRecord[] = [];
  #remote: RemoteRows = RemoteRows.empty;
  #asked: ReadonlyMap<string, boolean> = new Map();
  #activity: Parameters<SessionList['setActivity']> = [new Map<string, RowActivity>(), NO_ROWS, NO_ROWS];
  #openId: string | null = null;

  constructor(options: SessionListOptions) {
    this.#options = options;
    this.main = new SessionList(options);
  }

  /** The archive's own list, with what the other one knows. */
  openArchive(): SessionList {
    this.#archive = new SessionList({ ...this.#options, archive: true });
    this.#archive.setOnlyHere(this.main.onlyHere);
    this.#archive.setAsked(this.#asked);
    this.#archive.setRemote(this.#remote);
    this.#archive.setSessions(this.#records);
    this.#archive.setActivity(...this.#activity);
    if (this.#openId !== null) this.#archive.select(this.#openId);
    return this.#archive;
  }

  closeArchive(): void {
    this.#archive = null;
  }

  get #all(): SessionList[] {
    return this.#archive ? [this.main, this.#archive] : [this.main];
  }

  setSessions(records: readonly SessionRecord[]): void {
    this.#records = records;
    for (const list of this.#all) list.setSessions(records);
  }

  setRemote(rows: RemoteRows): void {
    this.#remote = rows;
    for (const list of this.#all) list.setRemote(rows);
  }

  setAsked(asked: ReadonlyMap<string, boolean>): void {
    this.#asked = asked;
    for (const list of this.#all) list.setAsked(asked);
  }

  setActivity(...activity: Parameters<SessionList['setActivity']>): void {
    this.#activity = activity;
    for (const list of this.#all) list.setActivity(...activity);
  }

  setOnlyHere(onlyHere: boolean): void {
    for (const list of this.#all) list.setOnlyHere(onlyHere);
  }

  setMainId(id: string | null): void {
    this.main.setMainId(id);
  }

  showError(message: string): void {
    for (const list of this.#all) list.showError(message);
  }

  endRefresh(): void {
    for (const list of this.#all) list.endRefresh();
  }

  select(id: string): SessionRecord | undefined {
    const record = this.main.select(id);
    this.#openId = record ? id : this.#openId;
    this.#archive?.select(id);
    return record;
  }

  markMainStart(): void {
    this.clearSelection();
    this.main.markMainStart();
  }

  clearSelection(): void {
    this.#openId = null;
    for (const list of this.#all) list.clearSelection();
  }

  get remote(): RemoteRows {
    return this.#remote;
  }
}
