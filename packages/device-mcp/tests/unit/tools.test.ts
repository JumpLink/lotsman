import { rmSync } from 'node:fs';

import { describe, expect, it } from '@gjsify/unit';

import { createDeviceServer } from '../../src/server.ts';
import { CAPABILITIES, parseGrants } from '../../src/grant.ts';
import type { Capability } from '../../src/grant.ts';
import { typed } from '../../src/bus.ts';
import type { Typed } from '../../src/bus.ts';
import { FakePhone, IDENTIFIER_BAIT } from '../support/fake-phone.ts';
import type { PhoneOptions } from '../support/fake-phone.ts';

interface Reply {
  isError: boolean;
  text: string;
  // oxlint-disable-next-line typescript/no-explicit-any -- the replies are untyped JSON
  data: Record<string, any>;
}

async function withPhone(
  grants: readonly Capability[],
  body: (
    phone: FakePhone,
    call: (name: string, args?: Record<string, unknown>) => Promise<Reply>,
    names: () => Promise<string[]>,
  ) => Promise<void>,
  options: PhoneOptions = {},
): Promise<void> {
  const phone = new FakePhone(options);
  try {
    const server = createDeviceServer(phone.context(), parseGrants([grants.join(',')]));
    let id = 0;
    const rpc = async (method: string, params: unknown) => {
      const line = await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }));
      return JSON.parse(line!).result;
    };
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
      const line = await server.handleLine(
        JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
      );
      const parsed = JSON.parse(line!);
      if (parsed.error) return { isError: true, text: parsed.error.message, data: {} };
      return {
        isError: parsed.result.isError,
        text: parsed.result.content[0].text,
        data: parsed.result.structuredContent ?? {},
      };
    };
    const names = async () =>
      ((await rpc('tools/list', {})).tools as { name: string }[]).map((tool) => tool.name);
    await body(phone, call, names);
  } finally {
    phone.dispose();
  }
}

const ALL = [...CAPABILITIES];

export default async () => {
  await describe('device tools against a fake bus', async () => {
    await it('without a grant serves only reading and proposal tools', async () => {
      await withPhone([], async (_phone, _call, names) => {
        expect((await names()).sort().join(',')).toBe(
          'device_alarms,device_battery,device_call_propose,device_connectivity,device_message_propose,' +
            'device_mobile_network,device_status,device_storage,device_switches,device_time',
        );
      });
    });

    await it('refuses a changing tool that was not served, and changes nothing', async () => {
      await withPhone([], async (phone, call) => {
        const reply = await call('device_torch_set', { on: true });
        expect(reply.isError).toBe(true);
        expect(phone.torchBrightness()).toBe(0);
        expect(phone.calls.length).toBe(0);
      });
    });

    await it('a grant for one switch refuses the others per call', async () => {
      await withPhone(['battery_saver'], async (phone, call) => {
        const refused = await call('device_switch_set', { switch: 'airplane_mode', on: true });
        expect(refused.isError).toBe(true);
        expect(phone.state.airplane).toBe(false);
        const done = await call('device_switch_set', { switch: 'battery_saver', on: true });
        expect(done.isError).toBe(false);
        expect(phone.state.profile).toBe('power-saver');
      });
    });

    await it('device_status reads every switch and level', async () => {
      await withPhone([], async (_phone, call) => {
        const { data } = await call('device_status');
        expect(data['flashlight']).toBe('off');
        expect(data['do_not_disturb']).toBe('off');
        expect(data['airplane_mode']).toBe('off');
        expect(data['mobile_data']).toBe('on');
        expect(data['battery_saver']).toBe('off');
        expect(data['media_volume']).toBe(40);
        expect(data['ring_volume']).toBe(70);
        expect(data['alarm_volume']).toBe(50);
        expect(data['brightness']).toBe(50);
      });
    });

    await it('device_status leaves out what the phone does not have', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const { data } = await call('device_status');
          expect(data['brightness']).toBe(undefined);
          expect(data['mobile_data']).toBe(undefined);
          expect(data['airplane_mode']).toBe('off');
        },
        { without: ['shell', 'modem'] },
      );
    });

    await it('device_battery reads UPower', async () => {
      await withPhone([], async (_phone, call) => {
        const { data } = await call('device_battery');
        expect(data['percent']).toBe(62);
        expect(data['charging']).toBe(false);
        expect(data['time_left']).toBe('2 h 30 min');
      });
    });

    await it('device_battery reports a missing battery', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const reply = await call('device_battery');
          expect(reply.isError).toBe(true);
        },
        { batteryPresent: false },
      );
    });

    await it('device_connectivity reads Wi-Fi and Bluetooth', async () => {
      await withPhone([], async (_phone, call) => {
        const { data } = await call('device_connectivity');
        expect(data['wifi'].on).toBe(true);
        expect(data['wifi'].network).toBe('Cafe');
        expect(data['bluetooth'].on).toBe(true);
        expect(data['bluetooth'].connected.join(',')).toBe('Headset');
      });
    });

    await it('device_connectivity survives a phone without Bluetooth', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const { data } = await call('device_connectivity');
          expect(data['wifi'].on).toBe(true);
          expect(typeof data['bluetooth'].error).toBe('string');
        },
        { without: ['bluez'] },
      );
    });

    await it('device_mobile_network reads the modem without leaking an identifier', async () => {
      await withPhone([], async (_phone, call) => {
        const reply = await call('device_mobile_network');
        expect(reply.isError).toBe(false);
        expect(reply.data['sim']).toBe(true);
        expect(reply.data['state']).toBe('on a network');
        expect(reply.data['operator']).toBe('Vibecom');
        expect(reply.data['signal_bars']).toBe(4);
        expect(reply.data['signal_bars_of']).toBe(4);
        expect(reply.data['signal_percent']).toBe(80);
        expect(reply.data['network_type']).toBe('4G');
        expect(reply.data['roaming']).toBe(false);
        expect(reply.data['mobile_data_on']).toBe(true);
        expect(reply.data['data_connected']).toBe(true);
        // The modem's answer carries the IMEI, the equipment identifier, the own number and the SIM's
        // IMSI and ICCID: none of it may appear anywhere in the reply.
        for (const bait of IDENTIFIER_BAIT) {
          expect(reply.text.includes(bait)).toBe(false);
          expect(JSON.stringify(reply.data).includes(bait)).toBe(false);
        }
      });
    });

    await it('device_mobile_network puts the modem state in words', async () => {
      await withPhone([], async (phone, call) => {
        const cases: [number, string, boolean][] = [
          [-1, 'failed', false],
          [2, 'the SIM is locked (its PIN is needed)', false],
          [3, 'off', false],
          [6, 'on, but on no network', false],
          [7, 'searching for a network', false],
          [8, 'on a network', true],
          [11, 'on a network', true],
        ];
        for (const [state, text, registered] of cases) {
          phone.state.mobile.state = state;
          const { data } = await call('device_mobile_network');
          expect(data['state']).toBe(text);
          expect('operator' in data).toBe(registered);
          expect('signal_bars' in data).toBe(registered);
          expect(data['data_connected']).toBe(state === 11);
        }
        phone.state.mobile.sim = false;
        expect((await call('device_mobile_network')).data['sim']).toBe(false);
      });
    });

    await it('device_mobile_network draws the signal, names the generation, reports roaming', async () => {
      await withPhone([], async (phone, call) => {
        const bars: [number, number][] = [
          [80, 4],
          [75, 4],
          [60, 3],
          [50, 3],
          [30, 2],
          [10, 1],
          [0, 0],
        ];
        for (const [signal, expected] of bars) {
          phone.state.mobile.signal = signal;
          expect((await call('device_mobile_network')).data['signal_bars']).toBe(expected);
        }
        const types: [number, string][] = [
          [1 << 15, '5G'],
          [1 << 14, '4G'],
          [0x3e0, '3G'],
          [0x1e, '2G'],
        ];
        for (const [tech, type] of types) {
          phone.state.mobile.tech = tech;
          expect((await call('device_mobile_network')).data['network_type']).toBe(type);
        }
        phone.state.mobile.tech = 0;
        expect('network_type' in (await call('device_mobile_network')).data).toBe(false);
        phone.state.mobile.registration = 5;
        expect((await call('device_mobile_network')).data['roaming']).toBe(true);
      });
    });

    await it('device_mobile_network on a phone without a modem', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const reply = await call('device_mobile_network');
          expect(reply.isError).toBe(false);
          expect(reply.data['modem']).toBe(false);
          expect(reply.data['note']).toContain('no modem');
        },
        { without: ['modem'] },
      );
    });

    await it('device_mobile_network when ModemManager does not answer', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const reply = await call('device_mobile_network');
          expect(reply.isError).toBe(false);
          expect(reply.data['modem']).toBe(false);
          expect(reply.data['note']).toContain('does not answer');
        },
        { without: ['mm'] },
      );
    });

    await it('device_mobile_network: the first of two modems wins', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const { data } = await call('device_mobile_network');
          expect(data['operator']).toBe('Vibecom');
          expect(data['signal_percent']).toBe(80);
        },
        { secondModem: true },
      );
    });

    await it('device_mobile_network leaves mobile data out when NetworkManager does not answer', async () => {
      await withPhone(
        [],
        async (_phone, call) => {
          const { data } = await call('device_mobile_network');
          expect('mobile_data_on' in data).toBe(false);
        },
        { without: ['nm'] },
      );
    });

    await it('device_torch_set lights the LED through logind at the hwdb floor', async () => {
      await withPhone(['torch'], async (phone, call) => {
        const on = await call('device_torch_set', { on: true });
        expect(on.isError).toBe(false);
        expect(phone.torchBrightness()).toBe(100);
        expect(phone.calls.includes('SetBrightness leds white:torch 100')).toBe(true);
        const off = await call('device_torch_set', { on: false });
        expect(off.data['was']).toBe('on');
        expect(phone.torchBrightness()).toBe(0);
      });
    });

    await it('device_torch_set says so when the phone has no flashlight', async () => {
      await withPhone(['torch'], async (phone, call) => {
        rmSync(phone.ledsDir, { recursive: true, force: true });
        const reply = await call('device_torch_set', { on: true });
        expect(reply.isError).toBe(true);
      });
    });

    await it('device_switch_set: Do Not Disturb turns the banners off', async () => {
      await withPhone(['do_not_disturb'], async (phone, call) => {
        const reply = await call('device_switch_set', { switch: 'do_not_disturb', on: true });
        expect(reply.isError).toBe(false);
        expect(phone.settings().getBoolean('org.gnome.desktop.notifications', 'show-banners')).toBe(false);
        expect(reply.data['undo'].on).toBe(false);
      });
    });

    await it('device_switch_set: airplane mode sets the Rfkill property', async () => {
      await withPhone(['airplane_mode'], async (phone, call) => {
        await call('device_switch_set', { switch: 'airplane_mode', on: true });
        expect(phone.state.airplane).toBe(true);
        expect(phone.calls.includes('set AirplaneMode true')).toBe(true);
      });
    });

    await it('device_switch_set: mobile data off disconnects the modem, on activates it again', async () => {
      await withPhone(['mobile_data'], async (phone, call) => {
        await call('device_switch_set', { switch: 'mobile_data', on: false });
        expect(phone.calls.includes('Disconnect')).toBe(true);
        expect(phone.state.modemState).toBe(30);
        const again = await call('device_switch_set', { switch: 'mobile_data', on: true });
        expect(again.isError).toBe(false);
        expect(phone.calls.some((entry) => entry.startsWith('ActivateConnection / '))).toBe(true);
        expect(phone.state.modemState).toBe(100);
      });
    });

    await it('device_switch_set: mobile data on a phone without a modem is an error', async () => {
      await withPhone(
        ['mobile_data'],
        async (_phone, call) => {
          const reply = await call('device_switch_set', { switch: 'mobile_data', on: true });
          expect(reply.isError).toBe(true);
        },
        { without: ['modem'] },
      );
    });

    await it('device_switch_set: the battery saver switches the power profile', async () => {
      await withPhone(['battery_saver'], async (phone, call) => {
        await call('device_switch_set', { switch: 'battery_saver', on: true });
        expect(phone.state.profile).toBe('power-saver');
        await call('device_switch_set', { switch: 'battery_saver', on: false });
        expect(phone.state.profile).toBe('balanced');
      });
    });

    await it('device_switch_set notes when nothing changed', async () => {
      await withPhone(['airplane_mode'], async (_phone, call) => {
        const reply = await call('device_switch_set', { switch: 'airplane_mode', on: false });
        expect(typeof reply.data['note']).toBe('string');
      });
    });

    await it('device_volume_set: media goes through wpctl, with steps and mute', async () => {
      await withPhone(['volume'], async (phone, call) => {
        const level = await call('device_volume_set', { level: 80 });
        expect(level.data['level']).toBe(80);
        expect(phone.state.mediaVolume).toBe(0.8);
        const down = await call('device_volume_set', { change: 'down' });
        expect(down.data['level']).toBe(70);
        const mute = await call('device_volume_set', { change: 'mute' });
        expect(mute.data['muted']).toBe(true);
        expect(phone.state.mediaMuted).toBe(true);
      });
    });

    await it("device_volume_set: ring and alarm are the apps' settings", async () => {
      await withPhone(['volume'], async (phone, call) => {
        await call('device_volume_set', { stream: 'ring', level: 20 });
        await call('device_volume_set', { stream: 'alarm', change: 'up' });
        expect(phone.settings().getDouble('vibeos.Dialer', 'ring-volume')).toBe(0.2);
        expect(phone.settings().getDouble('vibeos.Clock', 'alarm-volume')).toBe(0.64);
        const mute = await call('device_volume_set', { stream: 'ring', change: 'mute' });
        expect(mute.isError).toBe(true);
      });
    });

    await it('device_volume_set clamps and asks for an argument', async () => {
      await withPhone(['volume'], async (phone, call) => {
        const loud = await call('device_volume_set', { level: 250 });
        expect(loud.data['level']).toBe(100);
        expect(phone.state.mediaVolume).toBe(1);
        const none = await call('device_volume_set', {});
        expect(none.isError).toBe(true);
      });
    });

    await it('device_brightness_set writes the shell property', async () => {
      await withPhone(['brightness'], async (phone, call) => {
        const reply = await call('device_brightness_set', { level: 30 });
        expect(reply.data['was']).toBe(50);
        expect(phone.state.brightness).toBe(0.3);
        await call('device_brightness_set', { change: 'up' });
        expect(phone.state.brightness).toBe(0.45);
      });
    });

    await it('device_radio_set turns Wi-Fi and Bluetooth off', async () => {
      await withPhone(['wifi', 'bluetooth'], async (phone, call) => {
        await call('device_radio_set', { radio: 'wifi', on: false });
        expect(phone.state.wireless).toBe(false);
        await call('device_radio_set', { radio: 'bluetooth', on: false });
        expect(phone.state.bluetooth).toBe(false);
      });
    });

    await it('device_radio_set refuses a radio that is not granted', async () => {
      await withPhone(['wifi'], async (phone, call) => {
        const reply = await call('device_radio_set', { radio: 'bluetooth', on: false });
        expect(reply.isError).toBe(true);
        expect(phone.state.bluetooth).toBe(true);
      });
    });

    await it('alarms: add, list with the next ring, delete', async () => {
      await withPhone(['alarms'], async (phone, call) => {
        const added = await call('device_alarm_add', { time: '07:30', days: ['weekdays'], label: 'Work' });
        expect(added.isError).toBe(false);
        expect(added.data['repeats']).toBe('on weekdays');
        expect(added.data['rings']).toBe('2026-01-06 07:30');
        expect(added.data['rings_in']).toBe('21 h 30 min');
        const listed = await call('device_alarms');
        expect(listed.data['alarms'].length).toBe(1);
        expect(listed.data['alarms'][0].time).toBe('07:30');
        expect(listed.data['alarms'][0].label).toBe('Work');
        const id = added.data['id'];
        const gone = await call('device_alarm_delete', { id });
        expect(gone.isError).toBe(false);
        expect(phone.state.alarms.length).toBe(0);
        const missing = await call('device_alarm_delete', { id: '99' });
        expect(missing.isError).toBe(true);
      });
    });

    await it('device_alarm_add rejects a bad time and a bad day', async () => {
      await withPhone(['alarms'], async (phone, call) => {
        expect((await call('device_alarm_add', { time: '25:00' })).isError).toBe(true);
        expect((await call('device_alarm_add', { time: '07:00', days: ['someday'] })).isError).toBe(true);
        expect(phone.state.alarms.length).toBe(0);
      });
    });

    await it('alarms: GNOME Clocks keeps them when the phone has no Clock service', async () => {
      await withPhone(
        ['alarms'],
        async (phone, call) => {
          const added = await call('device_alarm_add', { time: '07:30', days: ['weekdays'], label: 'Work' });
          expect(added.isError).toBe(false);
          expect(typeof added.data['id']).toBe('string');
          expect(added.data['rings']).toBe('2026-01-06 07:30');
          const rows = phone.settings().getDicts('org.gnome.clocks', 'alarms')!;
          expect(rows.length).toBe(1);
          const row = rows[0]!;
          expect(row['name']?.value).toBe('Work');
          expect(row['id']?.value).toBe(added.data['id']);
          expect(row['hour']?.value).toBe(7);
          expect(row['minute']?.value).toBe(30);
          expect(row['days']?.value).toStrictEqual([1, 2, 3, 4, 5]);
          expect(row['active']?.value).toBe(true);
          // Clocks recomputes the ring time when it loads, so the row must not carry one.
          expect(row['ring_time']).toBeUndefined();
          const listed = await call('device_alarms');
          expect(listed.data['alarms'].length).toBe(1);
          expect(listed.data['alarms'][0].time).toBe('07:30');
          expect(listed.data['alarms'][0].on).toBe(true);
          expect(listed.data['alarms'][0].label).toBe('Work');
          expect(listed.data['alarms'][0].next).toBe('2026-01-06 07:30');
          const gone = await call('device_alarm_delete', { id: added.data['id'] });
          expect(gone.isError).toBe(false);
          expect(phone.settings().getDicts('org.gnome.clocks', 'alarms')!.length).toBe(0);
          const missing = await call('device_alarm_delete', { id: 'nope' });
          expect(missing.isError).toBe(true);
        },
        { without: ['clock'], clocksSchema: true },
      );
    });

    await it('alarms: GNOME Clocks rows read back as alarms, junk rows are dropped', async () => {
      await withPhone(
        ['alarms'],
        async (phone, call) => {
          const seeded: Record<string, Typed>[] = [
            {
              name: typed('s', 'Work'),
              id: typed('s', 'a1'),
              hour: typed('i', 7),
              minute: typed('i', 30),
              days: typed('ai', [1, 2, 3, 4, 5]),
              ring_time: typed('s', '2026-01-06T07:30:00'),
            },
            // Older Clocks wrote a bare active flag instead of a ring time.
            {
              name: typed('s', 'Old'),
              id: typed('s', 'b2'),
              hour: typed('i', 18),
              minute: typed('i', 5),
              active: typed('b', true),
            },
            // A row without a numeric hour: Clocks itself drops it, so the tool must too.
            { id: typed('s', 'c3'), hour: typed('s', 'seven'), minute: typed('i', 5) },
          ];
          expect(phone.settings().setDicts('org.gnome.clocks', 'alarms', seeded)).toBe(true);
          const listed = await call('device_alarms');
          expect(listed.isError).toBe(false);
          expect(listed.data['alarms'].length).toBe(2);
          const [work, old] = listed.data['alarms'];
          expect(work.id).toBe('a1');
          expect(work.time).toBe('07:30');
          expect(work.on).toBe(true);
          expect(work.repeats).toBe('on weekdays');
          expect(work.label).toBe('Work');
          expect(work.next).toBe('2026-01-06 07:30');
          expect(old.id).toBe('b2');
          expect(old.time).toBe('18:05');
          expect(old.on).toBe(true);
          expect(old.repeats).toBe('once');
          expect(old.label).toBe('Old');
          expect(old.next).toBe('2026-01-05 18:05');
          const gone = await call('device_alarm_delete', { id: 'a1' });
          expect(gone.isError).toBe(false);
          // Delete leaves rows it cannot interpret alone: destroying data the tool does not
          // understand is worse than keeping it. The junk row stays in storage…
          const kept = phone.settings().getDicts('org.gnome.clocks', 'alarms')!;
          expect(kept.length).toBe(2);
          expect(kept[0]!['id']?.value).toBe('b2');
          // …but the tool still does not list it.
          const after = await call('device_alarms');
          expect(after.data['alarms'].length).toBe(1);
          expect(after.data['alarms'][0].id).toBe('b2');
        },
        { without: ['clock'], clocksSchema: true },
      );
    });

    await it('alarms: the Clock service wins when the phone has both', async () => {
      await withPhone(
        ['alarms'],
        async (phone, call) => {
          const added = await call('device_alarm_add', { time: '07:30', days: ['weekdays'], label: 'Work' });
          expect(added.isError).toBe(false);
          expect(phone.state.alarms.length).toBe(1);
          expect(phone.settings().getDicts('org.gnome.clocks', 'alarms')!.length).toBe(0);
        },
        { clocksSchema: true },
      );
    });

    await it('alarms: no Clock service and no GNOME Clocks means no alarms', async () => {
      await withPhone(
        ['alarms'],
        async (phone, call) => {
          const listed = await call('device_alarms');
          expect(listed.isError).toBe(true);
          expect(listed.text).toContain('GNOME Clocks');
          const added = await call('device_alarm_add', { time: '07:30' });
          expect(added.isError).toBe(true);
        },
        { without: ['clock'] },
      );
    });

    await it('alarms: a running GNOME Clocks no longer blocks a write', async () => {
      await withPhone(
        ['alarms'],
        async (phone, call) => {
          phone.settings().setDicts('org.gnome.clocks', 'alarms', [
            {
              name: typed('s', 'Work'),
              id: typed('s', 'a1'),
              hour: typed('i', 7),
              minute: typed('i', 30),
              days: typed('ai', [1, 2, 3, 4, 5]),
              ring_time: typed('s', '2026-01-06T07:30:00'),
            },
          ]);
          const listed = await call('device_alarms');
          expect(listed.isError).toBe(false);
          expect(listed.data['alarms'].length).toBe(1);
          const added = await call('device_alarm_add', { time: '08:00' });
          expect(added.isError).toBe(false);
          expect(typeof added.data['id']).toBe('string');
          expect(phone.settings().getDicts('org.gnome.clocks', 'alarms')!.length).toBe(2);
          const gone = await call('device_alarm_delete', { id: 'a1' });
          expect(gone.isError).toBe(false);
          const kept = phone.settings().getDicts('org.gnome.clocks', 'alarms')!;
          expect(kept.length).toBe(1);
          expect(kept[0]!['id']?.value).toBe(added.data['id']);
        },
        { without: ['clock'], clocksSchema: true, clocksRunning: true },
      );
    });

    await it('call reads follow the changing tools: without the calls grant they are not served', async () => {
      await withPhone([], async (phone, call) => {
        const recent = await call('device_calls_recent');
        expect(recent.isError).toBe(true);
        const current = await call('device_call_current');
        expect(current.isError).toBe(true);
        expect(phone.calls.length).toBe(0);
      });
    });

    await it('device_calls_recent reads the Dialer log, newest first, as it is', async () => {
      await withPhone(['calls'], async (phone, call) => {
        const now = phone.now.getTime();
        phone.state.callLog = [
          {
            _id: 4,
            number: '+49 30 0000004',
            date: now - 3_600_000,
            duration: 120,
            type: 1,
            presentation: 1,
          },
          {
            _id: 3,
            number: '+49 30 0000003',
            date: now - 7_200_000,
            duration: 0,
            type: 3,
            presentation: 1,
          },
          {
            _id: 2,
            number: '+49 30 0000002',
            date: now - 10_800_000,
            duration: 65,
            type: 2,
            presentation: 1,
          },
          {
            _id: 1,
            number: 'withheld',
            date: now - 14_400_000,
            duration: 0,
            type: 5,
            presentation: 2,
          },
          {
            _id: 0,
            number: '+49 30 0000000',
            date: now - 18_000_000,
            duration: 0,
            type: 99,
            presentation: 1,
          },
        ];
        const reply = await call('device_calls_recent');
        expect(reply.isError).toBe(false);
        expect(reply.data['source']).toBe('vibeos');
        const calls = reply.data['calls'];
        // The row with the unknown type is dropped, not guessed at.
        expect(calls.length).toBe(4);
        expect(calls[0]).toStrictEqual({
          direction: 'in',
          missed: false,
          number: '+49 30 0000004',
          name: null,
          start: now - 3_600_000,
          duration_seconds: 120,
        });
        expect(calls[1].missed).toBe(true);
        expect(calls[1].duration_seconds).toBeNull();
        expect(calls[1].kind).toBeUndefined();
        expect(calls[2].direction).toBe('out');
        expect(calls[2].duration_seconds).toBe(65);
        expect(calls[3].kind).toBe('rejected');
        // A withheld number stays unsaid.
        expect(calls[3].number).toBeNull();
        const two = await call('device_calls_recent', { limit: 2 });
        expect(two.data['calls'].length).toBe(2);
        expect(two.data['calls'][0].number).toBe('+49 30 0000004');
      });
    });

    await it('device_call_current reads the live calls, the active one first', async () => {
      await withPhone(['calls'], async (phone, call) => {
        const now = phone.now.getTime();
        phone.state.liveCalls = [
          {
            id: 2,
            number: '+49 30 0000005',
            presentation: 1,
            direction: 1,
            state: 2,
            end: 0,
            created: now - 30_000,
            connected: 0,
            multiparty: false,
          },
          {
            id: 1,
            number: '+49 30 0000006',
            presentation: 1,
            direction: 2,
            state: 4,
            end: 0,
            created: now - 300_000,
            connected: now - 125_000,
            multiparty: false,
          },
        ];
        const reply = await call('device_call_current');
        expect(reply.isError).toBe(false);
        expect(reply.data['source']).toBe('vibeos');
        const calls = reply.data['calls'];
        expect(calls.length).toBe(2);
        expect(calls[0]).toStrictEqual({
          state: 'active',
          direction: 'out',
          number: '+49 30 0000006',
          name: null,
          duration_seconds: 125,
        });
        expect(calls[1]).toStrictEqual({
          state: 'ringing',
          direction: 'in',
          number: '+49 30 0000005',
          name: null,
          duration_seconds: null,
        });
      });
    });

    await it('GNOME Calls serves the history when the Dialer is not there', async () => {
      await withPhone(
        ['calls'],
        async (_phone, call) => {
          const reply = await call('device_calls_recent');
          expect(reply.isError).toBe(false);
          expect(reply.data['source']).toBe('gnome');
          const calls = reply.data['calls'];
          expect(calls.length).toBe(3);
          expect(calls[0]).toStrictEqual({
            direction: 'out',
            missed: false,
            number: '+49 30 0000001',
            name: null,
            start: Date.parse('2026-01-05T09:00:00.000Z'),
            duration_seconds: null,
          });
          // "Missed" is an inbound call nobody answered; this one never connected.
          expect(calls[1].missed).toBe(true);
          expect(calls[1].duration_seconds).toBeNull();
          expect(calls[2].direction).toBe('in');
          expect(calls[2].duration_seconds).toBe(60);
        },
        {
          without: ['dialer'],
          gnomeRecords: [
            {
              target: '+49 30 0000001',
              inbound: false,
              start: '2026-01-05T09:00:00.000Z',
              end: '2026-01-05T09:03:00.000Z',
            },
            { target: '+49 30 0000002', inbound: true, start: '2026-01-05T08:00:00.000Z' },
            {
              target: '+49 30 0000003',
              inbound: true,
              start: '2026-01-05T07:00:00.000Z',
              answered: '2026-01-05T07:00:05.000Z',
              end: '2026-01-05T07:01:05.000Z',
            },
          ],
        },
      );
    });

    await it('GNOME Calls serves the live call, with the name it knows', async () => {
      await withPhone(
        ['calls'],
        async (phone, call) => {
          phone.state.gnomeCalls = [
            { Inbound: true, State: 5, Id: '+49 30 0000007', DisplayName: 'Anna' },
            // A call already disconnected is no longer live.
            { Inbound: true, State: 6, Id: '+49 30 0000009', DisplayName: 'Cara' },
            { Inbound: false, State: 1, Id: '+49 30 0000008', DisplayName: 'Ben' },
          ];
          const reply = await call('device_call_current');
          expect(reply.isError).toBe(false);
          expect(reply.data['source']).toBe('gnome');
          const calls = reply.data['calls'];
          expect(calls.length).toBe(2);
          expect(calls[0]).toStrictEqual({
            state: 'active',
            direction: 'out',
            number: '+49 30 0000008',
            name: 'Ben',
            duration_seconds: null,
          });
          expect(calls[1]).toStrictEqual({
            state: 'ringing',
            direction: 'in',
            number: '+49 30 0000007',
            name: 'Anna',
            duration_seconds: null,
          });
        },
        { without: ['dialer'], gnomeCallsRunning: true },
      );
    });

    await it('the Dialer wins when the phone has both call sources', async () => {
      await withPhone(
        ['calls'],
        async (phone, call) => {
          phone.state.callLog = [
            {
              _id: 1,
              number: '+49 30 0000004',
              date: phone.now.getTime() - 1_000,
              duration: 10,
              type: 1,
              presentation: 1,
            },
          ];
          const recent = await call('device_calls_recent');
          expect(recent.data['source']).toBe('vibeos');
          const current = await call('device_call_current');
          expect(current.data['source']).toBe('vibeos');
        },
        {
          gnomeRecords: [{ target: '+49 30 0000001', inbound: true, start: '2026-01-05T09:00:00.000Z' }],
          gnomeCallsRunning: true,
        },
      );
    });

    await it('no Dialer and no GNOME Calls answers source none, not an error', async () => {
      await withPhone(
        ['calls'],
        async (_phone, call) => {
          const recent = await call('device_calls_recent');
          expect(recent.isError).toBe(false);
          expect(recent.data['source']).toBe('none');
          expect(recent.data['calls'].length).toBe(0);
          expect(recent.data['note']).toContain('no call history');
          const current = await call('device_call_current');
          expect(current.isError).toBe(false);
          expect(current.data['source']).toBe('none');
          expect(current.data['calls'].length).toBe(0);
          expect(current.data['note']).toContain('no call source');
        },
        { without: ['dialer'] },
      );
    });

    await it('device_call_propose never dials, even with every grant', async () => {
      await withPhone(ALL, async (phone, call) => {
        const reply = await call('device_call_propose', { to: 'Anna' });
        expect(reply.isError).toBe(false);
        expect(reply.data['executed']).toBe(false);
        expect(reply.data['proposal']).toBe('call');
        expect(phone.calls.length).toBe(0);
      });
    });

    await it('device_message_propose never sends, even with every grant', async () => {
      await withPhone(ALL, async (phone, call) => {
        const reply = await call('device_message_propose', { to: 'Anna', text: 'Running late' });
        expect(reply.data['executed']).toBe(false);
        expect(reply.data['text']).toBe('Running late');
        expect(phone.calls.length).toBe(0);
        expect((await call('device_message_propose', { to: 'Anna' })).isError).toBe(true);
      });
    });

    await it('device_time reads the fake clock as local time', async () => {
      await withPhone([], async (_phone, call) => {
        const reply = await call('device_time');
        const now = new Date(2026, 0, 5, 10, 0, 0);
        const minutes = -now.getTimezoneOffset();
        const sign = minutes >= 0 ? '+' : '-';
        const away = Math.abs(minutes);
        const pad = (value: number) => String(value).padStart(2, '0');
        expect(reply.isError).toBe(false);
        expect(reply.data['time']).toBe('10:00');
        expect(reply.data['date']).toBe('2026-01-05');
        expect(reply.data['weekday']).toBe('Monday');
        const zone = reply.data['time_zone'];
        expect(typeof zone === 'string' && zone.length > 0).toBe(true);
        expect(reply.data['utc_offset']).toBe(`${sign}${pad(Math.trunc(away / 60))}:${pad(away % 60)}`);
      });
    });

    await it('device_storage reads the home filesystem and nulls it when absent', async () => {
      await withPhone([], async (_phone, call) => {
        const reply = await call('device_storage');
        expect(reply.isError).toBe(false);
        expect(reply.data['free_gb']).toBe(32);
        expect(reply.data['total_gb']).toBe(64);
        expect(reply.data['used_percent']).toBe(50);
      });
      await withPhone(
        [],
        async (_phone, call) => {
          const reply = await call('device_storage');
          expect(reply.data['free_gb']).toBeNull();
          expect(reply.data['total_gb']).toBeNull();
          expect(reply.data['used_percent']).toBeNull();
        },
        { without: ['storage'] },
      );
    });

    await it('device_switches bundles the switches, volumes and brightness', async () => {
      await withPhone([], async (_phone, call) => {
        const reply = await call('device_switches');
        expect(reply.isError).toBe(false);
        expect(reply.data['flashlight']).toBe('off');
        expect(reply.data['wifi']).toBe('on');
        expect(reply.data['bluetooth']).toBe('on');
        expect(reply.data['mobile_data']).toBe('on');
        expect(reply.data['airplane_mode']).toBe('off');
        expect(reply.data['media_volume']).toBe(40);
        expect(reply.data['ring_volume']).toBe(70);
        expect(reply.data['alarm_volume']).toBe(50);
        expect(reply.data['brightness']).toBe(65);
      });
      await withPhone(
        [],
        async (_phone, call) => {
          const reply = await call('device_switches');
          expect(reply.data['flashlight']).toBe('off');
          expect(reply.data['wifi']).toBeNull();
          expect(reply.data['bluetooth']).toBeNull();
          expect(reply.data['mobile_data']).toBeNull();
          expect(reply.data['airplane_mode']).toBeNull();
          expect(reply.data['brightness']).toBeNull();
          expect(reply.data['media_volume']).toBe(40);
          expect(reply.data['ring_volume']).toBe(70);
          expect(reply.data['alarm_volume']).toBe(50);
        },
        { without: ['nm', 'bluez', 'modem', 'rfkill', 'power'] },
      );
    });
  });
};
