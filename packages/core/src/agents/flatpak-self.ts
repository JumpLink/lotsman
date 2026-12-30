/**
 * This app's own programs, for an agent outside its Flatpak.
 *
 * An agent on the host is told which MCP servers to start, and one that the app ships lies below `/app`, which the
 * host does not have. `serversFor` names it the way that works from there: `flatpak run` of this very app. It is a
 * second instance beside the window, with the same rights and the same folders of the app.
 *
 * **Said only to the agent.** The app's own lists keep the short form, so whoever asks whose server it is sees what the
 * app itself wrote. `insideForm` reads the long form for a person who wrote it into their settings.
 *
 * Measured with Flatpak 1.18.6: the variables of a server reach the second instance through its environment and are on
 * no command line. Without `--die-with-parent` a SIGTERM or SIGKILL leaves the instance running until its stdin ends.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

import type { McpServer } from '@lotsman/acp';

import { currentSandboxFacts, runsOnHost, type SandboxFacts } from './sandbox.ts';
import type { AgentCommand } from './stdio.ts';

/** Which app this is, as `flatpak run` has to be told. */
export interface FlatpakApp {
  readonly id: string;
  readonly branch: string | null;
  /** `null`: an installation with a name of its own; `flatpak run` looks through all of them. */
  readonly installation: 'user' | 'system' | null;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The app from the text of its `/.flatpak-info`, or `null` when that names none. */
export function flatpakApp(info: string, env: Env, home: string): FlatpakApp | null {
  const value = (key: string): string | null => new RegExp(`^${key}=(.+)$`, 'm').exec(info)?.[1] ?? null;
  const id = value('name');
  if (id === null) return null;
  // `<installation>/app/<id>/<arch>/<branch>/<commit>/files`
  const path = value('app-path') ?? '';
  const place = path.slice(0, Math.max(0, path.indexOf(`/app/${id}/`)));
  const data = env['HOST_XDG_DATA_HOME'] || `${home}/.local/share`;
  // The home may be reached through a link, and this is the place without it.
  const isUser =
    place !== '' &&
    (place === env['FLATPAK_USER_DIR'] ||
      place === `${data}/flatpak` ||
      place.endsWith('/.local/share/flatpak'));
  return {
    id,
    branch: value('branch'),
    installation: isUser ? 'user' : place === '/var/lib/flatpak' ? 'system' : null,
  };
}

function ownApp(): FlatpakApp | null {
  try {
    return flatpakApp(readFileSync('/.flatpak-info', 'utf8'), process.env, homedir());
  } catch {
    return null;
  }
}

/** `server` as it is started from outside `app`. One that does not lie in the app is the host's own already. */
export function outsideForm(server: McpServer, app: FlatpakApp): McpServer {
  if (server.type === 'http' || server.type === 'sse' || !server.command.startsWith('/app/')) return server;
  return {
    ...server,
    command: 'flatpak',
    args: [
      'run',
      ...(app.installation === null ? [] : [`--${app.installation}`]),
      ...(app.branch === null ? [] : [`--branch=${app.branch}`]),
      '--die-with-parent',
      `--command=${server.command}`,
      app.id,
      ...server.args,
    ],
  };
}

/** Options that change what is found or when it ends, never what the app may do or which files it has. */
const HARMLESS = /^--(user|system|die-with-parent|branch=[^/]+)$/;

/**
 * What a `flatpak run` of the app `id` starts in there, as command and arguments, or `null` for anything else: another
 * app, a program that is not the app's, or an option that could put something in its place.
 */
export function insideForm(words: readonly string[], id: string): string[] | null {
  const [flatpak, run, ...rest] = words;
  if ((flatpak !== 'flatpak' && flatpak !== '/usr/bin/flatpak') || run !== 'run') return null;
  const at = rest.findIndex((word) => !word.startsWith('-'));
  if (at < 0 || rest[at] !== id) return null;
  const options = rest.slice(0, at);
  const commands = options.filter((word) => word.startsWith('--command='));
  if (commands.length !== 1 || !options.every((word) => word === commands[0] || HARMLESS.test(word)))
    return null;
  const command = commands[0]!.slice('--command='.length);
  // A bare name is looked up in `/app/bin` first.
  const isOurs = /^\/app\/(?!.*\.\.)/.test(command) || /^[^/]+$/.test(command);
  return isOurs ? [command, ...rest.slice(at + 1)] : null;
}

/** `servers` as the agent `command` can start them. The one place where that is decided. */
export function serversFor(
  command: AgentCommand,
  servers: readonly McpServer[],
  facts: SandboxFacts = currentSandboxFacts(),
  app: () => FlatpakApp | null = ownApp,
): McpServer[] {
  const self = runsOnHost(command, facts) ? app() : null;
  return self === null ? [...servers] : servers.map((server) => outsideForm(server, self));
}
