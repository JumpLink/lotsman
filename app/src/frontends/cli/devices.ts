/**
 * `lotsman devices pair | list | rename | address | revoke | allow | deny | relay` (ADR 0030, ADR 0059).
 *
 * The list lives in `devices/devices.json` under the state directory. **A new pairing has every right**
 * (ADR 0030, amendment); `deny` and `allow` change them here, on this device, for that device. `revoke` keeps the entry so
 * the device stays recognised and refused. The commands that change the list refuse to run on a file
 * they could not read, instead of writing an empty list over it. The logic is `DeviceManager`
 * (`@lotsman/core`), the same one Preferences → Devices uses; this file parses arguments and prints.
 */

import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';

import type { Argv, CommandModule } from 'yargs';

import {
  DEVICE_RIGHTS,
  DeviceManager,
  encodeQr,
  internetStatus,
  qrLines,
  type DeviceView,
  type Done,
  type Failure,
} from '@lotsman/core';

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
    internet: device.internet,
  };
}

/** The code as a picture for a phone, over SSH too; nothing where it is not a terminal or does not fit. */
function showQr(text: string): void {
  const { isTTY, columns } = process.stdout;
  if (!isTTY) return;
  const matrix = encodeQr(text, 'L');
  if (matrix.size + 4 <= (columns ?? 80)) for (const line of qrLines(matrix)) out(line);
}

async function showCode(
  manager: DeviceManager,
  portOption: number | undefined,
  hosts: readonly string[],
): Promise<void> {
  const offer = await manager.offerPairing({
    ...(portOption !== undefined ? { port: portOption } : {}),
    hosts,
  });
  if ('ok' in offer) {
    err(offer.message);
    process.exitCode = 1;
    return;
  }
  showQr(offer.uri);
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
              })
              .option('address', {
                type: 'string',
                array: true,
                describe: _('a name or address this device is also reached at, for one on another network'),
              }),
          handler: async (argv) => {
            const raw = argv as Record<string, unknown>;
            const name = pickArgv<string>(raw, 'name');
            const named = name
              ? new DeviceManager({ store: deviceStore(devicePaths(listen.stateDir)), name: () => name })
              : manager;
            const code = pickArgv<string>(raw, 'code');
            if (code) await scanCode(named, code);
            else
              await showCode(named, pickArgv<number>(raw, 'port'), pickArgv<string[]>(raw, 'address') ?? []);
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
          command: 'address <device> <address>',
          describe: _('say where a device on another network is reached (host:port)'),
          builder: (y) =>
            y
              .positional('device', { type: 'string', describe: _('device id, id prefix or name') })
              .positional('address', {
                type: 'string',
                describe: _('its name or address, and the port its `lotsman listen` was given'),
              }),
          handler: (argv) => {
            const raw = argv as Record<string, unknown>;
            const address = pickArgv<string>(raw, 'address') ?? '';
            show(manager.addAddress(pickArgv<string>(raw, 'device') ?? '', address), (device) =>
              fmt(_('{name} is looked for at {address} too'), { name: device.name, address }),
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
              [
                fmt(_('{name} ({id}) is revoked'), { name: device.name, id: device.id }),
                ...manager.lostSteps(device.id),
              ].join('\n'),
            );
          },
        })
        .command(relayCommand(manager))
        .command(rightCommand('allow', manager, rightsHelp))
        .command(rightCommand('deny', manager, rightsHelp))
        .demandCommand(1)
        .strict(),
    handler: () => undefined,
  };
};

function showRelay(manager: DeviceManager): void {
  const { relay, problem } = manager.relay();
  if (problem) err(problem);
  if (!relay) {
    out(_('No relay. Devices find each other on the same network only.'));
    out(_('`gjsify-relay add <name>` on your relay prints a line: `lotsman devices relay use <line>`.'));
    return;
  }
  out(`${relay.host}  ${relay.status}`);
  for (const device of manager.list().devices)
    if (!device.revoked) out(`${device.id}  ${device.name}  ${internetStatus(device, true)}`);
}

/** `devices relay`: the way over the internet (ADR 0059). */
function relayCommand(manager: DeviceManager): CommandModule {
  const switchCommand = (verb: 'on' | 'off'): CommandModule => ({
    command: `${verb} <device>`,
    describe:
      verb === 'on'
        ? _('let a device and this one reach each other over the internet')
        : _('meet a device on the same network only'),
    builder: (y) => y.positional('device', { type: 'string', describe: _('device id, id prefix or name') }),
    handler: (argv) => {
      const query = pickArgv<string>(argv as Record<string, unknown>, 'device') ?? '';
      const hasRelay = manager.relay().relay !== null;
      show(manager.setInternet(query, verb === 'on'), (device) =>
        [device.name, internetStatus(device, hasRelay)].join('  '),
      );
    },
  });
  return {
    command: 'relay',
    describe: _('reach your devices over the internet, through a relay of your own'),
    builder: (y) =>
      y
        .command({
          command: 'use <line>',
          describe: _('use the relay that printed this line (`gjsify-relay add <name>`)'),
          builder: (yargs) =>
            yargs
              .positional('line', { type: 'string', describe: _('the line; it works once, for 15 minutes') })
              .option('ca', {
                type: 'string',
                describe: _(
                  'PEM file of your own certificate authority, if the relay has no public certificate',
                ),
              }),
          handler: async (argv) => {
            const raw = argv as Record<string, unknown>;
            const file = pickArgv<string>(raw, 'ca');
            let ca: string | undefined;
            try {
              ca = file === undefined ? undefined : readFileSync(file, 'utf8');
            } catch (error) {
              err(error instanceof Error ? error.message : String(error));
              process.exitCode = 1;
              return;
            }
            const result = await manager.setUpRelay(pickArgv<string>(raw, 'line') ?? '', ca);
            if (!result.ok) {
              err(result.message);
              process.exitCode = 1;
              return;
            }
            out(fmt(_('This device uses the relay {host} now.'), { host: result.host }));
            out(_('Turn it on per device, on both sides: `lotsman devices relay on <device>`.'));
          },
        })
        .command(switchCommand('on'))
        .command(switchCommand('off'))
        .command({
          command: 'remove',
          describe: _('use no relay any more'),
          handler: () => {
            manager.removeRelay();
            out(_('No relay any more. Devices find each other on the same network only.'));
          },
        })
        .strict(),
    handler: () => showRelay(manager),
  };
}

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
