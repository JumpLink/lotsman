/**
 * The window's half of a browser sign-in (ADR 0027 point 7): a loopback listener for the redirect and the
 * system browser. The flow itself is `core/mcp-oauth.ts`.
 *
 * The listener binds `127.0.0.1` only, answers only `GET /callback` **with the expected `state`**, and
 * shows a fixed page: nothing from the request is echoed back. Anything else gets a 400 and does not
 * end the wait, so a stray request on the port cannot cancel a sign-in.
 */

import Gio from '@girs/gio-2.0';

import { oauthRedirectUri, type Loopback } from '../../core/mcp-oauth.ts';
import { _ } from '../../i18n.ts';

/** A person who closed the tab gives up after this long. */
const LOGIN_TIMEOUT_MS = 5 * 60_000;

const page = (message: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Lotsman</title><body style="font-family:sans-serif;margin:4rem auto;max-width:28rem"><h1>Lotsman</h1><p>${message}</p></body>`;

export async function listenForCallback(ports: readonly number[], state: string): Promise<Loopback> {
  // Loaded here, not at the top: under GJS `node:http` pulls in Soup, which a test run never needs.
  const { createServer } = await import('node:http');
  let settle!: { resolve: (value: { code: string; iss?: string }) => void; reject: (reason: Error) => void };
  const result = new Promise<{ code: string; iss?: string }>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // Never an unhandled rejection when the caller stopped waiting.
  result.catch(() => undefined);

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const fail = (status: number) => {
      response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(_('This address is only for signing in to Lotsman.')));
    };
    if (request.method !== 'GET' || url.pathname !== '/callback' || url.searchParams.get('state') !== state)
      return fail(400);
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (error || !code) {
      response.end(
        page(_('The sign-in was not completed. You can close this tab and try again in Lotsman.')),
      );
      settle.reject(new Error(`the server did not sign you in${error ? ` (${error.slice(0, 60)})` : ''}`));
      return;
    }
    response.end(page(_('You are signed in. You can close this tab and go back to Lotsman.')));
    const iss = url.searchParams.get('iss');
    settle.resolve({ code, ...(iss ? { iss } : {}) });
  });

  let bound = 0;
  for (const port of ports) {
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (ok) {
      bound = port;
      break;
    }
  }
  if (bound === 0) throw new Error('no free port for the sign-in; close what uses ports 47831–47835');

  const timer = setTimeout(() => settle.reject(new Error('the sign-in took too long')), LOGIN_TIMEOUT_MS);
  return {
    redirectUri: oauthRedirectUri(bound),
    result,
    close: () => {
      clearTimeout(timer);
      settle.reject(new Error('the sign-in was cancelled'));
      server.close();
    },
  };
}

export function openInBrowser(url: string): void {
  Gio.AppInfo.launch_default_for_uri(url, null);
}
