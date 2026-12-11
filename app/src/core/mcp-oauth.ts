/**
 * Signing in to a remote MCP server with the browser (ADR 0027 point 7): the OAuth 2.1 flow the MCP
 * authorization spec describes, for servers that want a login instead of a key.
 *
 * **Lotsman is the client, not the agent.** A global server is handed to every agent as a plain HTTP
 * server with an `Authorization: Bearer` header; no agent has to know OAuth. So Lotsman signs the person
 * in once, keeps the tokens in the keyring (never in a file), and renews them when a chat opens.
 *
 * What it does: finds the authorization server (RFC 9728 → RFC 8414), identifies itself with a **client ID
 * metadata document** (`data/oauth-client.json`, published at `OAUTH_CLIENT_ID`) or, for a server that
 * offers it instead, dynamic registration (RFC 7591), then runs authorization code + PKCE (S256) with a
 * loopback redirect, `state`, the RFC 9207 `iss` check and the RFC 8707 `resource` parameter.
 *
 * Pure: no `gi://`, no sockets. The caller passes `fetch`, the loopback listener and the browser opener.
 */

import { createHash, randomBytes } from 'node:crypto';

/** Where Lotsman's client metadata document lives (`data/oauth-client.json`, served by GitHub Pages). */
export const OAUTH_CLIENT_ID = 'https://jumplink.github.io/lotsman/oauth/client.json';

/** The loopback ports the document lists as redirect URIs, tried in order. */
export const OAUTH_REDIRECT_PORTS: readonly number[] = [47831, 47832, 47833, 47834, 47835];

export const oauthRedirectUri = (port: number): string => `http://127.0.0.1:${port}/callback`;

/** Renew this long before the token runs out. */
const SKEW_MS = 120_000;

export interface OAuthTokens {
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** Epoch milliseconds; absent when the server named no lifetime. */
  readonly expiresAt?: number;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string;
  readonly clientId: string;
  readonly resource: string;
}

export interface OAuthServer {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint?: string;
  readonly registrationEndpoint?: string;
  readonly clientIdMetadata: boolean;
  readonly issParameter: boolean;
  /** The protected resource's identifier, sent as `resource`. */
  readonly resource: string;
  readonly scope?: string;
}

export type OAuthFetch = typeof fetch;

/** `https`, or `http` to a loopback host; anything else would send a code or a token in the clear. */
function secureUrl(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`${what} is missing`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${what} is not a URL`);
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw new Error(`${what} must be https`);
  if (url.username || url.password) throw new Error(`${what} must not carry credentials`);
  return value;
}

async function json(f: OAuthFetch, url: string, init?: RequestInit): Promise<Record<string, unknown> | null> {
  try {
    const response = await f(url, init);
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The well-known URLs of a document that lives next to `base` (RFC 8414 §3.1: the suffix goes between host and path). */
function wellKnown(base: string, suffix: string): string[] {
  const url = new URL(base);
  const path = url.pathname.replace(/\/+$/, '');
  const root = `${url.origin}/.well-known/${suffix}`;
  return path === '' ? [root] : [`${root}${path}`, root];
}

export type DetectedAuth = 'none' | 'oauth' | 'key' | 'unreachable';

/**
 * What a remote server wants, found by asking it once: an answer without a login is `none`; a 401 that
 * points at OAuth metadata (the `resource_metadata` hint or the well-known document) is `oauth`; any other
 * 401/403 is `key` (which header carries it cannot be known, the person names it). Never throws.
 */
export async function detectAuth(resourceUrl: string, f: OAuthFetch = fetch): Promise<DetectedAuth> {
  try {
    secureUrl(resourceUrl, 'the server address');
    const probe = await f(resourceUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'lotsman', version: '0' },
        },
      }),
    });
    if (probe.status !== 401 && probe.status !== 403)
      return probe.status < 500 && probe.ok ? 'none' : 'unreachable';
    const hint = /resource_metadata="([^"]+)"/.exec(probe.headers.get('www-authenticate') ?? '')?.[1];
    for (const candidate of [
      ...(hint ? [hint] : []),
      ...wellKnown(resourceUrl, 'oauth-protected-resource'),
    ]) {
      try {
        secureUrl(candidate, 'the resource metadata address');
      } catch {
        continue;
      }
      const meta = await json(f, candidate);
      if (Array.isArray(meta?.['authorization_servers']) && meta['authorization_servers'].length > 0)
        return 'oauth';
    }
    return 'key';
  } catch {
    return 'unreachable';
  }
}

/**
 * Find how to sign in to `resourceUrl`. Throws a sentence for a server this flow cannot serve (no PKCE,
 * no way to identify the client, an endpoint that is not https).
 */
export async function discover(resourceUrl: string, f: OAuthFetch = fetch): Promise<OAuthServer> {
  secureUrl(resourceUrl, 'the server address');
  // The 401 names where its metadata is; some servers answer only there.
  let hint: string | undefined;
  let scopeHint: string | undefined;
  try {
    const probe = await f(resourceUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'lotsman', version: '0' },
        },
      }),
    });
    const challenge = probe.headers.get('www-authenticate') ?? '';
    hint = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    scopeHint = /scope="([^"]+)"/.exec(challenge)?.[1];
    if (probe.status !== 401 && probe.status !== 403)
      throw new Error('the server did not ask for a sign-in; try it without one');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('the server did not')) throw error;
    throw new Error(
      `the server cannot be reached (${error instanceof Error ? error.message : String(error)})`,
    );
  }

  let resource: Record<string, unknown> | null = null;
  for (const candidate of [...(hint ? [hint] : []), ...wellKnown(resourceUrl, 'oauth-protected-resource')]) {
    try {
      secureUrl(candidate, 'the resource metadata address');
    } catch {
      continue;
    }
    resource = await json(f, candidate);
    if (resource) break;
  }
  const issuers = resource?.['authorization_servers'];
  const issuer = Array.isArray(issuers) ? text(issuers[0]) : undefined;
  if (!resource || !issuer) throw new Error('the server does not say where to sign in');
  secureUrl(issuer, 'the authorization server');

  let meta: Record<string, unknown> | null = null;
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, '');
  for (const candidate of [
    ...wellKnown(issuer, 'oauth-authorization-server'),
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`,
  ]) {
    meta = await json(f, candidate);
    if (meta) break;
  }
  if (!meta) throw new Error('the authorization server publishes no metadata');
  const methods = meta['code_challenge_methods_supported'];
  if (!Array.isArray(methods) || !methods.includes('S256'))
    throw new Error('the authorization server does not support PKCE (S256)');
  const scopes = resource['scopes_supported'];
  const registration = text(meta['registration_endpoint']);
  const identified = meta['client_id_metadata_document_supported'] === true;
  if (!identified && !registration)
    throw new Error('the authorization server offers neither a client metadata document nor registration');
  const revocation = text(meta['revocation_endpoint']);
  const scope =
    scopeHint ?? (Array.isArray(scopes) ? scopes.filter((s) => typeof s === 'string').join(' ') : '');
  return {
    issuer: text(meta['issuer']) ?? issuer,
    authorizationEndpoint: secureUrl(meta['authorization_endpoint'], 'the authorization endpoint'),
    tokenEndpoint: secureUrl(meta['token_endpoint'], 'the token endpoint'),
    ...(revocation ? { revocationEndpoint: secureUrl(revocation, 'the revocation endpoint') } : {}),
    ...(registration ? { registrationEndpoint: secureUrl(registration, 'the registration endpoint') } : {}),
    clientIdMetadata: identified,
    issParameter: meta['authorization_response_iss_parameter_supported'] === true,
    resource: text(resource['resource']) ?? resourceUrl,
    ...(scope ? { scope } : {}),
  };
}

const base64url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function pkce(): { readonly verifier: string; readonly challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
}

export const newState = (): string => base64url(randomBytes(24));

export function authorizationUrl(
  server: OAuthServer,
  params: { clientId: string; redirectUri: string; challenge: string; state: string },
): string {
  const url = new URL(server.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('code_challenge', params.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  url.searchParams.set('resource', server.resource);
  if (server.scope) url.searchParams.set('scope', server.scope);
  return url.toString();
}

/** Dynamic registration (RFC 7591), for a server that has no client metadata documents. */
async function register(server: OAuthServer, f: OAuthFetch): Promise<string> {
  const response = await f(server.registrationEndpoint!, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Lotsman',
      redirect_uris: OAUTH_REDIRECT_PORTS.map(oauthRedirectUri),
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const id = text(body?.['client_id']);
  if (!response.ok || !id) throw new Error('the server refused to register Lotsman');
  return id;
}

async function tokenRequest(
  endpoint: string,
  form: Record<string, string>,
  f: OAuthFetch,
): Promise<{ access: string; refresh?: string; expiresIn?: number }> {
  const response = await f(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const access = text(body?.['access_token']);
  if (!response.ok || !access) {
    // The server's error code only: a body can echo the code or a token we sent.
    const code = text(body?.['error']);
    throw new Error(`the server refused the sign-in${code ? ` (${code.slice(0, 60)})` : ''}`);
  }
  const refresh = text(body?.['refresh_token']);
  const life = body?.['expires_in'];
  return {
    access,
    ...(refresh ? { refresh } : {}),
    ...(typeof life === 'number' && life > 0 ? { expiresIn: life } : {}),
  };
}

export async function exchangeCode(
  server: OAuthServer,
  clientId: string,
  params: { code: string; verifier: string; redirectUri: string },
  now: number,
  f: OAuthFetch = fetch,
): Promise<OAuthTokens> {
  const got = await tokenRequest(
    server.tokenEndpoint,
    {
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: clientId,
      code_verifier: params.verifier,
      resource: server.resource,
    },
    f,
  );
  return {
    accessToken: got.access,
    ...(got.refresh ? { refreshToken: got.refresh } : {}),
    ...(got.expiresIn ? { expiresAt: now + got.expiresIn * 1000 } : {}),
    tokenEndpoint: server.tokenEndpoint,
    ...(server.revocationEndpoint ? { revocationEndpoint: server.revocationEndpoint } : {}),
    clientId,
    resource: server.resource,
  };
}

export async function refreshTokens(
  tokens: OAuthTokens,
  now: number,
  f: OAuthFetch = fetch,
): Promise<OAuthTokens> {
  if (!tokens.refreshToken) throw new Error('the sign-in has expired');
  const got = await tokenRequest(
    tokens.tokenEndpoint,
    {
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
      client_id: tokens.clientId,
      resource: tokens.resource,
    },
    f,
  );
  const { expiresAt: _old, ...rest } = tokens;
  return {
    ...rest,
    accessToken: got.access,
    // A server that rotates sends a new one; one that does not keeps the old.
    refreshToken: got.refresh ?? tokens.refreshToken,
    ...(got.expiresIn ? { expiresAt: now + got.expiresIn * 1000 } : {}),
  };
}

export function parseTokens(raw: string | null): OAuthTokens | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const access = text(v['accessToken']);
    const endpoint = text(v['tokenEndpoint']);
    const clientId = text(v['clientId']);
    const resource = text(v['resource']);
    if (!access || !endpoint || !clientId || !resource) return null;
    const refresh = text(v['refreshToken']);
    const revoke = text(v['revocationEndpoint']);
    return {
      accessToken: access,
      ...(refresh ? { refreshToken: refresh } : {}),
      ...(typeof v['expiresAt'] === 'number' ? { expiresAt: v['expiresAt'] } : {}),
      tokenEndpoint: endpoint,
      ...(revoke ? { revocationEndpoint: revoke } : {}),
      clientId,
      resource,
    };
  } catch {
    return null;
  }
}

/** Where one server's tokens are kept: the keyring, in the app. */
export interface TokenStore {
  load(server: string): Promise<OAuthTokens | null>;
  save(server: string, tokens: OAuthTokens): Promise<void>;
  clear(server: string): Promise<void>;
}

/** The keyring entry's header attribute for a server's tokens. */
export const OAUTH_SLOT = 'oauth';

export function tokenStoreOver(secrets: {
  lookup(server: string, header: string): Promise<string | null>;
  store(server: string, header: string, value: string): Promise<void>;
  clear(server: string, header: string): Promise<void>;
}): TokenStore {
  return {
    load: async (server) => parseTokens(await secrets.lookup(server, OAUTH_SLOT)),
    save: (server, tokens) => secrets.store(server, OAUTH_SLOT, JSON.stringify(tokens)),
    clear: (server) => secrets.clear(server, OAUTH_SLOT),
  };
}

export type Bearer = { readonly token: string; readonly expiresAt?: number } | { readonly reason: string };

/**
 * A token good for a request now: the stored one, or a renewed one (and stored again). A reason, never a
 * throw, when there is none — the server is then left out rather than sent without it.
 */
export async function freshBearer(
  store: TokenStore,
  server: string,
  now: number = Date.now(),
  f: OAuthFetch = fetch,
): Promise<Bearer> {
  let tokens: OAuthTokens | null;
  try {
    tokens = await store.load(server);
  } catch {
    return { reason: 'the keyring cannot be read' };
  }
  if (!tokens) return { reason: 'not signed in' };
  if (tokens.expiresAt === undefined || tokens.expiresAt - now > SKEW_MS)
    return { token: tokens.accessToken, ...(tokens.expiresAt ? { expiresAt: tokens.expiresAt } : {}) };
  try {
    const renewed = await refreshTokens(tokens, now, f);
    await store.save(server, renewed);
    return { token: renewed.accessToken, ...(renewed.expiresAt ? { expiresAt: renewed.expiresAt } : {}) };
  } catch (error) {
    return { reason: `sign in again (${error instanceof Error ? error.message : String(error)})` };
  }
}

/** What the loopback hands back: only a request that carried the right `state`. */
export interface Callback {
  readonly code: string;
  readonly iss?: string;
}

export interface Loopback {
  readonly redirectUri: string;
  /** Settles once with the redirect, rejects on an `error` from the server, a timeout, or `close()`. */
  readonly result: Promise<Callback>;
  close(): void;
}

export interface LoginDeps {
  readonly store: TokenStore;
  /** Bind the first free port of `ports`; only a request with this `state` may answer `result`. */
  listen(ports: readonly number[], state: string): Promise<Loopback>;
  /** Open the system browser. */
  open(url: string): void;
  readonly fetch?: OAuthFetch;
  readonly now?: () => number;
}

/** Sign in to `url` and keep the tokens for `server`. Rejects with a sentence; nothing is stored then. */
export async function oauthLogin(server: string, url: string, deps: LoginDeps): Promise<void> {
  const f = deps.fetch ?? fetch;
  const found = await discover(url, f);
  const { verifier, challenge } = pkce();
  const state = newState();
  const loopback = await deps.listen(OAUTH_REDIRECT_PORTS, state);
  try {
    const clientId = found.clientIdMetadata ? OAUTH_CLIENT_ID : await register(found, f);
    // Attach before the browser opens: a fast redirect must not find nobody waiting.
    const waiting = loopback.result;
    deps.open(authorizationUrl(found, { clientId, redirectUri: loopback.redirectUri, challenge, state }));
    const back = await waiting;
    if (back.iss !== undefined && back.iss !== found.issuer)
      throw new Error('the answer came from a different server than the one asked');
    if (found.issParameter && back.iss === undefined)
      throw new Error('the answer does not say which server it came from');
    const tokens = await exchangeCode(
      found,
      clientId,
      { code: back.code, verifier, redirectUri: loopback.redirectUri },
      (deps.now ?? Date.now)(),
      f,
    );
    await deps.store.save(server, tokens);
  } finally {
    loopback.close();
  }
}

/** Forget a sign-in: ask the server to revoke it (best effort), then delete the tokens. */
export async function oauthLogout(server: string, store: TokenStore, f: OAuthFetch = fetch): Promise<void> {
  const tokens = await store.load(server).catch(() => null);
  const token = tokens?.refreshToken ?? tokens?.accessToken;
  if (tokens?.revocationEndpoint && token) {
    await f(tokens.revocationEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token, client_id: tokens.clientId }).toString(),
    }).catch(() => undefined);
  }
  await store.clear(server);
}
