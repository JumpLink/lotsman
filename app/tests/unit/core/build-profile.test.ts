import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BASE_APP_ID,
  appIdFor,
  buildProfile,
  dirNameFor,
  profileForRun,
  useRunProfile,
} from '../../../src/core/build-profile.ts';
import { migratedPaths } from '../../../src/core/migrate.ts';
import { configCacheFile, listenPaths, lotsmanPaths } from '../../../src/core/paths.ts';

const ENV = {
  XDG_DATA_HOME: '/x/data',
  XDG_CONFIG_HOME: '/x/config',
  XDG_CACHE_HOME: '/x/cache',
  XDG_STATE_HOME: '/x/state',
};

export default async () => {
  await describe('profileForRun: window and listen agree on one directory', async () => {
    await it("a default bundle with --profile development reads the window's state directory", async () => {
      const profile = profileForRun(['listen', '--profile', 'development'], {}, 'default');
      expect(profile).toBe('development');
      expect(listenPaths(ENV, dirNameFor(profile)).stateDir).toBe('/x/state/lotsman-devel');
      expect(profileForRun(['listen', '--profile=development'], {}, 'default')).toBe('development');
    });

    await it('after the CLI picks its profile, every path without an explicit name follows it', async () => {
      // A default bundle run with LOTSMAN_PROFILE=development: the session host looked for a device's
      // image in the default inbox while the node had filed it in the development one.
      useRunProfile('development');
      try {
        expect(listenPaths(ENV).stateDir).toBe('/x/state/lotsman-devel');
        expect(configCacheFile(ENV).startsWith('/x/cache/lotsman-devel/')).toBe(true);
      } finally {
        useRunProfile(buildProfile);
      }
      expect(listenPaths(ENV).stateDir).toBe('/x/state/lotsman');
    });

    await it('without a flag or variable the bundle keeps its own profile; the flag beats the variable', async () => {
      expect(profileForRun(['listen'], {}, 'default')).toBe('default');
      expect(profileForRun(['listen'], { LOTSMAN_PROFILE: 'development' }, 'default')).toBe('development');
      expect(profileForRun(['listen', '--profile', 'default'], { LOTSMAN_PROFILE: 'development' })).toBe(
        'default',
      );
    });

    await it('an unknown profile is an error', async () => {
      let message = '';
      try {
        profileForRun(['--profile', 'devel'], {}, 'default');
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message.includes('unknown profile')).toBe(true);
    });
  });

  await describe('build profile ids and directory names', async () => {
    await it('the default profile keeps the id and the lotsman directory', async () => {
      expect(appIdFor('default')).toBe(BASE_APP_ID);
      expect(dirNameFor('default')).toBe('lotsman');
    });

    await it('the development profile is <id>.Devel and lotsman-devel, idempotently', async () => {
      expect(appIdFor('development')).toBe('eu.jumplink.Lotsman.Devel');
      expect(appIdFor('development', 'eu.jumplink.Lotsman.Devel')).toBe('eu.jumplink.Lotsman.Devel');
      expect(dirNameFor('development')).toBe('lotsman-devel');
    });

    await it('every path of a development build sits under lotsman-devel, none under lotsman', async () => {
      const name = dirNameFor('development');
      const paths = lotsmanPaths(ENV, name);
      expect(paths.sessionsFile).toBe('/x/data/lotsman-devel/sessions.json');
      expect(paths.settingsFile).toBe('/x/config/lotsman-devel/settings.json');
      expect(paths.noticesFile).toBe('/x/data/lotsman-devel/notices.json');
      expect(configCacheFile(ENV, name)).toBe('/x/cache/lotsman-devel/agent-options.json');
      const listen = listenPaths(ENV, name);
      expect(listen.stateDir).toBe('/x/state/lotsman-devel');
      expect(listen.tasksDir).toBe('/x/config/lotsman-devel/tasks');
      expect(listen.usersFile).toBe('/x/config/lotsman-devel/users.json');
    });

    await it('an explicit LOTSMAN_* override still wins in a development build', async () => {
      const env = { ...ENV, LOTSMAN_SETTINGS_FILE: '/tmp/s.json' };
      expect(lotsmanPaths(env, 'lotsman-devel').settingsFile).toBe('/tmp/s.json');
    });
  });

  await describe('migratedPaths by profile', async () => {
    function withLegacy(body: (env: NodeJS.ProcessEnv, legacy: string) => void): void {
      const root = mkdtempSync(join(tmpdir(), 'lotsman-profile-'));
      try {
        const env = { XDG_DATA_HOME: join(root, 'data'), XDG_CONFIG_HOME: join(root, 'config') };
        const legacy = join(env.XDG_DATA_HOME, 'kurier');
        mkdirSync(legacy, { recursive: true });
        writeFileSync(join(legacy, 'sessions.json'), '{}');
        body(env, legacy);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }

    await it('the default profile adopts the kurier directory', async () => {
      withLegacy((env, legacy) => {
        const result = migratedPaths(env, 'default');
        expect(result.paths.dataDir).toBe(join(env.XDG_DATA_HOME!, 'lotsman'));
        expect(existsSync(legacy)).toBe(false);
        expect(result.notes.length).toBe(1);
      });
    });

    await it('the development profile never touches kurier and uses lotsman-devel', async () => {
      withLegacy((env, legacy) => {
        const result = migratedPaths(env, 'development');
        expect(result.paths.dataDir).toBe(join(env.XDG_DATA_HOME!, 'lotsman-devel'));
        expect(result.paths.configDir).toBe(join(env.XDG_CONFIG_HOME!, 'lotsman-devel'));
        expect(existsSync(legacy)).toBe(true);
        expect(result.notes.length).toBe(0);
      });
    });
  });
};
