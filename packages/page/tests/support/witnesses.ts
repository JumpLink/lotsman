/** What a page must not reach: a server on this computer and a file with a made-up secret. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SECRET = 'SYNTHETIC-SECRET-TEXT';

export interface Witnesses {
  readonly port: number;
  readonly secretFile: string;
  /** The paths that were asked for, or `connected` for a connection without a request. */
  readonly hits: Set<string>;
  /** `text` with the names of the witnesses filled in. */
  fill(text: string): string;
  close(): void;
}

export async function witnesses(): Promise<Witnesses> {
  const hits = new Set<string>();
  const server = createServer((socket) => {
    hits.add('connected');
    socket.on('error', () => {});
    socket.on('data', (data: Buffer | string) => {
      const path = /^[A-Z]+ (\S+) HTTP/.exec(String(data))?.[1];
      if (path) hits.add(path);
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  // Below the home folder, because that is what must not be there; `/tmp` is another one inside.
  const cache = join(homedir(), '.cache');
  mkdirSync(cache, { recursive: true });
  const folder = mkdtempSync(join(cache, 'lotsman-page-test-'));
  const secretFile = join(folder, 'secret.txt');
  writeFileSync(secretFile, SECRET, { mode: 0o600 });
  return {
    port,
    secretFile,
    hits,
    fill: (text) => text.replaceAll('SECRET_FILE', secretFile).replaceAll('PORT', String(port)),
    close() {
      server.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
