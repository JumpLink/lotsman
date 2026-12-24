/**
 * The *Device* row of a new session (ADR 0034 amendment §10, plan 4.13): *this device* first and
 * default, then every online paired device the window lists (it has `view` there), with its OS and
 * agents once its host told them (`info`). A device without `start` stays offered: starting there asks
 * its person (plan 4.7). Offline devices are left out, since nothing can start there.
 *
 * Pure, no `gi://`: the window hands in what the remote pane knows.
 */

import { deviceLookLabel, type DeviceForm } from '@lotsman/core';

import { _, fmt } from '../i18n.ts';

export interface DeviceChoiceInput {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

/** What a device's host said about itself: the part of `HostInfo` the row shows. */
export interface DeviceInfoLine {
  readonly os: string;
  readonly form?: DeviceForm;
  readonly agents: readonly { readonly label: string }[];
}

export interface DeviceChoice {
  /** `null` is this device. */
  readonly id: string | null;
  readonly title: string;
  readonly detail: string;
}

/** The entries of the *Device* row, in order. `here` names this device (its host name). */
export function deviceChoices(
  here: string,
  devices: readonly DeviceChoiceInput[],
  info: (id: string) => DeviceInfoLine | null | undefined,
): DeviceChoice[] {
  const out: DeviceChoice[] = [{ id: null, title: _('This device'), detail: here }];
  for (const device of devices) {
    if (!device.online) continue;
    const known = info(device.id);
    out.push({ id: device.id, title: device.name, detail: known ? detailOf(known) : '' });
  }
  return out;
}

function detailOf(info: DeviceInfoLine): string {
  const agents = info.agents.map((agent) => agent.label).join(', ');
  const machine = deviceLookLabel(info);
  return agents === ''
    ? fmt(_('{machine} · no agent'), { machine })
    : fmt(_('{machine} · {agents}'), { machine, agents });
}
