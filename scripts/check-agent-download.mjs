#!/usr/bin/env node
// Does the opencode that the button "Download and Start" fetches run on this system? The pinned download, through the
// same code as in Lotsman (size, sha256, unpacking), and then its first answer over ACP. No login, no message.
//
//   node scripts/check-agent-download.mjs
//
// For macOS and Windows, where no build of ours brings one along (.github/workflows/agent-downloads.yml). It needs
// only Node: nothing of the toolchain is installed there. On Linux scripts/check-shipped-agent does more.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { agentDownload, installAgent } from '../packages/core/src/agents/install.ts';

const ANSWER_MS = 90_000;
const home = mkdtempSync(join(tmpdir(), 'lotsman-download-'));

/** The first line `opencode acp` answers with. */
function firstAnswer(program, agent) {
  const dirs = Object.fromEntries(
    ['DATA', 'CONFIG', 'STATE', 'CACHE'].map((name) => [`XDG_${name}_HOME`, join(home, name.toLowerCase())]),
  );
  const child = spawn(program, [...agent.command], {
    cwd: home,
    env: { ...process.env, ...agent.env, ...dirs, HOME: home, USERPROFILE: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const gone = new Promise((resolve) => child.once('close', resolve));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${ANSWER_MS / 1000} s`)), ANSWER_MS);
    let text = '';
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`it ended with ${code} before it answered`)));
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (!text.includes('\n')) return;
      clearTimeout(timer);
      resolve(JSON.parse(text.slice(0, text.indexOf('\n'))));
    });
    const params = {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    };
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params })}\n`);
  }).finally(async () => {
    child.kill();
    await gone;
  });
}

try {
  const data = join(home, 'lotsman');
  mkdirSync(data);
  const download = agentDownload(data);
  if (download === null) throw new Error(`no pinned download for ${process.platform}/${process.arch}`);
  const { agent, bytes, from } = download;
  console.log(
    `${agent.title} ${agent.version} for ${process.platform}/${process.arch}: ${bytes} bytes from ${from}`,
  );
  const program = await installAgent(agent, data);
  if (agentDownload(data) !== null) throw new Error('it is installed, and still offered');
  const { result, error } = await firstAnswer(program, agent);
  if (!result?.agentCapabilities)
    throw new Error(`not an answer to initialize: ${JSON.stringify(error ?? result)}`);
  console.log(`it answers: ${JSON.stringify(result.agentInfo)}`);
} finally {
  // Windows lets go of a program a moment after it ended.
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
