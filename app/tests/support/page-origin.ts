/**
 * The device that keeps a page, as a process of its own: the real session store in a folder, behind a real device node.
 * `test-devices.mts` starts its own bundle again with `LOTSMAN_TEST_ORIGIN` set, which ends up here.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createSessionStore } from '@lotsman/session';

import { gjsMainLoop } from '../../src/core/main.ts';
import { ownSessions } from '../../src/core/own-sessions.ts';
import { nodeIn } from './two-devices.ts';

interface Folders {
  /** The state folder with the paired devices. */
  readonly state: string;
  readonly sessions: string;
}

/** Runs until it is killed or whoever started it is gone. The first line it prints is its port. */
export async function serveOrigin(given: string): Promise<void> {
  const { state, sessions } = JSON.parse(given) as Folders;
  const loop = gjsMainLoop();
  process.stdin.on('end', () => process.exit(0)).resume();
  const { node, refresh } = nodeIn(
    state,
    'Test Desktop',
    undefined,
    ownSessions(createSessionStore(sessions)),
  );
  void node.start().then((port) => {
    console.log(`port ${port}`);
    // What the person changes in the list applies while it runs.
    setInterval(refresh, 50);
  });
  // In GJS nothing else keeps the process alive.
  loop?.run();
}

export interface Origin {
  readonly child: ChildProcess;
  readonly port: number;
}

export async function startOrigin(folders: Folders): Promise<Origin> {
  const bundle = fileURLToPath(import.meta.url);
  const isGjs = 'imports' in globalThis;
  const child = spawn(isGjs ? 'gjs' : process.execPath, isGjs ? ['-m', bundle] : [bundle], {
    env: { ...process.env, LOTSMAN_TEST_ORIGIN: JSON.stringify(folders) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const port = await new Promise<number>((resolve, reject) => {
    let said = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      said += String(chunk);
      const found = /port (\d+)/.exec(said);
      if (found) resolve(Number(found[1]));
    });
    child.on('exit', () => reject(new Error(`the other device ended: ${said}`)));
  });
  return { child, port };
}
