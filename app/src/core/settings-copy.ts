/**
 * What of the settings travels to another device, and what came from one (ADR 0070). Pure.
 *
 * **Every setting has a place** (`PLACES`): the type check fails for a new one until somebody decided whether it
 * may leave this computer. What is received is a stranger's text: one field at a time through the rules of
 * the settings file, with a limit on its length, and through `travels` again, so a device cannot send what this one
 * would not.
 */

import { randomBytes } from 'node:crypto';

import {
  DEFAULT_PATIENCE,
  VENDOR_NAMES,
  fmt,
  speechIsLocal,
  speechSettingsProblem,
  type Patience,
  type SpeechProviderSettings,
} from '@lotsman/core';

import { _ } from '../i18n.ts';
import { isVendorKey, keysOf, mcpKeyParts, ownServers, readServers, type CopyKey } from './copied-servers.ts';
import type { GlobalMcpServer } from './global-mcp.ts';
import { parseSettings, SETTINGS_VERSION, withHearing, type Settings } from './settings.ts';
import { DEFAULT_QUIET_HOURS } from './voice-notices.ts';

/** `speech`, `mcp`: it travels with that group. `later`: no group has it yet. `stays`: it belongs to this computer. */
type Place = 'speech' | 'mcp' | 'later' | 'stays';

const PLACES: { readonly [K in Exclude<keyof Settings, 'version'>]-?: Place } = {
  hearing: 'speech',
  speech: 'speech',
  readAloud: 'speech',
  textOnly: 'speech',
  dictationAutoSend: 'speech',
  conversationPatience: 'speech',
  conversationEndOfTurnMs: 'speech',
  conversationIdleSeconds: 'speech',
  offerFastModel: 'speech',
  speakPromised: 'speech',
  quietHours: 'speech',

  mcpServers: 'mcp',

  agent: 'later',
  channel: 'later',
  ownMcp: 'later',
  agentMcp: 'later',
  keepArchivedFolders: 'later',
  autoArchiveDays: 'later',
  permissionMode: 'later',
  autoAfterRestart: 'later',
  contextLimits: 'later',
  newChat: 'later',
  mainSession: 'later',
  agentCalls: 'later',
  naming: 'later',
  memoryAgent: 'later',
  agentUpdates: 'later',
  sessionTools: 'later',

  lastCwd: 'stays',
  startFolder: 'stays',
  earlierCwds: 'stays',
  ownFolders: 'stays',
  folderSetup: 'stays',
  mainFace: 'stays',
  agentAccounts: 'stays',
};

const SPEECH_FIELDS = [
  'hearing',
  'speech',
  'conversationPatience',
  'conversationEndOfTurnMs',
  'conversationIdleSeconds',
  'readAloud',
  'textOnly',
  'dictationAutoSend',
  'offerFastModel',
  'speakPromised',
  'quietHours',
] as const satisfies readonly (keyof Settings)[];

/** A setting that travels. */
export type CopyField = (typeof SPEECH_FIELDS)[number];
export type CopiedSettings = Partial<Pick<Settings, CopyField>>;

export const isCopyField = (value: string): value is CopyField =>
  Object.hasOwn(PLACES, value) && PLACES[value as keyof typeof PLACES] === 'speech';

/** What of `settings` leaves this computer. A field on its default is absent there and here. */
export function travels(settings: CopiedSettings): CopiedSettings {
  const { hearing, speech, ...rest } = settings;
  const out: Record<string, unknown> = {};
  // Without the yes to dictating through it, which is asked for on each device (ADR 0069, point 8).
  if (hearing) out['hearing'] = { provider: hearing.provider };
  const voice = speech && voiceThatTravels(speech);
  if (voice) out['speech'] = voice;
  for (const field of SPEECH_FIELDS)
    if (field in rest && rest[field as keyof typeof rest] !== undefined)
      out[field] = rest[field as keyof typeof rest];
  return out as CopiedSettings;
}

/** The voice without what is left over from another choice; `null` for one that is on that computer only. */
function voiceThatTravels(speech: SpeechProviderSettings): SpeechProviderSettings | null {
  if (speechIsLocal(speech) || speechSettingsProblem(speech) !== null) return null;
  const { url, ...rest } = speech;
  return speech.provider === 'pocket' && url !== undefined ? { ...rest, url } : rest;
}

/** The servers of `settings` that leave this computer. */
export const serversOf = ({ mcpServers }: Settings): GlobalMcpServer[] => ownServers(mcpServers);

// ─── the offer ──────────────────────────────────────────────────────────────────────────────────

export interface SettingsOffer {
  readonly ticket: string;
  readonly settings: CopiedSettings;
  /** The MCP servers; on the wire they are `settings.mcpServers`, so an older Lotsman names them as left out. */
  readonly servers: readonly GlobalMcpServer[];
  /** Which keys go along after the yes: names only. */
  readonly keys: readonly CopyKey[];
}

/** An offer as it was received: what is usable, and the names of what is not. */
export interface ReceivedOffer extends SettingsOffer {
  readonly leftOut: readonly string[];
}

export const newTicket = (): string => randomBytes(24).toString('base64url');

const TICKET = /^[A-Za-z0-9_-]{32}$/;
export const isTicket = (value: unknown): value is string => typeof value === 'string' && TICKET.test(value);

const TEXT_MAX = 500;
/** So many names are read; a sender has a few dozen settings. */
const NAMES_MAX = 60;
const NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
/** As `NAME`, and what the name of an MCP server may hold besides. */
const SHOWN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Short texts of one line, all the way down. What they mean is checked by `parseSettings`. */
function isPlain(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.length <= TEXT_MAX && !/\p{C}/u.test(value);
  if (typeof value === 'number' || typeof value === 'boolean') return true;
  if (!isRecord(value) || depth > 2) return false;
  const entries = Object.entries(value);
  return entries.length <= 20 && entries.every(([key, one]) => NAME.test(key) && isPlain(one, depth + 1));
}

/** Read a `copy.offer`; `null` when it is none. */
export function readOffer(params: unknown): ReceivedOffer | null {
  if (!isRecord(params)) return null;
  const { ticket, settings = {}, keys = [] } = params;
  if (!isTicket(ticket) || !isRecord(settings) || !Array.isArray(keys)) return null;
  const { mcpServers, ...others } = settings;
  const sent = Object.entries(others);
  if (sent.length > NAMES_MAX || keys.length > NAMES_MAX) return null;
  const leftOut: string[] = [];
  const usable: Record<string, unknown> = {};
  for (const [field, value] of sent) {
    const parsed = isCopyField(field) && isPlain(value) ? oneSetting(field, value) : undefined;
    if (parsed === undefined) leftOut.push(shownName(field));
    else usable[field] = parsed;
  }
  const received = mcpServers === undefined ? { servers: [], leftOut: [] } : readServers(mcpServers);
  leftOut.push(...received.leftOut.map(shownName));
  // A key for a server that is not among them has nowhere to go.
  const known = new Set<unknown>(received.servers.flatMap(keysOf));
  const isKnown = (key: unknown): key is CopyKey => isVendorKey(key) || known.has(key);
  for (const key of keys) if (!isKnown(key)) leftOut.push(shownName(key));
  return {
    ticket,
    settings: usable as CopiedSettings,
    servers: received.servers,
    keys: [...new Set(keys.filter(isKnown))],
    leftOut: [...new Set(leftOut)],
  };
}

/** One field by the rules of the settings file and of `travels`; `undefined` when it breaks one. */
function oneSetting(field: CopyField, value: unknown): unknown {
  const parsed = parseSettings(JSON.stringify({ version: SETTINGS_VERSION, [field]: value }));
  return 'settings' in parsed ? travels({ [field]: parsed.settings[field] })[field] : undefined;
}

/** The name of something this Lotsman does not know, as it may be shown. */
function shownName(name: unknown): string {
  const server = typeof name === 'string' ? mcpKeyParts(name as CopyKey)?.server : undefined;
  const shown = server ?? name;
  return typeof shown === 'string' && SHOWN.test(shown) ? shown : '…';
}

/** A key as it came: visible ASCII, as a request header takes it; that of an MCP server may say `Bearer` first. */
export const isKey = (key: CopyKey, value: unknown): value is string =>
  typeof value === 'string' &&
  (isVendorKey(key) ? /^[\x21-\x7e]{1,500}$/ : /^[\x21-\x7e][\x20-\x7e]{0,3999}$/).test(value);

// ─── what it would change ───────────────────────────────────────────────────────────────────────

export interface SettingChange {
  readonly field: CopyField;
  readonly title: string;
  readonly from: string;
  readonly to: string;
}

/** What `incoming` would change here, in the order it is shown. What is the same already is not in it. */
export function changesOf(current: Settings, incoming: CopiedSettings): SettingChange[] {
  return SPEECH_FIELDS.filter((field) => incoming[field] !== undefined).flatMap((field) => {
    const next = { ...current, ...incoming };
    if (same(field, current, next)) return [];
    return [{ field, title: titleOf(field), from: wordsFor(field, current), to: wordsFor(field, next) }];
  });
}

/** Two choices that read the same are the same, but for a voice: two may have one name. */
function same(field: CopyField, a: Settings, b: Settings): boolean {
  if (wordsFor(field, a) !== wordsFor(field, b)) return false;
  return field !== 'speech' || a.speech?.voice === b.speech?.voice;
}

/** What `settings` sets of this group, as one line each. */
export function describeSettings(settings: CopiedSettings): string[] {
  const all: Settings = { version: SETTINGS_VERSION, agent: null, ...settings };
  return SPEECH_FIELDS.filter((field) => settings[field] !== undefined).map((field) =>
    fmt(_('{setting}: {value}'), { setting: titleOf(field), value: wordsFor(field, all) }),
  );
}

/** `settings` with the changes of `incoming` named in `fields`. */
export function withCopied(
  settings: Settings,
  incoming: CopiedSettings,
  fields: readonly CopyField[],
): Settings {
  const picked = Object.fromEntries(fields.map((field) => [field, incoming[field]])) as CopiedSettings;
  const { hearing, speech, ...rest } = picked;
  const next: Settings = { ...settings, ...rest };
  // The address of a server of one's own stays for the day it is chosen again, as in Preferences.
  const url = settings.speech?.url;
  const voiced = speech ? { ...next, speech: { ...(url === undefined ? {} : { url }), ...speech } } : next;
  return hearing ? withHearing(voiced, hearing.provider) : voiced;
}

export function titleOf(field: CopyField): string {
  switch (field) {
    case 'hearing':
      return _('Listening');
    case 'speech':
      return _('Voice');
    case 'conversationPatience':
      return _('Pause before a message is sent');
    case 'conversationEndOfTurnMs':
      return _('Silence that ends a sentence');
    case 'conversationIdleSeconds':
      return _('Silence that ends a conversation');
    case 'readAloud':
      return _('Read answers aloud');
    case 'textOnly':
      return _('Answers in a conversation');
    case 'dictationAutoSend':
      return _('Send a dictation by itself');
    case 'offerFastModel':
      return _('Offer a faster model');
    case 'speakPromised':
      return _('Tell me afterwards too');
    case 'quietHours':
      return _('Silent hours');
  }
}

/** What a setting says, its default included. */
function wordsFor(field: CopyField, settings: Settings): string {
  const onOff = (on: boolean): string => (on ? _('On') : _('Off'));
  switch (field) {
    case 'hearing':
      return settings.hearing ? VENDOR_NAMES[settings.hearing.provider] : _('On this device');
    case 'speech':
      return voiceWords(settings.speech);
    case 'conversationPatience':
      return patienceWords(settings.conversationPatience ?? DEFAULT_PATIENCE);
    case 'conversationEndOfTurnMs': {
      const ms = settings.conversationEndOfTurnMs;
      return ms === undefined ? _('As the pause says') : secondsWords(ms / 1000);
    }
    case 'conversationIdleSeconds': {
      const seconds = settings.conversationIdleSeconds ?? 30;
      return seconds === 0 ? _('Never') : secondsWords(seconds);
    }
    case 'readAloud':
      return onOff(settings.readAloud === true);
    case 'textOnly':
      return settings.textOnly === true ? _('Written') : _('Spoken');
    case 'dictationAutoSend':
      return onOff(settings.dictationAutoSend !== false);
    case 'offerFastModel':
      return onOff(settings.offerFastModel !== false);
    case 'speakPromised':
      return onOff(settings.speakPromised === true);
    case 'quietHours': {
      const { from, to } = settings.quietHours ?? DEFAULT_QUIET_HOURS;
      return fmt(_('{from}:00 to {to}:00'), { from, to });
    }
  }
}

const secondsWords = (seconds: number): string => fmt(_('{n} s'), { n: seconds.toLocaleString() });

function patienceWords(patience: Patience): string {
  return patience === 'short'
    ? _('Short pause')
    : patience === 'normal'
      ? _('Normal pause')
      : _('Long pause');
}

/** The service and its voice; for a server of one's own its address, since the answers go there. */
function voiceWords(speech: SpeechProviderSettings | undefined): string {
  if (!speech || speech.provider === 'local') return _('Local voice');
  const service = speech.provider === 'pocket' ? _('Pocket server') : VENDOR_NAMES[speech.provider];
  const voice = speech.voiceName ?? speech.voice;
  return [
    service,
    ...(speech.provider === 'pocket' && speech.url ? [speech.url] : []),
    ...(voice ? [voice] : []),
  ].join(', ');
}
