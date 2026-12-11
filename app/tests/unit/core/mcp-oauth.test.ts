/** Browser sign-in to an MCP server (ADR 0027 point 7): discovery, PKCE, the redirect checks, renewal. */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { parseGlobalMcp, resolveGlobalMcp } from '../../../src/core/global-mcp.ts';
import {
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_PORTS,
  detectAuth,
  discover,
  freshBearer,
  oauthLogin,
  oauthLogout,
  oauthRedirectUri,
  type Callback,
  type Loopback,
  type OAuthFetch,
  type OAuthTokens,
  type TokenStore,
} from '../../../src/core/mcp-oauth.ts';

const MCP = 'https://mcp.example.test/v1/mcp';
const ISSUER = 'https://auth.example.test';

const RESOURCE = {
  resource: MCP,
  authorization_servers: [ISSUER],
  scopes_supported: ['read', 'write'],
};
const META = {
  issuer: ISSUER,
  authorization_endpoint: 'https://app.example.test/authorize',
  token_endpoint: `${ISSUER}/token`,
  revocation_endpoint: `${ISSUER}/revoke`,
  code_challenge_methods_supported: ['S256'],
  client_id_metadata_document_supported: true,
  authorization_response_iss_parameter_supported: true,
};

interface Seen {
  url: string;
  body: string;
}

/** A fake server: the routes answer JSON, a missing route is a 404, `token` answers the token endpoint. */
function fakeFetch(options: {
  meta?: Record<string, unknown>;
  token?: (form: URLSearchParams) => { status: number; body: unknown };
  probe?: number;
}): { fetch: OAuthFetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    seen.push({ url, body });
    if (url === MCP)
      return reply(
        options.probe ?? 401,
        {},
        {
          'www-authenticate': `Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource"`,
        },
      );
    if (url.startsWith('https://mcp.example.test/.well-known/oauth-protected-resource'))
      return reply(200, RESOURCE);
    if (url.startsWith(`${ISSUER}/.well-known/oauth-authorization-server`))
      return reply(200, options.meta ?? META);
    if (url === `${ISSUER}/token`) {
      const out = options.token?.(new URLSearchParams(body)) ?? { status: 400, body: { error: 'nope' } };
      return reply(out.status, out.body);
    }
    if (url === `${ISSUER}/revoke`) return reply(200, {});
    return reply(404, {});
  };
  return { fetch: fn as OAuthFetch, seen };
}

function memoryStore(initial: OAuthTokens | null = null): TokenStore & { held: () => OAuthTokens | null } {
  let held = initial;
  return {
    load: async () => held,
    save: async (_server, tokens) => {
      held = tokens;
    },
    clear: async () => {
      held = null;
    },
    held: () => held,
  };
}

/** A loopback that "redirects" as soon as the browser is opened, with what the test dictates. */
function fakeBrowser(answer: (authorizeUrl: URL) => Callback | Error) {
  let resolve!: (value: Callback) => void;
  let reject!: (reason: Error) => void;
  const result = new Promise<Callback>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const opened: URL[] = [];
  let closed = false;
  const loopback: Loopback = {
    redirectUri: oauthRedirectUri(OAUTH_REDIRECT_PORTS[0]!),
    result,
    close: () => {
      closed = true;
    },
  };
  return {
    listen: async () => loopback,
    open: (url: string) => {
      const parsed = new URL(url);
      opened.push(parsed);
      const got = answer(parsed);
      if (got instanceof Error) reject(got);
      else resolve(got);
    },
    opened,
    closed: () => closed,
  };
}

const sha256url = (text: string) =>
  createHash('sha256')
    .update(text)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const TOKENS: OAuthTokens = {
  accessToken: 'ACCESS-OLD',
  refreshToken: 'REFRESH-1',
  expiresAt: 1_000_000,
  tokenEndpoint: `${ISSUER}/token`,
  revocationEndpoint: `${ISSUER}/revoke`,
  clientId: OAUTH_CLIENT_ID,
  resource: MCP,
};

export default async () => {
  await describe('MCP browser sign-in: discovery', async () => {
    await it('finds the authorization server through the 401 hint and the metadata', async () => {
      const { fetch } = fakeFetch({});
      const found = await discover(MCP, fetch);
      expect(found.tokenEndpoint).toBe(`${ISSUER}/token`);
      expect(found.clientIdMetadata).toBe(true);
      expect(found.issParameter).toBe(true);
      expect(found.resource).toBe(MCP);
      expect(found.scope).toBe('read write');
    });

    await it('refuses a server without PKCE, an endpoint that is not https, and one that asks for no login', async () => {
      await expect(
        discover(MCP, fakeFetch({ meta: { ...META, code_challenge_methods_supported: ['plain'] } }).fetch),
      ).rejects.toThrow();
      await expect(
        discover(
          MCP,
          fakeFetch({ meta: { ...META, token_endpoint: 'http://auth.example.test/token' } }).fetch,
        ),
      ).rejects.toThrow();
      await expect(discover(MCP, fakeFetch({ probe: 200 }).fetch)).rejects.toThrow();
      await expect(discover('http://mcp.example.test/mcp', fakeFetch({}).fetch)).rejects.toThrow();
    });

    await it('refuses a server that offers neither a client document nor registration', async () => {
      const meta = { ...META, client_id_metadata_document_supported: false };
      await expect(discover(MCP, fakeFetch({ meta }).fetch)).rejects.toThrow();
    });
  });

  await describe('MCP browser sign-in: detecting what a server wants', async () => {
    await it('oauth for a 401 with metadata, none for an open server, key for a bare 401, unreachable otherwise', async () => {
      expect(await detectAuth(MCP, fakeFetch({}).fetch)).toBe('oauth');
      expect(await detectAuth(MCP, fakeFetch({ probe: 200 }).fetch)).toBe('none');
      const bare: OAuthFetch = (async (input: string | URL | Request) =>
        new Response('{}', { status: String(input) === MCP ? 401 : 404 })) as OAuthFetch;
      expect(await detectAuth(MCP, bare)).toBe('key');
      const down: OAuthFetch = (async () => {
        throw new Error('offline');
      }) as OAuthFetch;
      expect(await detectAuth(MCP, down)).toBe('unreachable');
      expect(await detectAuth('http://mcp.example.test/x', fakeFetch({}).fetch)).toBe('unreachable');
    });
  });

  await describe('MCP browser sign-in: the flow', async () => {
    await it('runs code + PKCE, sends the verifier that matches the challenge, and stores the tokens', async () => {
      const browser = fakeBrowser(() => ({
        code: 'CODE-1',
        iss: ISSUER,
      }));
      const { fetch, seen } = fakeFetch({
        token: () => ({
          status: 200,
          body: { access_token: 'ACCESS-1', refresh_token: 'REFRESH-1', expires_in: 3600 },
        }),
      });
      const store = memoryStore();
      await oauthLogin('voice', MCP, {
        store,
        listen: browser.listen,
        open: browser.open,
        fetch,
        now: () => 5000,
      });
      const url = browser.opened[0]!;
      expect(url.searchParams.get('client_id')).toBe(OAUTH_CLIENT_ID);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('resource')).toBe(MCP);
      expect(url.searchParams.get('redirect_uri')).toBe(oauthRedirectUri(OAUTH_REDIRECT_PORTS[0]!));
      const form = new URLSearchParams(seen.find((s) => s.url === `${ISSUER}/token`)!.body);
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('code')).toBe('CODE-1');
      expect(sha256url(form.get('code_verifier')!)).toBe(url.searchParams.get('code_challenge'));
      expect(store.held()?.accessToken).toBe('ACCESS-1');
      expect(store.held()?.expiresAt).toBe(5000 + 3600 * 1000);
      expect(browser.closed()).toBe(true);
    });

    await it('stores nothing when the answer comes from another issuer, lacks one, or the server says no', async () => {
      const ok = fakeFetch({ token: () => ({ status: 200, body: { access_token: 'A' } }) }).fetch;
      for (const answer of [{ code: 'C', iss: 'https://evil.example.test' }, { code: 'C' }] as Callback[]) {
        const browser = fakeBrowser(() => answer);
        const store = memoryStore();
        await expect(
          oauthLogin('voice', MCP, { store, listen: browser.listen, open: browser.open, fetch: ok }),
        ).rejects.toThrow();
        expect(store.held()).toBe(null);
        expect(browser.closed()).toBe(true);
      }
      const denied = fakeBrowser(() => new Error('the server did not sign you in (access_denied)'));
      const store = memoryStore();
      await expect(
        oauthLogin('voice', MCP, { store, listen: denied.listen, open: denied.open, fetch: ok }),
      ).rejects.toThrow();
      expect(store.held()).toBe(null);
    });

    await it('keeps a token or code out of the error when the token endpoint refuses', async () => {
      const browser = fakeBrowser(() => ({ code: 'SECRET-CODE-9', iss: ISSUER }));
      const { fetch } = fakeFetch({
        token: () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'SECRET-CODE-9' } }),
      });
      let message = '';
      try {
        await oauthLogin('voice', MCP, {
          store: memoryStore(),
          listen: browser.listen,
          open: browser.open,
          fetch,
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message.includes('invalid_grant')).toBe(true);
      expect(message.includes('SECRET-CODE-9')).toBe(false);
    });

    await it('signs out: revokes at the server and deletes the tokens', async () => {
      const { fetch, seen } = fakeFetch({});
      const store = memoryStore(TOKENS);
      await oauthLogout('voice', store, fetch);
      expect(seen.some((s) => s.url === `${ISSUER}/revoke` && s.body.includes('REFRESH-1'))).toBe(true);
      expect(store.held()).toBe(null);
    });
  });

  await describe('MCP browser sign-in: renewal and use', async () => {
    await it('hands out a valid token as it is, renews an expiring one, keeps the refresh token if not rotated', async () => {
      const { fetch, seen } = fakeFetch({
        token: () => ({ status: 200, body: { access_token: 'ACCESS-NEW', expires_in: 60 } }),
      });
      const fresh = memoryStore({ ...TOKENS, expiresAt: 10_000_000 });
      expect(await freshBearer(fresh, 'voice', 1000, fetch)).toStrictEqual({
        token: 'ACCESS-OLD',
        expiresAt: 10_000_000,
      });
      expect(seen.length).toBe(0);
      const old = memoryStore(TOKENS);
      const got = await freshBearer(old, 'voice', 999_999, fetch);
      expect('token' in got && got.token).toBe('ACCESS-NEW');
      expect(old.held()?.refreshToken).toBe('REFRESH-1');
    });

    await it('answers a reason, not a throw, when there is no sign-in or renewing fails', async () => {
      expect('reason' in (await freshBearer(memoryStore(), 'voice'))).toBe(true);
      const { fetch } = fakeFetch({});
      const bad = await freshBearer(memoryStore(TOKENS), 'voice', 999_999, fetch);
      expect('reason' in bad).toBe(true);
      expect(JSON.stringify(bad).includes('REFRESH-1')).toBe(false);
    });

    await it('a signed-in server gets a Bearer header; without a token it is left out, never sent bare', async () => {
      const server = { name: 'voice', url: MCP, auth: 'oauth' as const };
      const lookup = async () => null;
      const ok = await resolveGlobalMcp([server], lookup, async () => ({ token: 'T-1' }));
      expect(ok.servers).toStrictEqual([
        { type: 'http', name: 'voice', url: MCP, headers: [{ name: 'Authorization', value: 'Bearer T-1' }] },
      ]);
      const none = await resolveGlobalMcp([server], lookup, async () => ({ reason: 'not signed in' }));
      expect(none.servers).toStrictEqual([]);
      expect(none.skipped).toStrictEqual([{ name: 'voice', reason: 'not signed in' }]);
      expect((await resolveGlobalMcp([server], lookup)).servers).toStrictEqual([]);
    });

    await it('settings accept auth "oauth" for a URL server only, and not together with a key', async () => {
      expect(parseGlobalMcp([{ name: 'v', url: MCP, auth: 'oauth' }])).toStrictEqual([
        { name: 'v', url: MCP, auth: 'oauth' },
      ]);
      expect(typeof parseGlobalMcp([{ name: 'v', url: MCP, auth: 'basic' }])).toBe('string');
      expect(
        typeof parseGlobalMcp([{ name: 'v', url: MCP, auth: 'oauth', secretHeaders: ['xi-api-key'] }]),
      ).toBe('string');
      expect(typeof parseGlobalMcp([{ name: 'v', command: 'x', args: [], auth: 'oauth' }])).toBe('string');
    });
  });

  await describe('the published client document', async () => {
    await it('names itself as the client ID and lists exactly the loopback redirects the flow uses', async () => {
      const file = ['data', '../data', '../../data']
        .map((d) => join(process.cwd(), d, 'oauth-client.json'))
        .find(existsSync);
      expect(file === undefined).toBe(false);
      const doc = JSON.parse(readFileSync(file!, 'utf8')) as Record<string, unknown>;
      expect(doc['client_id']).toBe(OAUTH_CLIENT_ID);
      expect(doc['redirect_uris']).toStrictEqual(OAUTH_REDIRECT_PORTS.map(oauthRedirectUri));
      expect(doc['token_endpoint_auth_method']).toBe('none');
    });
  });
};
