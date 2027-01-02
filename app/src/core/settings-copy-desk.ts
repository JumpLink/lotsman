/**
 * Both ends of copying settings to another device (ADR 0070), for the window: it sends, and it answers what
 * another device's window sends. The channel is `copy-link.ts` (`@lotsman/core`), what travels is `settings-copy.ts`.
 *
 * **A key leaves only after the yes on the other device**, when that one fetches it with the ticket of the offer. It
 * goes from the keyring into the answer and from there into the other keyring. No sentence, error or file made here
 * holds one: what is thrown while one is at hand is replaced by words of our own.
 */

import { RpcError } from '@gjsify/peer';
import {
  HEARING_VENDORS,
  copyTooOld,
  fmt,
  type CopyCall,
  type CopyReply,
  type CopyRequest,
  type SpeechVendor,
} from '@lotsman/core';

import { _ } from '../i18n.ts';
import { OfferGate } from './session-offer.ts';
import {
  changesOf,
  isKey,
  isTicket,
  keyNames,
  newTicket,
  readOffer,
  travels,
  withCopied,
  type CopiedSettings,
  type ReceivedOffer,
  type SettingChange,
} from './settings-copy.ts';
import type { CopyUndo } from './settings-copy-undo.ts';
import type { Settings, SettingsRead } from './settings.ts';

/** How long the other device has for its yes, and a ticket is good for. */
export const COPY_TICKET_MS = 10 * 60_000;
/** The card closes before the ticket ends, so a late yes still finds it. */
export const COPY_CARD_MS = COPY_TICKET_MS - 30_000;
/** How long after it fetched the settings the other device may take to say how it went. */
export const COPY_DONE_MS = 60_000;

/** The longest sentence of another device that is shown here. */
const SENTENCE_MAX = 500;

/** The keyring as this needs it: each call asks it anew and rejects when it cannot answer. */
export interface CopyKeys {
  available(): Promise<boolean>;
  read(vendor: SpeechVendor): Promise<string | null>;
  store(vendor: SpeechVendor, key: string): Promise<void>;
}

/** What the person here is asked when another device wants to copy settings here. */
export interface CopyCard {
  readonly from: string;
  readonly changes: readonly SettingChange[];
  /** Keys this device has none of. */
  readonly newKeys: readonly SpeechVendor[];
  /** Keys it has one of already: each is replaced only with a yes of its own. */
  readonly storedKeys: readonly SpeechVendor[];
  /** Keys that do not come, because there is no keyring here. */
  readonly noKeyring: readonly SpeechVendor[];
  /** Settings this Lotsman does not know or could not read, by name. */
  readonly leftOut: readonly string[];
}

export interface CopyYes {
  readonly replaceKeys: readonly SpeechVendor[];
}

export interface CopyDeskPorts {
  /** This device's name, for the sentences the other one shows. */
  readonly here: string;
  readonly now: () => number;
  readonly read: () => SettingsRead;
  /** Write the settings, and let what runs here know. */
  readonly save: (settings: Settings) => void;
  readonly keys: CopyKeys;
  readonly undo: CopyUndo;
  readonly call: CopyCall;
  /** Show the card; `null` is a no, also when it closed after `COPY_CARD_MS`. */
  readonly ask: (card: CopyCard) => Promise<CopyYes | null>;
  /** Say here how a copy from another device ended. */
  readonly tell: (heading: string, body: string) => void;
}

/** What this device can send. */
export interface CopyStock {
  readonly settings: CopiedSettings;
  readonly keys: readonly SpeechVendor[];
}

export type CopyOutcome =
  | { readonly state: 'copied'; readonly missing: readonly SpeechVendor[] }
  | { readonly state: 'not-copied'; readonly message: string };

export type CopySent =
  | { readonly sent: false; readonly message: string }
  | { readonly sent: true; readonly outcome: Promise<CopyOutcome>; readonly withdraw: () => void };

/** One copy this device offered, until it is over. */
class OpenCopy {
  readonly outcome: Promise<CopyOutcome>;
  taken = false;
  #settle!: (outcome: CopyOutcome) => void;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly device: string,
    readonly name: string,
    readonly keys: readonly SpeechVendor[],
    /** Until when it may be fetched, and after that until when it may be told how it went. */
    public until: number,
    onEnd: () => void,
  ) {
    this.outcome = new Promise((resolve) => {
      this.#settle = (outcome) => {
        clearTimeout(this.#timer);
        onEnd();
        resolve(outcome);
      };
    });
    this.#endAfter(COPY_TICKET_MS, fmt(_('Nobody said yes on {device}.'), { device: name }));
  }

  take(now: number): void {
    this.taken = true;
    this.until = now + COPY_DONE_MS;
    const silent = _('{device} fetched the settings and then said nothing more. Look there.');
    this.#endAfter(COPY_DONE_MS, fmt(silent, { device: this.name }));
  }

  copied(missing: readonly SpeechVendor[]): void {
    this.#settle({ state: 'copied', missing });
  }

  fail(message: string): void {
    this.#settle({ state: 'not-copied', message });
  }

  #endAfter(ms: number, message: string): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.fail(message), ms);
  }
}

/** A copy failed, and so did taking it back. */
class HalfDone extends Error {}

const no = (message: string): CopyReply => ({ refused: message });
const ended = (): string => _('This copy was withdrawn, or it took too long. Start it again.');

/** What the other device said, or that it said nothing. Never the text of an error that is not a refusal. */
function callProblem(error: unknown, name: string): string {
  if (error instanceof RpcError && error.code === 'unknown-method') return copyTooOld(name);
  const isAnswer = error instanceof RpcError && !['timeout', 'closed', 'failed'].includes(error.code);
  return isAnswer
    ? error.message.slice(0, SENTENCE_MAX)
    : fmt(_('{device} did not answer. Is it still connected?'), { device: name });
}

export class SettingsCopyDesk {
  readonly #ports: CopyDeskPorts;
  /** Copies this device offered, by ticket. */
  readonly #open = new Map<string, OpenCopy>();
  readonly #gate: OfferGate;

  constructor(ports: CopyDeskPorts) {
    this.#ports = ports;
    this.#gate = new OfferGate(ports.now);
  }

  // ─── the device that has the settings ─────────────────────────────────────────────────────────

  /** What there is to copy: what the person set, and the keys that are stored. */
  async stock(): Promise<CopyStock> {
    const keys: SpeechVendor[] = [];
    for (const vendor of HEARING_VENDORS)
      if (isKey(await this.#ports.keys.read(vendor).catch(() => null))) keys.push(vendor);
    return { settings: travels(this.#ports.read().settings), keys };
  }

  /** Offer `stock` to a device. The person chose it; this is their yes on this side. */
  async send(device: string, name: string, stock: CopyStock): Promise<CopySent> {
    for (const [ticket, open] of this.#open) if (open.device === device) this.#withdraw(ticket);
    const ticket = newTicket();
    const open = new OpenCopy(device, name, stock.keys, this.#ports.now() + COPY_TICKET_MS, () =>
      this.#open.delete(ticket),
    );
    this.#open.set(ticket, open);
    try {
      await this.#ports.call(device, 'copy.offer', { ticket, settings: stock.settings, keys: stock.keys });
    } catch (error) {
      const message = callProblem(error, name);
      open.fail(message);
      return { sent: false, message };
    }
    return { sent: true, outcome: open.outcome, withdraw: () => this.#withdraw(ticket) };
  }

  #withdraw(ticket: string): void {
    this.#open.get(ticket)?.fail(_('You withdrew it.'));
  }

  /** The offer `params` names, if it was made to this device and is still good. */
  #offered(device: string, params: unknown): OpenCopy | null {
    const ticket = (params as { ticket?: unknown } | null)?.ticket;
    const open = isTicket(ticket) ? this.#open.get(ticket) : undefined;
    return open && open.device === device && this.#ports.now() <= open.until ? open : null;
  }

  async #serveTake(device: string, params: unknown): Promise<CopyReply> {
    const open = this.#offered(device, params);
    if (!open || open.taken) return no(ended());
    open.take(this.#ports.now());
    const wanted = (params as { keys?: unknown }).keys;
    const keys: Partial<Record<SpeechVendor, string>> = {};
    for (const vendor of open.keys) {
      if (!Array.isArray(wanted) || !wanted.includes(vendor)) continue;
      const key = await this.#ports.keys.read(vendor).catch(() => null);
      if (isKey(key)) keys[vendor] = key;
    }
    return { value: { keys } };
  }

  #serveDone(device: string, params: unknown): CopyReply {
    const open = this.#offered(device, params);
    if (!open) return no(ended());
    const { result, missing } = params as { result?: unknown; missing?: unknown };
    if (result === 'copied' && open.taken)
      open.copied(open.keys.filter((vendor) => Array.isArray(missing) && missing.includes(vendor)));
    else if (open.taken) open.fail(fmt(_('{device} could not apply the settings.'), { device: open.name }));
    else open.fail(fmt(_('{device} said no. Nothing changed there.'), { device: open.name }));
    return { value: {} };
  }

  // ─── the device that gets them ────────────────────────────────────────────────────────────────

  /** A `copy.*` request of another device. The node checked that the device may send it. */
  receive({ device, name, method, params }: CopyRequest): Promise<CopyReply> {
    if (method === 'copy.take') return this.#serveTake(device, params);
    if (method === 'copy.done') return Promise.resolve(this.#serveDone(device, params));
    return this.#serveOffer(device, name, params);
  }

  async #serveOffer(device: string, name: string, params: unknown): Promise<CopyReply> {
    const { here } = this.#ports;
    const state = this.#gate.state(device);
    if (state === 'busy')
      return no(fmt(_('{device} is already asking about a copy from here.'), { device: here }));
    if (state === 'paused')
      return no(
        fmt(_('The last copy to {device} came to nothing. Wait a while, then try again.'), { device: here }),
      );
    const offer = readOffer(params);
    if (!offer) return no(fmt(_('{device} could not read what was sent.'), { device: here }));
    if (this.#ports.read().problem !== null)
      return no(
        fmt(_('The settings file on {device} has a problem, so nothing is copied into it.'), {
          device: here,
        }),
      );
    // Before the keyring is asked, so that a second offer finds it busy.
    this.#gate.begin(device);
    let card: CopyCard;
    try {
      card = await this.#card(name, offer);
    } catch {
      this.#gate.end(device, 'kept-by-person');
      return no(fmt(_('The keyring on {device} did not answer.'), { device: here }));
    }
    const isNothing = [card.changes, card.newKeys, card.storedKeys].every((list) => list.length === 0);
    if (isNothing) {
      this.#gate.end(device, 'kept-by-person');
      return no(fmt(_('There is nothing in it that would change {device}.'), { device: here }));
    }
    void this.#decide(device, name, offer, card);
    return { value: {} };
  }

  async #card(from: string, offer: ReceivedOffer): Promise<CopyCard> {
    const { keys, read } = this.#ports;
    const hasKeyring = offer.keys.length === 0 || (await keys.available());
    const stored: SpeechVendor[] = [];
    if (hasKeyring) for (const vendor of offer.keys) if (await keys.read(vendor)) stored.push(vendor);
    return {
      from,
      changes: changesOf(read().settings, offer.settings),
      newKeys: hasKeyring ? offer.keys.filter((vendor) => !stored.includes(vendor)) : [],
      storedKeys: stored,
      noKeyring: hasKeyring ? [] : offer.keys,
      leftOut: offer.leftOut,
    };
  }

  async #decide(device: string, name: string, offer: ReceivedOffer, card: CopyCard): Promise<void> {
    const done = (result: 'copied' | 'declined' | 'failed', missing: readonly SpeechVendor[] = []) =>
      // Its answer changes nothing here any more.
      this.#ports.call(device, 'copy.done', { ticket: offer.ticket, result, missing }).catch(() => undefined);
    const yes = await this.#ports.ask(card).catch(() => null);
    if (!yes) {
      this.#gate.end(device, 'failed');
      await done('declined');
      return;
    }
    const failed = (why: string): void => this.#ports.tell(_('Nothing Was Copied'), why);
    const replace = card.storedKeys.filter((vendor) => yes.replaceKeys.includes(vendor));
    const wanted = [...card.newKeys, ...replace];
    let answer: unknown;
    try {
      answer = await this.#ports.call(device, 'copy.take', { ticket: offer.ticket, keys: wanted });
    } catch (error) {
      this.#gate.end(device, 'kept-by-person');
      return failed(callProblem(error, name));
    }
    const sent = ((answer as { keys?: unknown } | null)?.keys ?? {}) as Partial<
      Record<SpeechVendor, unknown>
    >;
    const keys = new Map(wanted.flatMap((vendor) => (isKey(sent[vendor]) ? [[vendor, sent[vendor]]] : [])));
    try {
      const skipped = await this.#apply(name, offer, card, keys, replace);
      const missing = [...card.noKeyring, ...wanted.filter((vendor) => !keys.has(vendor)), ...skipped];
      this.#gate.end(device, 'moved');
      await done('copied', missing);
      this.#ports.tell(_('Settings Copied'), copiedWords(name, missing));
    } catch (error) {
      this.#gate.end(device, 'kept-by-person');
      await done('failed');
      failed(
        error instanceof HalfDone
          ? _('This device could store only a part of it. Look at the keys and the voice in Preferences.')
          : _('This device could not store them. It is as it was before.'),
      );
    }
  }

  /**
   * Keys first, then the settings that need them. What was there is kept for the undo before anything changes, and
   * a failure half way takes back what was done. Returns the keys left alone: one was stored here meanwhile.
   */
  async #apply(
    from: string,
    offer: ReceivedOffer,
    card: CopyCard,
    keys: ReadonlyMap<SpeechVendor, string>,
    replace: readonly SpeechVendor[],
  ): Promise<SpeechVendor[]> {
    const { undo, read, save } = this.#ports;
    const { settings, problem } = read();
    if (problem !== null) throw new Error('the settings cannot be read');
    const before = new Map<SpeechVendor, string | null>();
    const skipped: SpeechVendor[] = [];
    for (const vendor of keys.keys()) {
      const stored = await this.#ports.keys.read(vendor);
      if (stored !== null && !replace.includes(vendor)) skipped.push(vendor);
      else before.set(vendor, stored);
    }
    const fields = card.changes.map(({ field }) => field);
    const next = withCopied(settings, offer.settings, fields);
    // Outside the `try`: when this fails nothing has changed, and `undo` may still hold the copy before this one.
    await undo.keep({
      from,
      fields: fields.map((field) => ({ field, before: settings[field], after: next[field] })),
      keys: [...before].map(([vendor, old]) => ({ vendor, before: old, after: keys.get(vendor)! })),
    });
    try {
      for (const vendor of before.keys()) await this.#ports.keys.store(vendor, keys.get(vendor)!);
      if (fields.length > 0) save(next);
    } catch (error) {
      await undo.run().catch(() => {
        throw new HalfDone();
      });
      throw error;
    }
    return skipped;
  }

  /** The window goes: whoever waits here hears it, and no ticket is good any more. */
  close(): void {
    for (const ticket of this.#open.keys()) this.#withdraw(ticket);
  }
}

function copiedWords(from: string, missing: readonly SpeechVendor[]): string {
  const undo = _('You can undo it under Preferences → Devices for seven days.');
  return [
    fmt(_('The settings from {device} are in use here now.'), { device: from }),
    ...(missing.length > 0 ? [missingWords(missing)] : []),
    undo,
  ].join('\n\n');
}

/** Which keys did not come along, for either side. */
export const missingWords = (missing: readonly SpeechVendor[]): string =>
  fmt(_('These API keys did not come along: {services}.'), { services: keyNames(missing) });
