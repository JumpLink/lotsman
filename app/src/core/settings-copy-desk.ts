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
} from '@lotsman/core';

import { _ } from '../i18n.ts';
import { fitAgents, type AgentsHere } from './copied-agents.ts';
import {
  isSameServer,
  isVendorKey,
  keyNames,
  keysOf,
  mcpKeyParts,
  offReason,
  serverWords,
  storedFor,
  withServer,
  type CopyKey,
} from './copied-servers.ts';
import { mergeGlobalMcp, parseGlobalMcp, type GlobalMcpServer } from './global-mcp.ts';
import { OfferGate } from './session-offer.ts';
import {
  changesOf,
  isRaise,
  isKey,
  isTicket,
  newTicket,
  readOffer,
  serversOf,
  travels,
  withCopied,
  type CopiedSettings,
  type CopyField,
  type ReceivedOffer,
  type SettingChange,
} from './settings-copy.ts';
import type { CopyUndo } from './settings-copy-undo.ts';
import { withGlobalMcp, type Settings, type SettingsRead } from './settings.ts';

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
  read(key: CopyKey): Promise<string | null>;
  store(key: CopyKey, value: string): Promise<void>;
  clear(key: CopyKey): Promise<void>;
}

/** An MCP server on the card. */
export interface ServerCard {
  readonly name: string;
  /** All that decides what runs; `was` the same of the server of that name here, `null` when there is none. */
  readonly words: string;
  readonly was: string | null;
  /** Why it arrives switched off; `null` when it does not. */
  readonly off: string | null;
}

/** What the person here is asked when another device wants to copy settings here. */
export interface CopyCard {
  readonly from: string;
  readonly changes: readonly SettingChange[];
  /** Those that would let agents here act without a question: each with a switch of its own, off at first. */
  readonly raises: readonly SettingChange[];
  /** Each with a switch of its own, off at first where it would replace one. Their keys come with them. */
  readonly servers: readonly ServerCard[];
  /** Keys this device has none of. */
  readonly newKeys: readonly CopyKey[];
  /** Keys it has one of already: each is replaced only with a yes of its own. */
  readonly storedKeys: readonly CopyKey[];
  /** Keys that do not come, because there is no keyring here. */
  readonly noKeyring: readonly CopyKey[];
  /** Settings this Lotsman does not know or could not read, by name. */
  readonly leftOut: readonly string[];
  /** Agents and models this device has not got, by name. */
  readonly notHere: readonly string[];
}

export interface CopyYes {
  /** The names of the servers that are wanted. */
  readonly servers: readonly string[];
  /** Which of `CopyCard.raises` are wanted. */
  readonly raises: readonly CopyField[];
  readonly replaceKeys: readonly CopyKey[];
}

export interface CopyDeskPorts {
  /** This device's name, for the sentences the other one shows. */
  readonly here: string;
  readonly now: () => number;
  readonly read: () => SettingsRead;
  /** The MCP servers packages brought to this computer. */
  readonly systemServers: () => readonly GlobalMcpServer[];
  readonly agents: AgentsHere;
  /** Whether an MCP server's command is found where sessions run. */
  readonly finds: (command: string) => Promise<boolean>;
  /** Write the settings, and let what runs here know. */
  readonly save: (settings: Settings) => void;
  /** Settings and keys are in place: the next session gets the servers as they are now. */
  readonly applied: () => void;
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
  readonly servers: readonly GlobalMcpServer[];
  readonly keys: readonly CopyKey[];
}

export type CopyOutcome =
  | { readonly state: 'copied'; readonly missing: readonly CopyKey[] }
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
    readonly keys: readonly CopyKey[],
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

  copied(missing: readonly CopyKey[]): void {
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

/** What the card showed is not what is here any more: the yes was for something else. */
class ChangedMeanwhile extends Error {}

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
    const { settings } = this.#ports.read();
    const servers = serversOf(settings);
    const keys: CopyKey[] = [];
    for (const key of [...HEARING_VENDORS, ...servers.flatMap(keysOf)])
      if (isKey(key, await this.#ports.keys.read(key).catch(() => null))) keys.push(key);
    return { settings: travels(settings), servers, keys };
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
      const { settings, servers, keys } = stock;
      const sent = servers.length > 0 ? { ...settings, mcpServers: servers } : settings;
      await this.#ports.call(device, 'copy.offer', { ticket, settings: sent, keys });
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
    const keys: Partial<Record<CopyKey, string>> = {};
    for (const key of open.keys) {
      if (!Array.isArray(wanted) || !wanted.includes(key)) continue;
      const value = await this.#ports.keys.read(key).catch(() => null);
      if (isKey(key, value)) keys[key] = value;
    }
    return { value: { keys } };
  }

  #serveDone(device: string, params: unknown): CopyReply {
    const open = this.#offered(device, params);
    if (!open) return no(ended());
    const { result, missing } = params as { result?: unknown; missing?: unknown };
    if (result === 'copied' && open.taken)
      open.copied(open.keys.filter((key) => Array.isArray(missing) && missing.includes(key)));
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
    const received = readOffer(params);
    if (!received) return no(fmt(_('{device} could not read what was sent.'), { device: here }));
    const fitted = fitAgents(received.settings, this.#ports.agents);
    const offer = { ...received, settings: fitted.settings };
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
      card = { ...(await this.#card(name, offer)), notHere: fitted.notHere };
    } catch {
      this.#gate.end(device, 'kept-by-person');
      return no(fmt(_('The keyring on {device} did not answer.'), { device: here }));
    }
    const isNothing = [card.changes, card.raises, card.servers, card.newKeys, card.storedKeys].every(
      (list) => list.length === 0,
    );
    if (isNothing) {
      this.#gate.end(device, 'kept-by-person');
      const names = [...card.notHere, ...card.leftOut].join(', ');
      return no(
        names === ''
          ? fmt(_('There is nothing in it that would change {device}.'), { device: here })
          : fmt(_('Nothing of it can be used on {device}. It has not got: {names}.'), {
              device: here,
              names,
            }),
      );
    }
    void this.#decide(device, name, offer, card);
    return { value: {} };
  }

  async #card(from: string, offer: ReceivedOffer): Promise<Omit<CopyCard, 'notHere'>> {
    const { keys, read, finds } = this.#ports;
    const { settings } = read();
    const servers: ServerCard[] = [];
    for (const server of offer.servers) {
      const here = this.#serverHere(settings, server.name);
      if (here && isSameServer(here, server)) continue;
      const was = here ? serverWords(here) : null;
      servers.push({
        name: server.name,
        words: serverWords(server),
        was,
        off: await offReason(server, finds),
      });
    }
    const hasKeyring = offer.keys.length === 0 || (await keys.available());
    // The key of a server on the card comes with it, or not at all.
    const single = offer.keys.filter((key) => !isOfOneOf(key, servers));
    const stored: CopyKey[] = [];
    if (hasKeyring) for (const key of single) if ((await keys.read(key)) !== null) stored.push(key);
    const changes = changesOf(settings, offer.settings);
    const raises = changes.filter(({ field }) => isRaise(field, offer.settings));
    return {
      from,
      changes: changes.filter((change) => !raises.includes(change)),
      raises,
      servers,
      newKeys: hasKeyring ? single.filter((key) => !stored.includes(key)) : [],
      storedKeys: stored,
      noKeyring: hasKeyring ? [] : offer.keys,
      leftOut: offer.leftOut,
    };
  }

  /** The server sessions here get under that name, whoever brought it. */
  #serverHere({ mcpServers = [] }: Settings, name: string): GlobalMcpServer | undefined {
    return mergeGlobalMcp(this.#ports.systemServers(), mcpServers).find(({ server }) => server.name === name)
      ?.server;
  }

  async #decide(device: string, name: string, offer: ReceivedOffer, card: CopyCard): Promise<void> {
    const done = (result: 'copied' | 'declined' | 'failed', missing: readonly CopyKey[] = []) =>
      // Its answer changes nothing here any more.
      this.#ports.call(device, 'copy.done', { ticket: offer.ticket, result, missing }).catch(() => undefined);
    const yes = await this.#ports.ask(card).catch(() => null);
    if (!yes) {
      this.#gate.end(device, 'failed');
      await done('declined');
      return;
    }
    const failed = (why: string): void => this.#ports.tell(_('Nothing Was Copied'), why);
    const replace = card.storedKeys.filter((key) => yes.replaceKeys.includes(key));
    const accepted = card.servers.filter(({ name: server }) => yes.servers.includes(server));
    const fields = [...card.changes, ...card.raises.filter(({ field }) => yes.raises.includes(field))].map(
      ({ field }) => field,
    );
    const withServers = card.noKeyring.length > 0 ? [] : offer.keys.filter((key) => isOfOneOf(key, accepted));
    const wanted = [...card.newKeys, ...replace, ...withServers];
    let answer: unknown;
    try {
      answer = await this.#ports.call(device, 'copy.take', { ticket: offer.ticket, keys: wanted });
    } catch (error) {
      this.#gate.end(device, 'kept-by-person');
      return failed(callProblem(error, name));
    }
    const sent = ((answer as { keys?: unknown } | null)?.keys ?? {}) as Partial<Record<CopyKey, unknown>>;
    const keys = new Map<CopyKey, string>();
    for (const key of wanted) {
      const value = sent[key];
      if (isKey(key, value)) keys.set(key, value);
    }
    try {
      const skipped = await this.#apply(name, offer, { fields, keys, replace, accepted });
      const declined = card.servers.filter((server) => !accepted.includes(server));
      const without = card.noKeyring.filter((key) => !isOfOneOf(key, declined));
      const missing = [...without, ...wanted.filter((key) => !keys.has(key)), ...skipped];
      this.#gate.end(device, 'moved');
      await done('copied', missing);
      this.#ports.tell(_('Settings Copied'), copiedWords(name, missing));
    } catch (error) {
      this.#gate.end(device, 'kept-by-person');
      await done('failed');
      failed(
        error instanceof HalfDone
          ? _('This device could store only a part of it. Look at the keys and the voice in Preferences.')
          : error instanceof ChangedMeanwhile
            ? _('Something changed here while the question was open. Start the copy again.')
            : _('This device could not store them. It is as it was before.'),
      );
    }
  }

  /**
   * What was there is kept for the undo before anything changes, and a failure half way takes back what was done.
   * Returns the keys left alone: one was stored here meanwhile.
   *
   * **The order is the protection of the keys here**: what belongs to a server that is replaced goes first, then the
   * settings change, then the new keys come. So neither address ever stands beside the key of the other.
   */
  async #apply(
    from: string,
    offer: ReceivedOffer,
    wanted: {
      readonly fields: readonly CopyField[];
      readonly keys: ReadonlyMap<CopyKey, string>;
      readonly replace: readonly CopyKey[];
      readonly accepted: readonly ServerCard[];
    },
  ): Promise<CopyKey[]> {
    const { fields, keys, replace, accepted } = wanted;
    const { undo, read, save, keys: ring } = this.#ports;
    const { settings, problem } = read();
    if (problem !== null) throw new Error('the settings cannot be read');
    const copied = withCopied(settings, offer.settings, fields);
    // The yes was given to what the card said, up to ten minutes ago: to these servers in place of those.
    for (const { name, was } of accepted) {
      const here = this.#serverHere(settings, name);
      if ((here ? serverWords(here) : null) !== was) throw new ChangedMeanwhile();
    }
    for (const key of keys.keys()) {
      const server = mcpKeyParts(key)?.server;
      if (server === undefined || isOfOneOf(key, accepted)) continue;
      const [here, offered] = [
        this.#serverHere(settings, server),
        offer.servers.find(({ name }) => name === server),
      ];
      if (!here || !offered || !isSameServer(here, offered)) throw new ChangedMeanwhile();
    }
    const own = settings.mcpServers ?? [];
    const servers = accepted.map(({ name, off }) => ({
      name,
      before: own.find((entry) => entry.name === name) ?? null,
      after: arriving(
        offer.servers.find((server) => server.name === name)!,
        off !== null,
      ),
    }));
    const next = withGlobalMcp(
      copied,
      servers.reduce((list, { name, after }) => withServer(list, name, after), [...own]),
    );

    const changes: { key: CopyKey; before: string | null; after: string | null }[] = [];
    const skipped: CopyKey[] = [];
    // Everything stored under the name of a server that comes, also what was left behind by an earlier one.
    const ofServers = servers.flatMap(({ name, after }) => {
      const here = this.#serverHere(settings, name);
      return [...storedFor(after), ...(here ? storedFor(here) : [])];
    });
    const touched = new Set([...keys.keys(), ...((await ring.available()) ? ofServers : [])]);
    for (const key of touched) {
      const before = await ring.read(key);
      const after = keys.get(key) ?? null;
      const isAsked = replace.includes(key) || isOfOneOf(key, accepted);
      if (before !== null && !isAsked) skipped.push(key);
      else if (before !== after || isOfOneOf(key, accepted)) changes.push({ key, before, after });
    }
    // Outside the `try`: when this fails nothing has changed, and `undo` may still hold the copy before this one.
    await undo.keep({
      from,
      fields: fields.map((field) => ({ field, before: settings[field], after: next[field] })),
      servers,
      keys: changes,
    });
    try {
      for (const { key, before, after } of changes)
        if (before !== null && before !== after && mcpKeyParts(key)) await ring.clear(key);
      // A speech key before the choice that needs it: the chats read both at once.
      for (const { key, after } of changes)
        if (after !== null && isVendorKey(key)) await ring.store(key, after);
      // The keyring may have waited for its password: a setting somebody changed meanwhile is not written over.
      if (JSON.stringify(read().settings) !== JSON.stringify(settings)) throw new ChangedMeanwhile();
      if (fields.length + servers.length > 0) save(next);
      for (const { key, before, after } of changes)
        if (after !== null && before !== after && !isVendorKey(key)) await ring.store(key, after);
    } catch (error) {
      await undo.run().catch(() => {
        throw new HalfDone();
      });
      throw error;
    }
    this.#ports.applied();
    return skipped;
  }

  /** The window goes: whoever waits here hears it, and no ticket is good any more. */
  close(): void {
    for (const ticket of this.#open.keys()) this.#withdraw(ticket);
  }
}

/** Whether `key` belongs to one of these servers. */
function isOfOneOf(key: CopyKey, servers: readonly { readonly name: string }[]): boolean {
  const server = mcpKeyParts(key)?.server;
  return server !== undefined && servers.some(({ name }) => name === server);
}

/** A server as it is filed here, in the form the settings file is read in, so that the undo knows it again. */
function arriving(server: GlobalMcpServer, isOff: boolean): GlobalMcpServer {
  const parsed = parseGlobalMcp([isOff ? { ...server, enabled: false } : server]);
  if (!Array.isArray(parsed)) throw new Error('a server that breaks a rule');
  return parsed[0]!;
}

function copiedWords(from: string, missing: readonly CopyKey[]): string {
  const undo = _('You can undo it under Preferences → Devices for seven days.');
  return [
    fmt(_('The settings from {device} are in use here now.'), { device: from }),
    ...(missing.length > 0 ? [missingWords(missing)] : []),
    undo,
  ].join('\n\n');
}

/** Which keys did not come along, for either side. */
export const missingWords = (missing: readonly CopyKey[]): string =>
  fmt(_('These API keys did not come along: {services}.'), { services: keyNames(missing) });
