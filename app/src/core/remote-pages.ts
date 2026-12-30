/**
 * The pages of chats on other devices (ADR 0066): fetched over the link when the person asks for one, opened by this
 * window's desk in this device's box, and gone from here with the session.
 *
 * **In memory only.** The one copy is the open page itself. So it has to be closed when its session is deleted there or
 * the device is not paired any more: nothing else of it is left. A device that is only away keeps its pages open here.
 */

import {
  fetchPage,
  remotePageText,
  RemotePageError,
  type ChatPages,
  type PageDesk,
  type SessionFetcher,
} from '@lotsman/core';

export interface ListedDevice {
  readonly id: string;
  readonly name: string;
  readonly sessions: readonly { readonly id: string }[];
}

export class RemotePages {
  readonly #desk: Pick<PageDesk, 'from'>;
  readonly #fetcher: Pick<SessionFetcher, 'readPagePiece'>;
  readonly #places = new Map<string, ChatPages>();
  #listed: ReadonlyMap<string, { readonly name: string; readonly sessions: ReadonlySet<string> }> = new Map();

  constructor(desk: Pick<PageDesk, 'from'>, fetcher: Pick<SessionFetcher, 'readPagePiece'>) {
    this.#desk = desk;
    this.#fetcher = fetcher;
  }

  /** What a chat with a session of `device` gets as its pages. */
  on(device: string): ChatPages {
    const known = this.#places.get(device);
    if (known) return known;
    const pages = this.#desk.from(device, async (session, name, isWanted) => {
      try {
        const ask = async (at: number): Promise<unknown> => {
          if (!this.#fetcher.readPagePiece) throw new RemotePageError('broken');
          return this.#fetcher.readPagePiece(device, session, name, at);
        };
        return await fetchPage(name, ask, isWanted);
      } catch (error) {
        throw new Error(remotePageText(error, this.#listed.get(device)?.name ?? device), { cause: error });
      }
    });
    this.#places.set(device, pages);
    return pages;
  }

  /**
   * The devices and their sessions as they are now. A page whose session was listed and is not any more is closed; one of
   * a session that was only just started is not on the list yet and stays.
   */
  update(devices: readonly ListedDevice[]): void {
    const before = this.#listed;
    this.#listed = new Map(
      devices.map(({ id, name, sessions }) => [
        id,
        { name, sessions: new Set(sessions.map((one) => one.id)) },
      ]),
    );
    for (const [device, pages] of this.#places) {
      const now = this.#listed.get(device);
      const was = before.get(device);
      if (!now) {
        if (was) pages.close();
        continue;
      }
      pages.close(({ session }) => was?.sessions.has(session) === true && !now.sessions.has(session));
    }
  }
}
