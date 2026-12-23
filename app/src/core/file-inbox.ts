/**
 * Where files from paired devices land (ADR 0036 §3): one directory per sending device under the
 * state directory, `0700`, each file `0600` and named by its transfer id, the sender's name in a
 * sidecar beside it. Never opened, never in a working folder, deleted 7 days after arrival or with
 * its device. The caps per file and per device are checked on the offer; `@gjsify/peer` enforces the
 * size it was given while the bytes arrive.
 */

import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { BlobDecision } from '@gjsify/peer';
import { FILE_MAX_BYTES, FILE_RETENTION_MS, INBOX_MAX_BYTES, displayName, promptOf } from '@lotsman/core';

/** A received file as the inbox lists it. */
export interface ReceivedFile {
  /** The transfer id, which is also the file's name on disk. */
  readonly id: string;
  readonly device: string;
  /** The sender's name for it, display only. */
  readonly name: string;
  /** The sending device's name when it arrived. */
  readonly from: string;
  readonly size: number;
  /** ISO 8601. */
  readonly at: string;
  readonly path: string;
}

interface Sidecar {
  /** Set for an image sent with a prompt: it waits for that session's prompt, never listed. */
  prompt?: string;
  name: string;
  from: string;
  size: number;
  at: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

/**
 * Whether *Attach to session* hands a received file over as a picture (ADR 0028's paste path) or as
 * its path in the draft. By the sender's name only: the bytes are checked again when they are read.
 */
export function isPictureName(name: string): boolean {
  return PICTURE.test(name);
}
const SIDECAR = '.json';

export class FileInbox {
  readonly #root: string;
  readonly #now: () => Date;

  constructor(root: string, now: () => Date = () => new Date()) {
    this.#root = root;
    this.#now = now;
  }

  /** The offer's answer: a place in the device's own directory, or why not. */
  accept(
    deviceId: string,
    offer: { readonly tid: string; readonly name: string; readonly size: number },
  ): BlobDecision {
    if (!SAFE_ID.test(deviceId)) return { accept: false, why: 'an unusable device id' };
    if (offer.size > FILE_MAX_BYTES) return { accept: false, why: 'the file is too large' };
    const room = INBOX_MAX_BYTES - this.used(deviceId);
    if (offer.size > room) return { accept: false, why: 'the inbox for your files here is full' };
    const dir = join(this.#root, deviceId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return { accept: true, dir, maxBytes: Math.min(FILE_MAX_BYTES, room) };
  }

  /** A file arrived whole at `path`: its sidecar names it. */
  received(
    deviceId: string,
    from: string,
    offer: { readonly tid: string; readonly name: string; readonly size: number; readonly meta?: unknown },
    path: string,
  ): void {
    chmodSync(path, 0o600);
    const prompt = promptOf(offer);
    const sidecar: Sidecar = {
      ...(prompt !== null ? { prompt } : {}),
      name: displayName(offer.name),
      from,
      size: statSync(path).size,
      at: this.#now().toISOString(),
    };
    writeFileSync(`${path}${SIDECAR}`, `${JSON.stringify(sidecar)}\n`, { mode: 0o600 });
  }

  /** Every received file, newest first. */
  list(): ReceivedFile[] {
    const files: ReceivedFile[] = [];
    for (const device of this.#devices())
      for (const id of this.#ids(device)) {
        const sidecar = this.#sidecar(device, id);
        if (sidecar && sidecar.prompt === undefined)
          files.push({
            id,
            device,
            name: sidecar.name,
            from: sidecar.from,
            size: sidecar.size,
            at: sidecar.at,
            path: join(this.#root, device, id),
          });
      }
    return files.sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Bytes a device holds here, partial transfers included. */
  used(deviceId: string): number {
    if (!SAFE_ID.test(deviceId)) return 0;
    let total = 0;
    for (const name of this.#entries(deviceId))
      if (!name.endsWith(SIDECAR)) total += statSync(join(this.#root, deviceId, name)).size;
    return total;
  }

  /** Delete what is older than the retention; returns how many files went. */
  prune(): number {
    const cutoff = this.#now().getTime() - FILE_RETENTION_MS;
    let gone = 0;
    for (const device of this.#devices())
      for (const id of this.#ids(device)) {
        const at = this.#sidecar(device, id)?.at;
        const born = at ? Date.parse(at) : statSync(join(this.#root, device, id)).mtimeMs;
        if (born < cutoff) {
          this.remove(device, id);
          gone++;
        }
      }
    return gone;
  }

  /**
   * The bytes of an image `device` sent for `session`'s prompt, once: the file goes as it is read, so
   * a transfer id cannot be replayed and the bytes never stay (§4). `null` if there is no such image.
   */
  take(deviceId: string, id: string, session: string): Uint8Array | null {
    if (!SAFE_ID.test(deviceId) || !SAFE_ID.test(id)) return null;
    if (this.#sidecar(deviceId, id)?.prompt !== session) return null;
    try {
      return new Uint8Array(readFileSync(join(this.#root, deviceId, id)));
    } catch {
      return null;
    } finally {
      this.remove(deviceId, id);
    }
  }

  /** One listed file, or `null`: an image waiting for a prompt is not one. */
  find(deviceId: string, id: string): ReceivedFile | null {
    if (!SAFE_ID.test(deviceId) || !SAFE_ID.test(id)) return null;
    return this.list().find((file) => file.device === deviceId && file.id === id) ?? null;
  }

  /**
   * *Save as…* (§3): copy the file to `target`, then delete it here; from then on Lotsman forgets it.
   * Throws when the file is gone or the copy failed, and keeps it in the inbox then.
   */
  saveAs(deviceId: string, id: string, target: string): void {
    const file = this.find(deviceId, id);
    if (!file) throw new Error('that file is no longer in the inbox');
    copyFileSync(file.path, target);
    this.remove(deviceId, id);
  }

  /** Delete one file and its sidecar. */
  remove(deviceId: string, id: string): void {
    if (!SAFE_ID.test(deviceId) || !SAFE_ID.test(id)) return;
    rmSync(join(this.#root, deviceId, id), { force: true });
    rmSync(join(this.#root, deviceId, `${id}${SIDECAR}`), { force: true });
  }

  /** Deleted sessions (ADR 0055): the pictures a device sent ahead for their next message. */
  dropFor(sessions: ReadonlySet<string>): void {
    for (const device of this.#devices())
      for (const id of this.#ids(device)) {
        const prompt = this.#sidecar(device, id)?.prompt;
        if (prompt !== undefined && sessions.has(prompt)) this.remove(device, id);
      }
  }

  /** A revoked device: everything it sent goes. */
  forget(deviceId: string): void {
    if (SAFE_ID.test(deviceId)) rmSync(join(this.#root, deviceId), { recursive: true, force: true });
  }

  #devices(): string[] {
    try {
      return readdirSync(this.#root).filter((name) => SAFE_ID.test(name));
    } catch {
      return [];
    }
  }

  #entries(device: string): string[] {
    try {
      return readdirSync(join(this.#root, device));
    } catch {
      return [];
    }
  }

  /** Finished files: a name that is a transfer id (no `.part`, no sidecar). */
  #ids(device: string): string[] {
    return this.#entries(device).filter((name) => SAFE_ID.test(name));
  }

  #sidecar(device: string, id: string): Sidecar | null {
    try {
      const value = JSON.parse(readFileSync(join(this.#root, device, `${id}${SIDECAR}`), 'utf8')) as Sidecar;
      return typeof value.name === 'string' && typeof value.at === 'string' ? value : null;
    } catch {
      return null;
    }
  }
}
