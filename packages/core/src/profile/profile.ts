/**
 * The profile — lotsman's own idea of "who a session runs as" (ADR 0007) — and the file it lives in.
 *
 * A profile is a concept of its own: listen's runner, the widget and a headless
 * job all start a session, and each needs the same answer to "which agent, which model, which tools,
 * how much may it do, whose messages and where". That answer is `profiles.json`, read here once and
 * handed to every host as text — core does not read files.
 */

import type { McpServer } from '@lotsman/acp';

import { CHANNEL_NAMES, type ChannelName } from '../questions/channel.ts';
import { duplicates, id, isRecord, list, object, optionalString } from '../parse.ts';
import { schemaKeys } from '../schema.ts';
import type { RightsLevel } from '../task/task.ts';
import { isVoicePolicy, type VoicePolicy } from '../voice-policy.ts';
import { PROFILES_SCHEMA } from './schema.ts';

/** A configuration option's value: a select's value id, or a switch's on/off. */
export type ConfigOptionValue = string | boolean;

export interface Profile {
  readonly id: string;
  /** A launcher id (`opencode`). `null`: the same resolution `lotsman start` uses. */
  readonly agent: string | null;
  /** A value of the agent's `model` config option. `null`: the agent's own default. */
  readonly model: string | null;
  /** Other session options by id, set after the model. Empty: the agent's defaults. */
  readonly configOptions: Readonly<Record<string, ConfigOptionValue>>;
  /** Passed to `session/new` as is — MCP is passed through, not known. */
  readonly mcpServers: readonly McpServer[];
  /** Put in front of the first message of a new session. `null`: nothing. */
  readonly preamble: string | null;
  /** The most a session may do, whatever the task or request asks for. `null`: no limit. */
  readonly rights: RightsLevel | null;
  /** A label for the person. It never blocks a run (ADR 0002, amendment of 2026-10-11). */
  readonly data: 'private' | 'public';
  /** The most speech this profile allows (ADR 0009). `null`: no limit. */
  readonly voice: VoicePolicy | null;
  /** The user it belongs to (`users.json`). `null`: the only user there is. */
  readonly user: string | null;
  /** The channels its messages may use. `null`: every active one. */
  readonly channels: readonly ChannelName[] | null;
}

/** Every problem in the file at once, so one edit fixes all of them. */
export class ProfilesError extends Error {
  readonly problems: readonly string[];

  constructor(problems: string[]) {
    super(`the profiles file has ${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
    this.name = 'ProfilesError';
    this.problems = problems;
  }
}

/**
 * Written while the messenger existed (through 2026-12-20): still accepted in a file, and read by nothing,
 * so an older profiles.json stays valid. `messenger` as a channel name is the same: it is dropped, and a
 * profile left with no channel at all reaches nobody — it never widens to "every channel".
 */
const LEGACY_PROFILE_KEYS = ['messengerDetail'];
const LEGACY_CHANNEL_NAMES = ['messenger'];

const KEYS = {
  top: schemaKeys(PROFILES_SCHEMA),
  profile: [...schemaKeys(PROFILES_SCHEMA.$defs.profile), ...LEGACY_PROFILE_KEYS],
};

/** Parse and validate `profiles.json`. Throws `ProfilesError` listing every problem. */
export function parseProfiles(text: string): Profile[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ProfilesError([`not JSON: ${error instanceof Error ? error.message : String(error)}`]);
  }
  if (!isRecord(raw)) throw new ProfilesError(['the top level must be an object']);
  const problems: string[] = [];
  if (raw['version'] !== 1) problems.push('"version" must be 1');
  for (const key of Object.keys(raw)) {
    if (!KEYS.top.includes(key)) problems.push(`unknown key "${key}"`);
  }
  const profiles = list(raw['profiles'], 'profiles', problems).map((value, index) =>
    parseProfile(value, `profiles[${index}]`, problems),
  );
  duplicates(profiles, 'profile', problems);
  if (problems.length > 0) throw new ProfilesError(problems);
  return profiles;
}

function parseProfile(value: unknown, where: string, problems: string[]): Profile {
  const record = object(value, where, problems, KEYS.profile);
  const profileId = id(record['id'], where, problems);
  const label = profileId ? `profile "${profileId}"` : where;

  const data = record['data'];
  if (data !== 'private' && data !== 'public') {
    problems.push(`${label}.data must be "private" or "public" — say which, there is no default`);
  }

  const rights = record['rights'];
  if (rights !== undefined && rights !== 'read' && rights !== 'confirm' && rights !== 'released') {
    problems.push(`${label}.rights must be "read", "confirm" or "released"`);
  }

  const voice = record['voice'];
  if (voice !== undefined && !isVoicePolicy(voice)) {
    problems.push(`${label}.voice must be "any", "local-only" or "off"`);
  }

  const servers = record['mcpServers'] === undefined ? [] : record['mcpServers'];
  const serversValid =
    Array.isArray(servers) &&
    servers.every((server) => isRecord(server) && typeof server['name'] === 'string');
  if (!serversValid) problems.push(`${label}.mcpServers must be a list of MCP servers, each with a "name"`);

  return {
    id: profileId,
    agent: optionalString(record['agent'], `${label}.agent`, problems),
    model: optionalString(record['model'], `${label}.model`, problems),
    configOptions: parseConfigOptions(record['configOptions'], label, problems),
    mcpServers: serversValid ? (servers as McpServer[]) : [],
    preamble: optionalString(record['preamble'], `${label}.preamble`, problems),
    voice: isVoicePolicy(voice) ? voice : null,
    rights: rights === 'read' || rights === 'confirm' || rights === 'released' ? rights : null,
    data: data === 'public' ? 'public' : 'private',
    user: optionalString(record['user'], `${label}.user`, problems),
    ...parseDelivery(record, label, problems),
  };
}

function parseDelivery(
  record: Record<string, unknown>,
  where: string,
  problems: string[],
): { channels: ChannelName[] | null } {
  let channels: ChannelName[] | null = null;
  const rawChannels = record['channels'];
  if (rawChannels !== undefined) {
    const valid =
      Array.isArray(rawChannels) &&
      rawChannels.length > 0 &&
      rawChannels.every(
        (name) =>
          CHANNEL_NAMES.includes(name as ChannelName) || LEGACY_CHANNEL_NAMES.includes(name as string),
      );
    if (valid) {
      channels = [...new Set(rawChannels as string[])].filter((name): name is ChannelName =>
        CHANNEL_NAMES.includes(name as ChannelName),
      );
    } else
      problems.push(
        `${where}.channels must be a non-empty list of ${CHANNEL_NAMES.map((name) => `"${name}"`).join(', ')} — leave it out for every channel`,
      );
  }
  return { channels };
}

function parseConfigOptions(
  value: unknown,
  label: string,
  problems: string[],
): Record<string, ConfigOptionValue> {
  if (value === undefined) return {};
  const where = `${label}.configOptions`;
  if (!isRecord(value)) {
    problems.push(`${where} must be an object of option ids and their values`);
    return {};
  }
  const options: Record<string, ConfigOptionValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'boolean' || (typeof entry === 'string' && entry.trim() !== '')) {
      options[key] = entry;
    } else {
      problems.push(`${where}.${key} must be a non-empty string, or true or false`);
    }
  }
  return options;
}
