/**
 * `lotsman devices pair | list | rename | revoke | allow | deny` (ADR 0030).
 *
 * The list lives in `devices/devices.json` under the state directory. **Pairing grants no right**; a
 * right is turned on here, on this device, for that device, with `allow`. `revoke` keeps the entry so
 * the device stays recognised and refused. The commands that change the list refuse to run on a file
 * they could not read, instead of writing an empty list over it.
 */

import { hostname, networkInterfaces } from 'node:os';

import type { Argv, CommandModule } from 'yargs';

import { PairingSession, PeerEndpoint, parsePairingUri, type Device, type DeviceList } from '@gjsify/peer';
import {
  DEVICES_APP_ID,
  DEVICE_LISTEN_HOST,
  DEVICE_RIGHTS,
  allowRights,
  denyRights,
  findDevice,
  knownRights,
  parseRights,
  renameDevice,
} from '@lotsman/core';

import { _, fmt } from '../../i18n.ts';
import {
  deviceIdentity,
  devicePaths,
  readDevices,
  writeDevices,
  type DevicePaths,
} from '../../core/devices-state.ts';
import type { ListenPaths } from '../../core/paths.ts';
import { err, out, pickArgv } from './output.ts';

/** Reads the list; `null` after saying why when a change would overwrite a file that could not be read. */
function readForChange(paths: DevicePaths): DeviceList | null {
  let problem: string | undefined;
  const list = readDevices(paths, (p) => (problem = p));
  if (problem) {
    err(
      fmt(_('{problem} — not changing it; fix or move {file} first'), { problem, file: paths.devicesFile }),
    );
    process.exitCode = 1;
    return null;
  }
  return list;
}

function pick(list: DeviceList, query: string): Device | null {
  const found = findDevice(list, query);
  if (found.ok) return found.device;
  if (found.reason === 'ambiguous') {
    err(
      fmt(_('"{query}" matches more than one device: {ids}'), {
        query,
        ids: found.matches.map((d) => d.id).join(', '),
      }),
    );
  } else {
    err(fmt(_('no device "{query}" — `lotsman devices list` shows the paired ones'), { query }));
  }
  process.exitCode = 1;
  return null;
}

function rightsText(device: Device): string {
  const rights = knownRights(device);
  return rights.length > 0 ? rights.join(', ') : _('none');
}

function viewOf(device: Device): Record<string, unknown> {
  return {
    id: device.id,
    name: device.name,
    rights: knownRights(device),
    revoked: device.revokedAt !== undefined,
    lastSeen: device.lastSeen ?? null,
  };
}

/** Non-loopback IPv4 addresses with the port: what the pairing code offers the other device to dial. */
function candidateAddresses(port: number): string[] {
  const found: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry.internal && entry.family === 'IPv4') found.push(`${entry.address}:${port}`);
    }
  }
  return found;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function showCode(paths: DevicePaths, name: string, portOption: number | undefined): Promise<void> {
  const list = readForChange(paths);
  if (!list) return;
  const identity = deviceIdentity(paths);
  let session: PairingSession | undefined;
  const endpoint = new PeerEndpoint({
    identity,
    app: DEVICES_APP_ID,
    name,
    devices: list,
    pairing: () => session,
  });
  const port = await endpoint.listen(portOption ?? 0, DEVICE_LISTEN_HOST);
  session = new PairingSession({
    app: DEVICES_APP_ID,
    deviceId: identity.deviceId,
    fingerprint: identity.fingerprint,
    name,
    addresses: candidateAddresses(port),
  });
  let paired: Device | undefined;
  endpoint.on('paired', (device: Device) => {
    paired = device;
  });
  out(_('Run this on the other device within five minutes (`lotsman devices pair <code>`):'));
  out(session.uri);
  err(_('Waiting for the other device… (Ctrl-C cancels)'));
  while (!paired && session.state === 'open') await sleep(500);
  await endpoint.close();
  if (!paired) {
    err(fmt(_('pairing {state}; nothing was added'), { state: session.state }));
    process.exitCode = 1;
    return;
  }
  writeDevices(paths, list);
  out(
    fmt(_('paired with {name} ({id}); it has no rights yet — `lotsman devices allow {id} view`'), {
      name: paired.name,
      id: paired.id,
    }),
  );
}

async function scanCode(paths: DevicePaths, name: string, code: string): Promise<void> {
  const list = readForChange(paths);
  if (!list) return;
  let payload;
  try {
    payload = parsePairingUri(code);
  } catch (error) {
    err(
      fmt(_('that is not a pairing code: {reason}'), {
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    process.exitCode = 1;
    return;
  }
  const endpoint = new PeerEndpoint({
    identity: deviceIdentity(paths),
    app: DEVICES_APP_ID,
    name,
    devices: list,
  });
  try {
    const device = await endpoint.pair(payload);
    writeDevices(paths, list);
    out(
      fmt(_('paired with {name} ({id}); it has no rights yet — `lotsman devices allow {id} view`'), {
        name: device.name,
        id: device.id,
      }),
    );
  } catch (error) {
    err(
      fmt(_('pairing failed: {reason}'), { reason: error instanceof Error ? error.message : String(error) }),
    );
    process.exitCode = 1;
  } finally {
    await endpoint.close();
  }
}

const command = (listen: ListenPaths): CommandModule => {
  const paths = devicePaths(listen.stateDir);
  const rightsHelp = DEVICE_RIGHTS.join(', ');
  return {
    command: 'devices <action>',
    describe: _('pair devices and set what each may do'),
    builder: (yargs: Argv) =>
      yargs
        .command({
          command: 'pair [code]',
          describe: _('show a pairing code, or pair with the code from another device'),
          builder: (y) =>
            y
              .positional('code', { type: 'string', describe: _('the code the other device shows') })
              .option('name', {
                type: 'string',
                describe: _('the name this device shows (default: host name)'),
              })
              .option('port', {
                type: 'number',
                describe: _('port to listen on while showing a code (default: any)'),
              }),
          handler: async (argv) => {
            const raw = argv as Record<string, unknown>;
            const name = pickArgv<string>(raw, 'name') || hostname();
            const code = pickArgv<string>(raw, 'code');
            if (code) await scanCode(paths, name, code);
            else await showCode(paths, name, pickArgv<number>(raw, 'port'));
          },
        })
        .command({
          command: 'list',
          describe: _('list the paired devices and their rights'),
          builder: (y) => y.option('json', { type: 'boolean', describe: _('print the devices as JSON') }),
          handler: (argv) => {
            const devices = readDevices(paths, (problem) => err(problem)).list();
            if (pickArgv<boolean>(argv as Record<string, unknown>, 'json') === true) {
              out(JSON.stringify(devices.map(viewOf), null, 2));
              return;
            }
            if (devices.length === 0) {
              err(_('no paired devices — `lotsman devices pair` starts one'));
              return;
            }
            for (const device of devices) {
              const state = device.revokedAt !== undefined ? _('revoked') : rightsText(device);
              out(`${device.id}  ${device.name}  ${state}`);
            }
          },
        })
        .command({
          command: 'rename <device> <name..>',
          describe: _('rename a device'),
          builder: (y) =>
            y
              .positional('device', { type: 'string', describe: _('device id, id prefix or name') })
              .positional('name', { type: 'string', array: true, describe: _('the new name') }),
          handler: (argv) => {
            const raw = argv as Record<string, unknown>;
            const list = readForChange(paths);
            const device = list && pick(list, pickArgv<string>(raw, 'device') ?? '');
            if (!list || !device) return;
            const name = (pickArgv<string[]>(raw, 'name') ?? []).join(' ');
            try {
              const renamed = renameDevice(list, device.id, name);
              writeDevices(paths, renamed.list);
              out(fmt(_('{id} is now called {name}'), { id: device.id, name: renamed.device.name }));
            } catch (error) {
              err(error instanceof Error ? error.message : String(error));
              process.exitCode = 1;
            }
          },
        })
        .command({
          command: 'revoke <device>',
          describe: _('refuse a device from now on (the entry stays, so it stays recognised)'),
          builder: (y) =>
            y.positional('device', { type: 'string', describe: _('device id, id prefix or name') }),
          handler: (argv) => {
            const list = readForChange(paths);
            const device =
              list && pick(list, pickArgv<string>(argv as Record<string, unknown>, 'device') ?? '');
            if (!list || !device) return;
            list.revoke(device.id);
            writeDevices(paths, list);
            out(fmt(_('{name} ({id}) is revoked'), { name: device.name, id: device.id }));
          },
        })
        .command(rightCommand('allow', paths, rightsHelp))
        .command(rightCommand('deny', paths, rightsHelp))
        .demandCommand(1)
        .strict(),
    handler: () => undefined,
  };
};

function rightCommand(verb: 'allow' | 'deny', paths: DevicePaths, rightsHelp: string): CommandModule {
  return {
    command: `${verb} <device> <right..>`,
    describe:
      verb === 'allow'
        ? fmt(_('let a device carry a kind of answer ({rights}, or all)'), { rights: rightsHelp })
        : fmt(_('take a right away from a device ({rights}, or all)'), { rights: rightsHelp }),
    builder: (y) =>
      y
        .positional('device', { type: 'string', describe: _('device id, id prefix or name') })
        .positional('right', { type: 'string', array: true, describe: rightsHelp }),
    handler: (argv) => {
      const raw = argv as Record<string, unknown>;
      const { rights, unknown } = parseRights(pickArgv<string[]>(raw, 'right') ?? []);
      if (unknown.length > 0 || rights.length === 0) {
        err(
          fmt(_('unknown right: {names} — use {rights}'), {
            names: unknown.join(', ') || '-',
            rights: rightsHelp,
          }),
        );
        process.exitCode = 1;
        return;
      }
      const list = readForChange(paths);
      const device = list && pick(list, pickArgv<string>(raw, 'device') ?? '');
      if (!list || !device) return;
      if (device.revokedAt !== undefined && verb === 'allow') {
        err(fmt(_('{id} is revoked; pair it again first'), { id: device.id }));
        process.exitCode = 1;
        return;
      }
      const changed =
        verb === 'allow' ? allowRights(list, device.id, rights) : denyRights(list, device.id, rights);
      writeDevices(paths, list);
      out(
        fmt(_('{name} ({id}): {rights}'), {
          name: changed.name,
          id: changed.id,
          rights: rightsText(changed),
        }),
      );
    },
  };
}

export const devicesCommand = command;
