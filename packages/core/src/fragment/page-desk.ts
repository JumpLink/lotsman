/**
 * The pages of one window (ADR 0066): which are open, what became of them, and who hears what they say. A host makes
 * one with its way to open a page and gives it to its chats. Pure: `@lotsman/page` is one such way, and core does not
 * know it.
 *
 * **It belongs to the window and not to a chat.** A chat nobody looks at is ended after a while (ADR 0015), and a page
 * somebody reads must not go with it. The other way round a page has a say only while its chat is in sight: a text
 * that lands in an entry nobody sees would be found there later, without a hint where it came from.
 */

import type { SessionId } from '@lotsman/acp/types';

/** A page as its card has it. */
export interface CardPage {
  readonly session: SessionId;
  /** The `EntryFragment.id`: the same page can stand on two cards. */
  readonly fragment: string;
  /** `EntryFragment.page`. */
  readonly name: string;
  readonly title: string;
  /** Who made it, as the chat calls the agent. */
  readonly agent: string;
}

export interface OpenedPage {
  /** End it now. Nothing for an ended one. */
  close(): void;
  /** Settles when it is gone. A sentence for the person, or `null` where they or the host closed it. */
  readonly ended: Promise<string | null>;
}

/** What a page may cause while it is open. Neither does anything but ask or offer. */
export interface PageCalls {
  /** Put this into the message the person writes. */
  readonly say: (text: string) => void;
  /** Whether the chat is in sight, so that a question about a link may be asked now. */
  readonly mayAsk: () => boolean;
}

export interface PagePorts {
  /** Why no page can be opened here, as a sentence, or `null`. Looked at each time a card is drawn: keep it cheap. */
  readonly why: () => string | null;
  /** A kept page (`SessionStore.page`), or `null` when it is not here. */
  readonly read: (session: SessionId, name: string) => string | null;
  /** Whether a page takes the place of the one before it, as on a small screen. Absent: they stand beside each other. */
  readonly isAlone?: () => boolean;
  /** Open it, after the person asked for it. Must not throw: what goes wrong is in `ended`. */
  readonly open: (page: CardPage, html: string, calls: PageCalls) => OpenedPage;
}

/** `note`: why it is not open any more, or could not be. */
export type PageState =
  | { readonly kind: 'closed'; readonly note: string | null }
  | { readonly kind: 'open' }
  | { readonly kind: 'none'; readonly why: string };

/** A chat, for the pages of the session it shows. */
export interface PageListener {
  /** Whether the person sees the entry of `session` right now and can write in it. */
  readonly shows: (session: SessionId) => boolean;
  readonly say: (text: string) => void;
}

type Card = Pick<CardPage, 'session' | 'fragment'>;
const keyOf = ({ session, fragment }: Card): string => `${session}\u0000${fragment}`;

export class PageDesk {
  readonly #ports: PagePorts;
  readonly #open = new Map<string, { readonly card: Card; readonly page: OpenedPage }>();
  readonly #notes = new Map<string, string>();
  readonly #listeners = new Set<PageListener>();
  readonly #changed = new Set<() => void>();

  constructor(ports: PagePorts) {
    this.#ports = ports;
  }

  /** How many are open. */
  get size(): number {
    return this.#open.size;
  }

  state(card: Card): PageState {
    if (this.#open.has(keyOf(card))) return { kind: 'open' };
    const why = this.#ports.why();
    return why === null
      ? { kind: 'closed', note: this.#notes.get(keyOf(card)) ?? null }
      : { kind: 'none', why };
  }

  read(card: Pick<CardPage, 'session' | 'name'>): string | null {
    return this.#ports.read(card.session, card.name);
  }

  /** The person pressed. A page that is open is not opened again. `gone`: the sentence when it is not on this device. */
  open(card: CardPage, gone: string): void {
    const key = keyOf(card);
    if (this.state(card).kind !== 'closed') return;
    this.#notes.delete(key);
    const html = this.read(card);
    if (html === null) return this.#note(key, gone);
    if (this.#ports.isAlone?.()) this.close();
    const listener = (): PageListener | undefined =>
      [...this.#listeners].find((one) => one.shows(card.session));
    // Its card stands for this one opening: the next one of the same page has another object.
    const mine = { ...card };
    const isOpen = (): boolean => this.#open.get(key)?.card === mine;
    const page = this.#ports.open(mine, html, {
      say: (text) => {
        if (isOpen()) listener()?.say(text);
      },
      mayAsk: () => isOpen() && listener() !== undefined,
    });
    this.#open.set(key, { card: mine, page });
    void page.ended.then((note) => {
      if (!isOpen()) return;
      this.#open.delete(key);
      this.#note(key, note);
    });
    this.#tell();
  }

  /** Close those `which` names, all without it. Their cards say `note`. */
  close(which: (card: Card) => boolean = () => true, note: string | null = null): number {
    const going = [...this.#open].filter(([, { card }]) => which(card));
    for (const [key, { page }] of going) {
      this.#open.delete(key);
      if (note !== null) this.#notes.set(key, note);
      page.close();
    }
    if (going.length > 0) this.#tell();
    return going.length;
  }

  /** A chat that takes what the pages of its session say. Returns how it stops. */
  listen(listener: PageListener): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** `changed` is called when the state of any card may be another one. Returns how it stops. */
  subscribe(changed: () => void): () => void {
    this.#changed.add(changed);
    return () => void this.#changed.delete(changed);
  }

  #note(key: string, note: string | null): void {
    if (note !== null) this.#notes.set(key, note);
    this.#tell();
  }

  #tell(): void {
    for (const changed of [...this.#changed]) changed();
  }
}

/** The most a page may put into the person's message. More than that nobody reads before they send it. */
export const PAGE_SAY_MAX = 8_000;

/**
 * The person's message with the words of a page behind it. Nothing they wrote is lost. `last` is what the page put there
 * before: while that still stands at the end, untouched, the new words take its place, or pressing twice would say
 * everything twice.
 */
export function withPageWords(message: string, last: string, words: string): string {
  const own = last !== '' && message.endsWith(last) ? message.slice(0, -last.length).trimEnd() : message;
  return own === '' ? words : `${own}\n\n${words}`;
}

/** A name to save a page under, from its title. */
export function pageFileName(title: string): string {
  const plain = title
    .replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  const short = [...plain].slice(0, 80).join('').trim();
  return `${short === '' ? 'page' : short}.html`;
}
