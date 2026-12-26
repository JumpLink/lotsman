#!/usr/bin/env node
/**
 * One state of the window for the website's screenshots, in a throwaway home with invented sessions.
 * Runs until it is killed. `shoot.sh` takes the pictures; how: docs/website.md.
 *
 *   node scripts/site-screenshots/run.mjs <conversation|permission|new-chat|talk> <en|de> <lotsman-app.gjs.mjs>
 */
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAIN, SESSIONS, TURN } from './scenes.mjs';

const [scene, lang, bundle] = process.argv.slice(2);
if (!['conversation', 'permission', 'new-chat', 'talk'].includes(scene) || !SESSIONS[lang] || !bundle) {
  console.error('usage: run.mjs <conversation|permission|new-chat|talk> <en|de> <lotsman-app.gjs.mjs>');
  process.exit(2);
}

const home = join(mkdtempSync(join(tmpdir(), 'lotsman-site-')), 'home');
const bin = join(home, 'bin');
mkdirSync(bin, { recursive: true });
const agent = join(dirname(fileURLToPath(import.meta.url)), 'agent.mjs');
for (const name of ['opencode', 'claude', 'claude-agent-acp', 'pi', 'pi-acp']) {
  writeFileSync(join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${agent}'\n`);
  chmodSync(join(bin, name), 0o755);
}

const now = Date.now();
const shown = scene === 'talk' ? [MAIN[lang], ...SESSIONS[lang]] : SESSIONS[lang];
const sessions = shown.map((session) => {
  const cwd = join(home, session.folder);
  mkdirSync(cwd, { recursive: true });
  const at = new Date(now - session.minutes * 60_000).toISOString();
  const turns = session.turns.map(([kind, text, toolKind], index) =>
    kind === 'tool'
      ? {
          kind,
          at,
          sessionId: session.id,
          toolCallId: `call_${index}`,
          text: `${text} — completed`,
          tool: { kind: toolKind, title: text, status: 'completed' },
        }
      : { kind, at, sessionId: session.id, text, ...(kind === 'user' ? { prompt: true } : {}) },
  );
  return {
    id: session.id,
    agent: session.agent,
    cwd,
    principal: 'local',
    boundTo: null,
    createdAt: at,
    updatedAt: at,
    title: session.title,
    agentTitle: session.title,
    reattach: 'load',
    turns,
    ...(session.parent ? { parent: session.parent } : {}),
  };
});
const data = join(home, '.local/share/lotsman');
mkdirSync(data, { recursive: true });
writeFileSync(join(data, 'sessions.json'), JSON.stringify({ version: 1, sessions }));
if (scene === 'talk') {
  const state = join(home, '.local/state/lotsman');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const pin = { version: 1, sessions: { default: MAIN[lang].id } };
  writeFileSync(join(state, 'main-session.json'), JSON.stringify(pin));
}

const scenes = {
  conversation: { LOTSMAN_APP_SESSION: 'ses_site_recipes' },
  permission: {
    LOTSMAN_APP_SESSION: 'ses_site_choir',
    LOTSMAN_APP_THINKING: '1',
    LOTSMAN_APP_PROMPT: TURN[lang].prompt,
  },
  // Fakes for the microphone and the voice, so that the page is as after setting up speaking. Nothing is heard or said.
  talk: { LOTSMAN_APP_SESSION: MAIN[lang].id, LOTSMAN_APP_DICTATION: '1', LOTSMAN_APP_SPEECH: '1' },
  'new-chat': { LOTSMAN_APP_NEW_CHAT: '1', LOTSMAN_APP_CWD: sessions[0].cwd },
};
// Times in the pictures are in the afternoon, whenever they are taken. `Etc/GMT+5` is five hours behind UTC.
const behind = Math.max(-14, Math.min(12, new Date().getUTCHours() - 15));
// Only what the window needs is passed on, so nothing of the person's own setup reaches the picture.
const keep = [
  'WAYLAND_DISPLAY',
  'GDK_BACKEND',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'ADW_DEBUG_COLOR_SCHEME',
  'GSETTINGS_BACKEND',
  'GIO_USE_VFS',
  'GTK_A11Y',
  'LD_LIBRARY_PATH',
  'GI_TYPELIB_PATH',
];
// To a file: a program the window started must not hold the caller's pipe open.
const log = openSync(join(home, 'window.log'), 'w');
const child = spawn('gjs', ['-m', resolve(bundle)], {
  cwd: home,
  stdio: ['ignore', log, log],
  env: {
    ...Object.fromEntries(keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
    HOME: home,
    SHELL: '/bin/sh',
    PATH: `${bin}:/usr/bin:/bin`,
    LANG: lang === 'de' ? 'de_DE.UTF-8' : 'en_US.UTF-8',
    LANGUAGE: lang,
    TZ: `Etc/GMT${behind < 0 ? '' : '+'}${behind}`,
    SITE_LANG: lang,
    // No beacon: a picture must not reach the person's paired devices.
    LOTSMAN_DEVICES: '0',
    ...scenes[scene],
  },
});
child.on('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
