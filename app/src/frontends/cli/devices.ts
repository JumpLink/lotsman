/**
 * `lotsman devices pair | list | rename | revoke | allow | deny` (ADR 0030).
 *
 * The list lives in `devices/devices.json` under the state directory. **Pairing grants no right**; a
 * right is turned on here, on this device, for that device, with `allow`. `revoke` keeps the entry so
 * the device stays recognised and refused. The commands that change the list refuse to run on a file
 * they could not read, instead of writing an empty list over it. The logic is `DeviceManager`
 * (`@lotsman/core`), the same one Preferences → Devices uses; this file parses arguments and prints.
 */

import { hostname } from 'node:os';

import type { Argv, CommandModule } from 'yargs';

import { DEVICE_RIGHTS, DeviceManager, type DeviceView, type Done, type Failure } from '@lotsman/core';

import { _, fmt } from '../../i18n.ts';
import { deviceStore, devicePaths } from '../../core/devices-state.ts';
import type { ListenPaths } from '../../core/paths.ts';
import { err, out, pickArgv } from './output.ts';

function show(result: Done<{ device: DeviceView }> | Failure, line: (device: DeviceView) => string): void {
  if (result.ok) out(line(result.device));
  else {
    err(result.message);
    process.exitCode = 1;
  }
}

function rightsText(device: DeviceView): string {
  return device.rights.length > 0 ? device.rights.join(', ') : _('none');
}

function viewOf(device: DeviceView): Record<string, unknown> {
  return {
    id: device.id,
    name: device.name,
    rights: device.rights,
    revoked: device.revoked,
    lastSeen: device.lastSeen,
  };
}

async function showCode(manager: DeviceManager, portOption: number | undefined): Promise<void> {
  const offer = await manager.offerPairing(portOption !== undefined ? { port: portOption } : {});
  if ('ok' in offer) {
    err(offer.message);
    process.exitCode = 1;
    return;
  }
  out(_('Run this on the other device within five minutes (`lotsman devices pair <code>`):'));
  out(offer.uri);
  err(_('Waiting for the other device… (Ctrl-C cancels)'));
  const onSignal = () => void offer.close();
  process.on('SIGINT', onSignal);
  const result = await offer.done;
  process.off('SIGINT', onSignal);
  await offer.close();
  if (result.device) out(result.message);
  else {
    err(result.message);
    process.exitCode = 1;
  }
}

async function scanCode(manager: DeviceManager, code: string): Promise<void> {
  const result = await manager.pairWith(code);
  if (result.ok) out(result.message);
  else {
    err(result.message);
    process.exitCode = 1;
  }
}

const command = (listen: ListenPaths): CommandModule => {
  const manager = new DeviceManager({
    store: deviceStore(devicePaths(listen.stateDir)),
    name: () => hostname(),
  });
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
            const name = pickArgv<string>(raw, 'name');
            const named = name
              ? new DeviceManager({ store: deviceStore(devicePaths(listen.stateDir)), name: () => name })
              : manager;
            const code = pickArgv<string>(raw, 'code');
            if (code) await scanCode(named, code);
            else await showCode(named, pickArgv<number>(raw, 'port'));
          },
        })
        .command({
          command: 'list',
          describe: _('list the paired devices and their rights'),
          builder: (y) => y.option('json', { type: 'boolean', describe: _('print the devices as JSON') }),
          handler: (argv) => {
            const { devices, problem } = manager.list();
            if (problem) err(problem);
            if (pickArgv<boolean>(argv as Record<string, unknown>, 'json') === true) {
              out(JSON.stringify(devices.map(viewOf), null, 2));
              return;
            }
            if (devices.length === 0) {
              err(_('no paired devices — `lotsman devices pair` starts one'));
              return;
            }
            for (const device of devices) {
              const state = device.revoked ? _('revoked') : rightsText(device);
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
            const name = (pickArgv<string[]>(raw, 'name') ?? []).join(' ');
            show(manager.rename(pickArgv<string>(raw, 'device') ?? '', name), (device) =>
              fmt(_('{id} is now called {name}'), { id: device.id, name: device.name }),
            );
          },
        })
        .command({
          command: 'revoke <device>',
          describe: _('refuse a device from now on (the entry stays, so it stays recognised)'),
          builder: (y) =>
            y.positional('device', { type: 'string', describe: _('device id, id prefix or name') }),
          handler: (argv) => {
            const query = pickArgv<string>(argv as Record<string, unknown>, 'device') ?? '';
            show(manager.revoke(query), (device) =>
              fmt(_('{name} ({id}) is revoked'), { name: device.name, id: device.id }),
            );
          },
        })
        .command(rightCommand('allow', manager, rightsHelp))
        .command(rightCommand('deny', manager, rightsHelp))
        .demandCommand(1)
        .strict(),
    handler: () => undefined,
  };
};

function rightCommand(verb: 'allow' | 'deny', manager: DeviceManager, rightsHelp: string): CommandModule {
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
      const query = pickArgv<string>(raw, 'device') ?? '';
      const names = pickArgv<string[]>(raw, 'right') ?? [];
      const result = verb === 'allow' ? manager.allow(query, names) : manager.deny(query, names);
      show(result, (device) =>
        fmt(_('{name} ({id}): {rights}'), { name: device.name, id: device.id, rights: rightsText(device) }),
      );
    },
  };
}

export const devicesCommand = command;
