/**
 * Global MCP servers (ADR 0027): the person's own list in `settings.json`, the same for every agent,
 * switched on or off per chat by the widget's toggles.
 *
 * **The file holds no credential.** A header that carries one is declared by *name* in `secretHeaders`;
 * its value lives in the desktop keyring and is looked up when a session opens (`resolveGlobalMcp`).
 * A secret header with no stored value drops the whole server, so a request never goes out without
 * the credential it was meant to carry.
 *
 * Pure: no `gi://`, no keyring. The caller passes `lookup`.
 */

import type { McpServer } from '@lotsman/acp';

import type { Bearer } from './mcp-oauth.ts';

export interface GlobalMcpStdio {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  /** Plain variables only; a credential-looking name is refused. */
  readonly env?: readonly { readonly name: string; readonly value: string }[];
  /** Absent: on. Off keeps the entry but hands it to no session. */
  readonly enabled?: boolean;
  /** Whether a new session starts with it (ADR 0052). Absent: yes, as before there was a choice. */
  readonly defaultOn?: boolean;
}

export interface GlobalMcpHttp {
  readonly name: string;
  readonly url: string;
  /** Plain headers only; a credential-looking name must go to `secretHeaders`. */
  readonly headers?: readonly { readonly name: string; readonly value: string }[];
  /** Header names whose values are in the keyring under (server name, header name). */
  readonly secretHeaders?: readonly string[];
  /**
   * `oauth`: the person signs in with the browser (`mcp-oauth.ts`); the tokens live in the keyring and the
   * session gets an `Authorization: Bearer` header. Not combinable with `secretHeaders`.
   */
  readonly auth?: 'oauth';
  readonly enabled?: boolean;
  readonly defaultOn?: boolean;
}

export type GlobalMcpServer = GlobalMcpStdio | GlobalMcpHttp;

/**
 * A user's note on a server that a **system file** brought (ADR 0027): switch it off (or back on), or say
 * whether new sessions start with it, without copying it. Only `settings.json` may hold one; a system file may not, because it cannot override itself.
 */
export interface GlobalMcpOverride {
  readonly name: string;
  readonly enabled?: boolean;
  readonly defaultOn?: boolean;
}

/** What `settings.json` → `mcpServers` holds: whole servers and overrides. */
export type GlobalMcpEntry = GlobalMcpServer | GlobalMcpOverride;

export function isOverride(entry: GlobalMcpEntry): entry is GlobalMcpOverride {
  return !('command' in entry) && !('url' in entry);
}

export function isHttp(server: GlobalMcpServer): server is GlobalMcpHttp {
  return 'url' in server;
}

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9-]+$/;
const SECRET_LOOKING = /token|secret|password|passwd|credential|auth|api[-_]?key|key/i;
const KEYS = [
  'name',
  'command',
  'args',
  'env',
  'url',
  'headers',
  'secretHeaders',
  'auth',
  'enabled',
  'defaultOn',
] as const;

/** The name Lotsman's own server answers to; a global entry may not take it. */
const RESERVED = 'lotsman';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pairs(
  value: unknown,
  path: string,
  kind: 'env' | 'headers',
  secretOk: boolean,
): GlobalPairs | string {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return `"${path}" must be a list of {name, value}`;
  const out: { name: string; value: string }[] = [];
  for (const [index, item] of value.entries()) {
    const where = `${path}[${index}]`;
    if (!record(item)) return `"${where}" must be an object with a name and a value`;
    for (const key of Object.keys(item)) {
      if (key !== 'name' && key !== 'value') return `unknown field "${where}.${key}"`;
    }
    const { name, value: text } = item;
    const valid = kind === 'env' ? ENV_NAME : HEADER_NAME;
    if (typeof name !== 'string' || !valid.test(name)) return `"${where}.name" is not a valid ${kind} name`;
    if (typeof text !== 'string') return `"${where}.value" must be a string`;
    if (SECRET_LOOKING.test(name))
      return secretOk
        ? `"${where}.name" looks like a credential — list "${name}" in "secretHeaders" and keep its value in the keyring`
        : `"${where}.name" looks like a credential — settings hold none, so it is never accepted`;
    out.push({ name, value: text });
  }
  return out;
}

type GlobalPairs = { name: string; value: string }[];

function parseOne(value: unknown, index: number, overrides: boolean): GlobalMcpEntry | string {
  const path = `mcpServers[${index}]`;
  if (!record(value)) return `"${path}" must be an object`;
  for (const key of Object.keys(value)) {
    if (!(KEYS as readonly string[]).includes(key))
      return SECRET_LOOKING.test(key)
        ? `unknown field "${path}.${key}" — settings hold no credential, so a secret-looking field is never accepted`
        : `unknown field "${path}.${key}"`;
  }
  const { name, command, url, enabled, defaultOn } = value;
  if (typeof name !== 'string' || !NAME.test(name))
    return `"${path}.name" must be letters, digits, ".", "_" or "-"`;
  if (name === RESERVED) return `"${path}.name" "${RESERVED}" is Lotsman's own server`;
  if (enabled !== undefined && typeof enabled !== 'boolean') return `"${path}.enabled" must be true or false`;
  if (defaultOn !== undefined && typeof defaultOn !== 'boolean')
    return `"${path}.defaultOn" must be true or false`;
  const on = {
    ...(enabled === undefined ? {} : { enabled }),
    ...(defaultOn === undefined ? {} : { defaultOn }),
  };
  if (
    overrides &&
    command === undefined &&
    url === undefined &&
    Object.keys(on).length > 0 &&
    Object.keys(value).every((key) => key === 'name' || key === 'enabled' || key === 'defaultOn')
  )
    return { name, ...on };
  if ((command === undefined) === (url === undefined))
    return `"${path}" needs either "command" (a local server) or "url" (a remote one), not both`;

  if (typeof url === 'string') {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return `"${path}.url" is not a URL`;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return `"${path}.url" must be http(s)`;
    if (parsed.username || parsed.password) return `"${path}.url" must not carry credentials`;
    for (const key of ['command', 'args', 'env'] as const)
      if (value[key] !== undefined) return `"${path}.${key}" belongs to a local server, not a URL`;
    const headers = pairs(value['headers'], `${path}.headers`, 'headers', true);
    if (typeof headers === 'string') return headers;
    const secret = value['secretHeaders'] ?? [];
    if (!Array.isArray(secret) || !secret.every((h) => typeof h === 'string' && HEADER_NAME.test(h)))
      return `"${path}.secretHeaders" must be a list of header names`;
    if (secret.some((h) => headers.some((plain) => plain.name.toLowerCase() === h.toLowerCase())))
      return `"${path}" names a header both in "headers" and "secretHeaders"`;
    const auth = value['auth'];
    if (auth !== undefined && auth !== 'oauth') return `"${path}.auth" must be "oauth"`;
    if (auth === 'oauth' && secret.length > 0)
      return `"${path}" signs in with the browser, so it takes no "secretHeaders"`;
    return {
      name,
      url,
      ...(headers.length > 0 ? { headers } : {}),
      ...(secret.length > 0 ? { secretHeaders: secret as string[] } : {}),
      ...(auth === 'oauth' ? { auth } : {}),
      ...on,
    };
  }

  if (typeof command !== 'string' || command.trim() === '')
    return `"${path}.command" must be a non-empty string`;
  for (const key of ['headers', 'secretHeaders', 'auth'] as const)
    if (value[key] !== undefined) return `"${path}.${key}" belongs to a remote server, not a command`;
  const args = value['args'] ?? [];
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string'))
    return `"${path}.args" must be a list of strings`;
  const env = pairs(value['env'], `${path}.env`, 'env', false);
  if (typeof env === 'string') return env;
  return { name, command, args: args as string[], ...(env.length > 0 ? { env } : {}), ...on };
}

/**
 * `settings.json` → `mcpServers`: absent or empty is none; the first problem is the answer. `overrides`
 * allows the short `{name, enabled, defaultOn}` form, which only the user's own file may use.
 */
export function parseGlobalMcp(value: unknown, overrides: true): readonly GlobalMcpEntry[] | null | string;
export function parseGlobalMcp(value: unknown, overrides?: false): readonly GlobalMcpServer[] | null | string;
export function parseGlobalMcp(value: unknown, overrides = false): readonly GlobalMcpEntry[] | null | string {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return '"mcpServers" must be a list';
  const servers: GlobalMcpEntry[] = [];
  for (const [index, item] of value.entries()) {
    const server = parseOne(item, index, overrides);
    if (typeof server === 'string') return server;
    if (servers.some((other) => other.name === server.name))
      return `"mcpServers" names "${server.name}" twice`;
    servers.push(server);
  }
  return servers.length > 0 ? servers : null;
}

/** What `resolveGlobalMcp` could not hand to a session, for a notice or the list in Preferences. */
export interface GlobalMcpSkipped {
  readonly name: string;
  readonly reason: string;
}

/** The enabled servers that need neither the keyring nor a sign-in, as ACP `mcpServers`. */
export function plainMcp(servers: readonly GlobalMcpServer[]): McpServer[] {
  const out: McpServer[] = [];
  for (const server of servers) {
    if (server.enabled === false) continue;
    if (!isHttp(server)) out.push(stdioOf(server));
    else if (server.auth !== 'oauth' && (server.secretHeaders ?? []).length === 0)
      out.push({ type: 'http', name: server.name, url: server.url, headers: headersOf(server) });
  }
  return out;
}

const stdioOf = (server: GlobalMcpStdio): McpServer => ({
  name: server.name,
  command: server.command,
  args: [...server.args],
  env: (server.env ?? []).map(({ name, value }) => ({ name, value })),
});

const headersOf = (server: GlobalMcpHttp): { name: string; value: string }[] =>
  (server.headers ?? []).map(({ name, value }) => ({ name, value }));

/**
 * The enabled servers as ACP `mcpServers`. `lookup(server, header)` answers a secret header's value from
 * the keyring, `null` when none is stored; that server is skipped and named in `skipped`.
 */
export async function resolveGlobalMcp(
  servers: readonly GlobalMcpServer[],
  lookup: (server: string, header: string) => Promise<string | null>,
  /** A token for a server that signs in with the browser; without it such a server is left out. */
  bearer?: (server: string) => Promise<Bearer>,
): Promise<{ readonly servers: McpServer[]; readonly skipped: GlobalMcpSkipped[] }> {
  const out: McpServer[] = [];
  const skipped: GlobalMcpSkipped[] = [];
  for (const server of servers) {
    if (server.enabled === false) continue;
    if (!isHttp(server)) {
      out.push(stdioOf(server));
      continue;
    }
    const headers = headersOf(server);
    if (server.auth === 'oauth') {
      const got = bearer ? await bearer(server.name) : { reason: 'sign-in is not available here' };
      if ('reason' in got) {
        skipped.push({ name: server.name, reason: got.reason });
        continue;
      }
      out.push({
        type: 'http',
        name: server.name,
        url: server.url,
        headers: [...headers, { name: 'Authorization', value: `Bearer ${got.token}` }],
      });
      continue;
    }
    let missing: string | null = null;
    for (const header of server.secretHeaders ?? []) {
      const value = await lookup(server.name, header).catch(() => null);
      if (value === null || value === '') {
        missing = header;
        break;
      }
      headers.push({ name: header, value });
    }
    if (missing !== null) {
      skipped.push({ name: server.name, reason: `no value stored for header ${missing}` });
      continue;
    }
    out.push({ type: 'http', name: server.name, url: server.url, headers });
  }
  return { servers: out, skipped };
}

/** Where a listed server came from. */
export type McpOrigin = 'user' | 'system';

export interface MergedMcp {
  readonly server: GlobalMcpServer;
  /** `system`: brought by a package, not editable here beyond its switch; `user`: the person's own. */
  readonly origin: McpOrigin;
  /** A user entry of the same name replaces a system one; the system version is what a removal restores. */
  readonly shadowsSystem: boolean;
}

/**
 * The system list and the user's, as one: **the user wins**. A whole user entry of the same name replaces
 * the system server; an override only flips its switches. An override naming no system server is ignored,
 * and a package update therefore never touches what the person chose.
 */
export function mergeGlobalMcp(
  system: readonly GlobalMcpServer[],
  user: readonly GlobalMcpEntry[],
): MergedMcp[] {
  const whole = user.filter((entry): entry is GlobalMcpServer => !isOverride(entry));
  const notes = new Map(user.filter(isOverride).map((entry) => [entry.name, entry]));
  const out: MergedMcp[] = [];
  for (const server of system) {
    const own = whole.find((entry) => entry.name === server.name);
    if (own) out.push({ server: own, origin: 'user', shadowsSystem: true });
    else {
      const { enabled, defaultOn } = notes.get(server.name) ?? {};
      out.push({
        server: {
          ...server,
          ...(enabled === undefined ? {} : { enabled }),
          ...(defaultOn === undefined ? {} : { defaultOn }),
        },
        origin: 'system',
        shadowsSystem: false,
      });
    }
  }
  for (const server of whole)
    if (!system.some((entry) => entry.name === server.name))
      out.push({ server, origin: 'user', shadowsSystem: false });
  return out;
}

/** Whether a new session starts with `server`: it is offered at all, and nobody switched its default off. */
export function startsOn(server: GlobalMcpServer): boolean {
  return server.enabled !== false && server.defaultOn !== false;
}

/** The names a new session starts with, for `mcpDefaults`; `always` are Lotsman's own server and its like. */
export function defaultMcpNames(merged: readonly MergedMcp[], always: readonly string[]): string[] {
  return [...merged.filter(({ server }) => startsOn(server)).map(({ server }) => server.name), ...always];
}

/**
 * The user's list with one of a server's two switches set. A server of the person's own keeps its place in
 * the list; one the system brings gets a short note, which goes away once it says what the system says, so
 * a package's own default applies again.
 */
export function withMcpSwitch(
  system: readonly GlobalMcpServer[],
  user: readonly GlobalMcpEntry[],
  name: string,
  change: { readonly enabled?: boolean; readonly defaultOn?: boolean },
): GlobalMcpEntry[] {
  if (user.some((entry) => entry.name === name && !isOverride(entry)))
    return user.map((entry) => (entry.name === name ? { ...entry, ...change } : entry));
  const base = system.find((server) => server.name === name);
  if (!base) return [...user];
  const wanted = { ...user.find((entry) => entry.name === name), ...change };
  const note: GlobalMcpOverride = {
    name,
    ...(wanted.enabled === undefined || wanted.enabled === (base.enabled ?? true)
      ? {}
      : { enabled: wanted.enabled }),
    ...(wanted.defaultOn === undefined || wanted.defaultOn === (base.defaultOn ?? true)
      ? {}
      : { defaultOn: wanted.defaultOn }),
  };
  const rest = user.filter((entry) => entry.name !== name);
  return Object.keys(note).length === 1 ? rest : [...rest, note];
}

/** "Only Lotsman by default": no server of either list is on in new sessions any more. All stay offered. */
export function withOnlyLotsman(
  system: readonly GlobalMcpServer[],
  user: readonly GlobalMcpEntry[],
): GlobalMcpEntry[] {
  return mergeGlobalMcp(system, user)
    .filter(({ server }) => server.defaultOn !== false)
    .reduce<GlobalMcpEntry[]>(
      (list, { server }) => withMcpSwitch(system, list, server.name, { defaultOn: false }),
      [...user],
    );
}

/** `$XDG_CONFIG_DIRS` (default `/etc/xdg`), most important first. */
export function systemConfigDirs(env: Record<string, string | undefined> = process.env): string[] {
  const raw = env['XDG_CONFIG_DIRS'];
  const dirs = (raw === undefined || raw === '' ? '/etc/xdg' : raw)
    .split(':')
    .filter((dir) => dir.startsWith('/'));
  return dirs.length > 0 ? dirs : ['/etc/xdg'];
}

/** The file a package drops: `<dir>/lotsman/mcp-servers.json`, `{ "version": 1, "mcpServers": [...] }`. */
export const SYSTEM_MCP_FILE = 'mcp-servers.json';

/**
 * The servers system packages bring (ADR 0027). Read-only: Lotsman never writes these files, a package
 * owns them. A directory earlier in `XDG_CONFIG_DIRS` wins over a later one for the same name. A file
 * that cannot be read as it should is named in `problems` and skipped whole — never half applied.
 */
export function readSystemMcp(
  read: (path: string) => string | null,
  env: Record<string, string | undefined> = process.env,
): { readonly servers: GlobalMcpServer[]; readonly problems: string[] } {
  const servers: GlobalMcpServer[] = [];
  const problems: string[] = [];
  for (const dir of systemConfigDirs(env)) {
    const path = `${dir.replace(/\/+$/, '')}/lotsman/${SYSTEM_MCP_FILE}`;
    const text = read(path);
    if (text === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      problems.push(`${path}: not valid JSON (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    const list =
      typeof parsed === 'object' && parsed !== null && (parsed as { version?: unknown }).version === 1
        ? parseGlobalMcp((parsed as { mcpServers?: unknown }).mcpServers)
        : 'needs "version": 1';
    if (typeof list === 'string') {
      problems.push(`${path}: ${list}`);
      continue;
    }
    for (const server of list ?? [])
      if (!servers.some((other) => other.name === server.name)) servers.push(server);
  }
  return { servers, problems };
}
