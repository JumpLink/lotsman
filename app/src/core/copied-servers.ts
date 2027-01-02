/**
 * The person's MCP servers as they travel to another device (ADR 0070, point 11), and the names of the keys that
 * go along. Pure.
 *
 * **A server is a command that runs on the device that gets it, or an address that gets its key.** So the card says
 * all of it, variables and headers too, and **a key belongs to one server as it was sent**: the keyring files it under
 * the server's name, and a server replaced by another of that name must not inherit what was stored for the old one.
 */

import { HEARING_VENDORS, VENDOR_NAMES, fmt, type SpeechVendor } from '@lotsman/core';

import { _ } from '../i18n.ts';
import {
  isHttp,
  isOverride,
  parseGlobalMcp,
  type GlobalMcpEntry,
  type GlobalMcpHttp,
  type GlobalMcpServer,
} from './global-mcp.ts';
import { OAUTH_SLOT } from './mcp-oauth.ts';

/** A key in the keyring: a speech service's, or what a header of an MCP server carries. */
export type CopyKey = SpeechVendor | `mcp/${string}/${string}`;

export const mcpKey = (server: string, header: string): CopyKey => `mcp/${server}/${header}`;

/** The server and the header of an MCP key; `null` for a speech service's. */
export function mcpKeyParts(key: CopyKey): { readonly server: string; readonly header: string } | null {
  const [kind, server, header] = key.split('/');
  return kind === 'mcp' && server && header ? { server, header } : null;
}

export const isVendorKey = (value: unknown): value is SpeechVendor =>
  (HEARING_VENDORS as readonly unknown[]).includes(value);

/** What `server` keeps in the keyring, a browser sign-in included: that one stays on its device. */
export const storedFor = (server: GlobalMcpServer): CopyKey[] => [
  ...keysOf(server),
  ...(isHttp(server) && server.auth === 'oauth' ? [mcpKey(server.name, OAUTH_SLOT)] : []),
];

/** The keys of `server` that may travel. */
export const keysOf = (server: GlobalMcpServer): CopyKey[] =>
  isHttp(server) ? (server.secretHeaders ?? []).map((header) => mcpKey(server.name, header)) : [];

/** "elbic, ElevenLabs, my-server" */
export const keyNames = (keys: readonly CopyKey[]): string =>
  [
    ...new Set(keys.map((key) => (isVendorKey(key) ? VENDOR_NAMES[key] : (mcpKeyParts(key)?.server ?? '…')))),
  ].join(', ');

// ─── what travels, and what is believed ─────────────────────────────────────────────────────────

const SERVERS_MAX = 50;
const TEXT_MAX = 2000;
const NAME_MAX = 64;

/** The servers the person set up. What a package brought, and switches over it, belong to that computer. */
export const ownServers = (entries: readonly GlobalMcpEntry[] | undefined): GlobalMcpServer[] =>
  (entries ?? []).filter((entry): entry is GlobalMcpServer => !isOverride(entry));

/** Every text in `value` is short and of one line, without signs that are not seen. */
function isPlain(value: unknown): boolean {
  if (typeof value === 'string') return value.length <= TEXT_MAX && !/\p{C}/u.test(value);
  if (Array.isArray(value)) return value.length <= 100 && value.every(isPlain);
  if (typeof value === 'object' && value !== null) return Object.values(value).every(isPlain);
  return true;
}

/** Servers as another device sent them, by the rules of the settings file; the names of those that break one. */
export function readServers(value: unknown): { servers: GlobalMcpServer[]; leftOut: unknown[] } {
  if (!Array.isArray(value) || value.length > SERVERS_MAX) return { servers: [], leftOut: ['mcpServers'] };
  const servers: GlobalMcpServer[] = [];
  const leftOut: unknown[] = [];
  for (const entry of value) {
    const parsed = isPlain(entry) ? parseGlobalMcp([entry]) : null;
    const server = Array.isArray(parsed) ? parsed[0] : undefined;
    const isUsable =
      server !== undefined &&
      server.name.length <= NAME_MAX &&
      !servers.some(({ name }) => name === server.name) &&
      // The name of the slot a sign-in is kept in.
      !(isHttp(server) && server.secretHeaders?.some((header) => header.toLowerCase() === OAUTH_SLOT));
    if (isUsable) servers.push(server);
    else leftOut.push((entry as { name?: unknown } | null)?.name);
  }
  return { servers, leftOut };
}

// ─── here ───────────────────────────────────────────────────────────────────────────────────────

/** The same server, whatever its switches say: those are each device's own. */
export function isSameServer(a: GlobalMcpServer, b: GlobalMcpServer): boolean {
  const bare = ({ enabled: _enabled, defaultOn: _defaultOn, ...rest }: GlobalMcpServer): string =>
    JSON.stringify(Object.entries(rest).sort(([x], [y]) => (x < y ? -1 : 1)));
  return bare(a) === bare(b);
}

/** All of `server` that decides what runs, or who gets its key. */
export function serverWords(server: GlobalMcpServer): string {
  if (isHttp(server)) return httpWords(server);
  const quoted = (text: string): string => (/^[^\s"']+$/.test(text) ? text : JSON.stringify(text));
  return [
    ...(server.env ?? []).map(({ name, value }) => `${name}=${quoted(value)}`),
    ...[server.command, ...server.args].map(quoted),
  ].join(' ');
}

function httpWords(server: GlobalMcpHttp): string {
  const secret = server.secretHeaders ?? [];
  return [
    server.url,
    ...(server.headers ?? []).map(({ name, value }) => `${name}: ${value}`),
    ...(secret.length > 0 ? [fmt(_('With a key in {headers}'), { headers: secret.join(', ') })] : []),
    ...(server.auth === 'oauth' ? [_('You sign in to it here afterwards, under MCP servers.')] : []),
  ].join('\n');
}

/** Why `server` arrives switched off; `null` when it can be used here. */
export async function offReason(
  server: GlobalMcpServer,
  finds: (command: string) => Promise<boolean>,
): Promise<string | null> {
  if (isHttp(server))
    return isLoopback(server.url)
      ? _('It arrives switched off: its address is a program on the other computer.')
      : null;
  return (await finds(server.command))
    ? null
    : fmt(_('It arrives switched off: {command} was not found here.'), { command: server.command });
}

/** In every spelling a URL leaves of it: with a dot at the end, as "any address", and as IPv4 written in IPv6. */
function isLoopback(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return /^(127\.|0\.0\.0\.0$|\[::1?\]$|\[::ffff:(7f[0-9a-f]{2}:|0:0\]|127\.|0\.0\.0\.0\]))/.test(host);
}

/** The person's list with `entry` in place of the one of that name; `null` takes it out. */
export function withServer(
  entries: readonly GlobalMcpEntry[],
  name: string,
  entry: GlobalMcpEntry | null,
): GlobalMcpEntry[] {
  const at = entries.findIndex((one) => one.name === name);
  if (at < 0) return entry ? [...entries, entry] : [...entries];
  return entries.flatMap((one, index) => (index === at ? (entry ? [entry] : []) : [one]));
}
