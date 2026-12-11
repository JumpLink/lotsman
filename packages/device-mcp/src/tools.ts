/**
 * The tools the device server offers an agent.
 *
 * **Three kinds, and the kind decides how a tool is served.**
 *  - Reading tools are always served and change nothing. The call reads are the one exception:
 *    `device_calls_recent` and `device_call_current` carry personal data, so they follow the
 *    changing tools' rule and need the `calls` capability.
 *  - Changing tools are served only when the server was started with the capability they need
 *    (`grant.ts`), and each call checks it again. A tool that can do two things (a switch, a radio)
 *    is served when any one of them is granted and refuses the others per call.
 *  - Proposal tools (a call, a message) are always served and DO NOTHING: they return what would
 *    happen, with `executed: false`. There is no code path in this package that dials or sends; the
 *    person confirms in the dialer or messaging app.
 *
 * The descriptions are for the model, in English and not translated.
 */

import type { ToolDefinition, ToolResult } from '@lotsman/core';

import { DeviceError } from './bus.ts';
import type { DeviceContext } from './bus.ts';
import * as device from './devices.ts';
import type { Radio, Stream, SwitchKey } from './devices.ts';
import type { Capability } from './grant.ts';

type Args = Readonly<Record<string, unknown>>;

const NO_ARGUMENTS = { type: 'object', properties: {}, additionalProperties: false } as const;

export const TOOL_NAMES = {
  status: 'device_status',
  battery: 'device_battery',
  connectivity: 'device_connectivity',
  mobileNetwork: 'device_mobile_network',
  alarms: 'device_alarms',
  callsRecent: 'device_calls_recent',
  callCurrent: 'device_call_current',
  torch: 'device_torch_set',
  switch: 'device_switch_set',
  volume: 'device_volume_set',
  brightness: 'device_brightness_set',
  radio: 'device_radio_set',
  alarmAdd: 'device_alarm_add',
  alarmDelete: 'device_alarm_delete',
  callPropose: 'device_call_propose',
  messagePropose: 'device_message_propose',
  time: 'device_time',
  storage: 'device_storage',
  switches: 'device_switches',
} as const;

function required<T extends string>(args: Args, key: string, allowed: readonly T[]): T {
  const value = args[key];
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new DeviceError(`${key} must be one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

function requiredBoolean(args: Args, key: string): boolean {
  const value = args[key];
  if (typeof value !== 'boolean') throw new DeviceError(`${key} (true or false) is missing.`);
  return value;
}

function optionalNumber(args: Args, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new DeviceError(`${key} must be a number.`);
  return value;
}

function requiredText(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') throw new DeviceError(`${key} is missing.`);
  return value.trim();
}

/** "9 h", "1 h 20 min", "45 min" */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes >= 600 || (minutes >= 60 && minutes % 60 === 0)) return `${Math.round(minutes / 60)} h`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.max(minutes, 1)} min`;
}

/** An exact distance for an alarm: \"18 h 30 min\", never rounded to the hour. */
export function distance(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

function onOff(on: boolean): 'on' | 'off' {
  return on ? 'on' : 'off';
}

/** When an alarm at hour:minute on the day mask next rings, as a local time and a distance from now. */
export function nextRing(
  now: Date,
  alarm: { hour: number; minute: number; days: number },
): { at: string; in: string } | null {
  for (let offset = 0; offset <= 7; offset++) {
    const at = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + offset,
      alarm.hour,
      alarm.minute,
      0,
    );
    const weekday = (at.getDay() + 6) % 7; // Monday is bit 0
    if (at.getTime() <= now.getTime()) continue;
    if (alarm.days !== 0 && !(alarm.days & (1 << weekday))) continue;
    const local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(alarm.hour).padStart(2, '0')}:${String(alarm.minute).padStart(2, '0')}`;
    return { at: local, in: distance((at.getTime() - now.getTime()) / 1000) };
  }
  return null;
}

export class NotGrantedError extends DeviceError {
  readonly capability: Capability;
  constructor(capability: Capability) {
    super(
      `The "${capability}" capability is not granted: this server was started without it, so it only reads. ` +
        `Tell the person; they start the server with --grant ${capability}.`,
    );
    this.name = 'NotGrantedError';
    this.capability = capability;
  }
}

export interface DeviceToolOptions {
  readonly grants: ReadonlySet<Capability>;
}

export function deviceTools(ctx: DeviceContext, options: DeviceToolOptions): readonly ToolDefinition[] {
  const { grants } = options;
  const check = (capability: Capability) => {
    if (!grants.has(capability)) throw new NotGrantedError(capability);
  };
  const any = (...capabilities: Capability[]) => capabilities.some((capability) => grants.has(capability));

  const switchCapability: Record<SwitchKey, Capability> = {
    do_not_disturb: 'do_not_disturb',
    airplane_mode: 'airplane_mode',
    mobile_data: 'mobile_data',
    battery_saver: 'battery_saver',
  };

  // Each part of the overview is optional: a phone without a torch or a modem still answers.
  const attempt = async <T>(read: () => Promise<T> | T): Promise<T | undefined> => {
    try {
      return await read();
    } catch {
      return undefined;
    }
  };

  const reading: ToolDefinition[] = [
    {
      name: TOOL_NAMES.status,
      description:
        "The phone's switches and levels at once: flashlight, Do Not Disturb, airplane mode, mobile data, battery " +
        'saver, the media, ring and alarm volumes, and the screen brightness. Use it for "what is on?", "is it on ' +
        'silent?" or before changing something. Anything this phone does not have is left out. Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const data: Record<string, unknown> = {};
        const torch = findTorchState(ctx);
        if (torch !== undefined) data['flashlight'] = onOff(torch);
        for (const key of device.SWITCHES) {
          const on = await attempt(() => device.getSwitch(ctx, key));
          if (on !== undefined) data[key] = onOff(on);
        }
        for (const stream of device.STREAMS) {
          const volume = await attempt(() => device.getVolume(ctx, stream));
          if (volume) data[`${stream}_volume`] = volume.muted ? 'muted' : volume.level;
        }
        const brightness = await attempt(() => device.getBrightness(ctx));
        if (brightness !== undefined) data['brightness'] = brightness;
        return { text: JSON.stringify(data), data };
      },
    },
    {
      name: TOOL_NAMES.battery,
      description:
        'The battery: charge in percent, whether it is charging or full, and the time to full or left when known. ' +
        'Use it for "how much battery is left?". Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const battery = await device.getBattery(ctx);
        const data: Record<string, unknown> = {
          percent: battery.percent,
          charging: battery.charging,
          ...(battery.full ? { full: true } : {}),
          ...(battery.secondsToFull ? { time_to_full: duration(battery.secondsToFull) } : {}),
          ...(battery.secondsToEmpty ? { time_left: duration(battery.secondsToEmpty) } : {}),
        };
        return { text: JSON.stringify(data), data };
      },
    },
    {
      name: TOOL_NAMES.connectivity,
      description:
        'Wi-Fi (on or off, the network it is connected to) and Bluetooth (on or off, the connected devices). Use it ' +
        'for "am I online?" or "is Bluetooth on?". Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const data: Record<string, unknown> = {};
        const wifi = await attempt(() => device.getWifi(ctx));
        data['wifi'] = wifi ?? { error: 'NetworkManager does not answer' };
        const bluetooth = await attempt(() => device.getBluetooth(ctx));
        data['bluetooth'] = bluetooth ?? { error: 'this phone has no Bluetooth, or it does not answer' };
        return { text: JSON.stringify(data), data };
      },
    },
    {
      name: TOOL_NAMES.mobileNetwork,
      description:
        "The mobile network: whether a SIM is in, the modem's state in words, and when it is on a network the " +
        'operator, the signal (bars of 4 and percent), the network type (2G to 5G) and whether it is roaming; ' +
        'whether mobile data is on and whether it is connected. Use it for "how is my signal?", "am I ' +
        'roaming?" or "which network am I on?". A phone without a modem says so with `modem: false` and a ' +
        'note. Nothing that names the phone or the SIM (the IMEI, the IMSI, the number) is read. Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const data = await device.getMobileNetwork(ctx);
        return { text: JSON.stringify(data), data: { ...data } };
      },
    },
    {
      name: TOOL_NAMES.alarms,
      description:
        'The alarms in the Clock: id, time, repeats, whether on, a label, and when each next rings. Use it for ' +
        '"what alarms do I have?" or to find the id to delete. Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const now = ctx.now();
        const alarms = (await device.listAlarms(ctx)).map((alarm) => {
          const next = alarm.on ? nextRing(now, alarm) : null;
          return {
            id: alarm.id,
            time: alarm.time,
            repeats: alarm.repeats,
            on: alarm.on,
            ...(alarm.label ? { label: alarm.label } : {}),
            ...(next ? { next: next.at, rings_in: next.in } : {}),
          };
        });
        return { text: JSON.stringify({ alarms }), data: { alarms } };
      },
    },
    {
      name: TOOL_NAMES.time,
      description:
        "The phone's local time and date: `time` as HH:MM (24 hours), `date` as YYYY-MM-DD, `weekday`, " +
        '`time_zone`, and `utc_offset` (like +01:00). Every field is always present; the time zone falls ' +
        'back to the UTC offset when its name cannot be read. Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const time = device.getTime(ctx);
        return { text: JSON.stringify(time), data: { ...time } };
      },
    },
    {
      name: TOOL_NAMES.storage,
      description:
        "How full the phone's home storage is: `free_gb`, `total_gb`, and `used_percent`. Every field is " +
        'always present and null when the filesystem does not report it. Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const storage = device.getStorage(ctx);
        return { text: JSON.stringify(storage), data: { ...storage } };
      },
    },
    {
      name: TOOL_NAMES.switches,
      description:
        "The phone's switches and levels at once: flashlight, Wi-Fi, Bluetooth, mobile data, airplane " +
        'mode, the media, ring and alarm volumes, and the screen brightness. Every field is always present ' +
        'and null when this phone does not have it. Read-only.',
      inputSchema: NO_ARGUMENTS,
      run: async () => {
        const torch = findTorchState(ctx);
        const wifi = await attempt(async () => onOff((await device.getWifi(ctx)).on));
        const bluetooth = await attempt(async () => onOff((await device.getBluetooth(ctx)).on));
        const mobileData = await attempt(async () => onOff(await device.getSwitch(ctx, 'mobile_data')));
        const airplane = await attempt(async () => onOff(await device.getSwitch(ctx, 'airplane_mode')));
        const brightness = await attempt(() => device.getScreenBrightness(ctx));
        const data: Record<string, unknown> = {
          flashlight: torch === undefined ? null : onOff(torch),
          wifi: wifi ?? null,
          bluetooth: bluetooth ?? null,
          mobile_data: mobileData ?? null,
          airplane_mode: airplane ?? null,
          brightness: brightness ?? null,
        };
        for (const stream of device.STREAMS) {
          const volume = await attempt(() => device.getVolume(ctx, stream));
          if (volume) {
            data[`${stream}_volume`] = volume.muted ? 'muted' : volume.level;
          } else {
            data[`${stream}_volume`] = null;
          }
        }
        return { text: JSON.stringify(data), data };
      },
    },
  ];

  const changing: ToolDefinition[] = [];

  if (grants.has('torch')) {
    changing.push({
      name: TOOL_NAMES.torch,
      description: 'Turn the flashlight on or off. Use it for "flashlight on" or "light off".',
      inputSchema: {
        type: 'object',
        properties: { on: { type: 'boolean', description: 'true to light it, false to put it out' } },
        required: ['on'],
        additionalProperties: false,
      },
      run: async (args) => {
        check('torch');
        const on = requiredBoolean(args, 'on');
        const { was } = await device.setTorch(ctx, on);
        const data = {
          flashlight: onOff(on),
          was: onOff(was),
          ...(was === on ? { note: `It was already ${onOff(on)}.` } : {}),
        };
        return { text: JSON.stringify(data), data };
      },
    });
  }

  if (any('do_not_disturb', 'airplane_mode', 'mobile_data', 'battery_saver')) {
    changing.push({
      name: TOOL_NAMES.switch,
      description:
        'Turn Do Not Disturb, airplane mode, mobile data or the battery saver on or off. Airplane mode switches ' +
        'Wi-Fi, mobile data and Bluetooth off, so tell the person before turning it on. Say what was changed, and ' +
        'how to undo it.',
      inputSchema: {
        type: 'object',
        properties: {
          switch: {
            type: 'string',
            enum: [...device.SWITCHES].filter((key) => grants.has(switchCapability[key])),
          },
          on: { type: 'boolean' },
        },
        required: ['switch', 'on'],
        additionalProperties: false,
      },
      run: async (args) => {
        const key = required(args, 'switch', device.SWITCHES);
        check(switchCapability[key]);
        const on = requiredBoolean(args, 'on');
        const was = await attempt(() => device.getSwitch(ctx, key));
        await device.setSwitch(ctx, key, on);
        const data = {
          [key]: onOff(on),
          ...(was === undefined ? {} : { was: onOff(was) }),
          ...(was === on ? { note: `It was already ${onOff(on)}.` } : { undo: { switch: key, on: !on } }),
        };
        return { text: JSON.stringify(data), data };
      },
    });
  }

  if (grants.has('volume')) {
    changing.push({
      name: TOOL_NAMES.volume,
      description:
        'Set a volume: "media" (music, video), "ring" (calls) or "alarm". Give level (0 to 100) or change (up, ' +
        'down; mute and unmute for media only). Say the new level.',
      inputSchema: {
        type: 'object',
        properties: {
          stream: { type: 'string', enum: [...device.STREAMS], description: 'default: media' },
          level: { type: 'number', minimum: 0, maximum: 100 },
          change: { type: 'string', enum: ['up', 'down', 'mute', 'unmute'] },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        check('volume');
        const stream: Stream =
          args['stream'] === undefined ? 'media' : required(args, 'stream', device.STREAMS);
        const was = await device.getVolume(ctx, stream);
        const asked = optionalNumber(args, 'level');
        const change = args['change'];
        let level: number;
        let muted = false;
        if (asked !== undefined) {
          level = asked;
        } else if (change === 'up') {
          level = (was.muted ? 0 : was.level) + device.streamStep(stream);
        } else if (change === 'down') {
          level = was.level - device.streamStep(stream);
        } else if (change === 'mute' || change === 'unmute') {
          if (stream !== 'media')
            throw new DeviceError('Only the media volume mutes; set the level to 0 instead.');
          level = was.level;
          muted = change === 'mute';
        } else {
          throw new DeviceError('Either level (0 to 100) or change (up, down, mute, unmute) is needed.');
        }
        level = Math.min(100, Math.max(0, Math.round(level)));
        await device.setVolume(ctx, stream, level, muted);
        const data = {
          stream,
          level,
          ...(muted ? { muted: true } : {}),
          was: was.level,
          ...(was.muted ? { was_muted: true } : {}),
          ...(level === was.level && muted === was.muted
            ? {
                note:
                  level === 100
                    ? 'It was already at its loudest.'
                    : level === 0
                      ? 'It was already off.'
                      : 'It was already there.',
              }
            : {}),
        };
        return { text: JSON.stringify(data), data };
      },
    });
  }

  if (grants.has('brightness')) {
    changing.push({
      name: TOOL_NAMES.brightness,
      description: 'Set the screen brightness: level (0 to 100) or change (up, down).',
      inputSchema: {
        type: 'object',
        properties: {
          level: { type: 'number', minimum: 0, maximum: 100 },
          change: { type: 'string', enum: ['up', 'down'] },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        check('brightness');
        const was = await device.getBrightness(ctx);
        const asked = optionalNumber(args, 'level');
        let level: number;
        if (asked !== undefined) level = asked;
        else if (args['change'] === 'up') level = was + 15;
        else if (args['change'] === 'down') level = was - 15;
        else throw new DeviceError('Either level (0 to 100) or change (up or down) is needed.');
        level = Math.min(100, Math.max(0, Math.round(level)));
        await device.setBrightness(ctx, level);
        const data = { brightness: level, was };
        return { text: JSON.stringify(data), data };
      },
    });
  }

  if (any('wifi', 'bluetooth')) {
    changing.push({
      name: TOOL_NAMES.radio,
      description: 'Turn Wi-Fi or Bluetooth on or off. Bluetooth stays blocked while airplane mode is on.',
      inputSchema: {
        type: 'object',
        properties: {
          radio: { type: 'string', enum: [...device.RADIOS].filter((radio) => grants.has(radio)) },
          on: { type: 'boolean' },
        },
        required: ['radio', 'on'],
        additionalProperties: false,
      },
      run: async (args) => {
        const radio: Radio = required(args, 'radio', device.RADIOS);
        check(radio);
        const on = requiredBoolean(args, 'on');
        await device.setRadio(ctx, radio, on);
        const data = { [radio]: onOff(on), undo: { radio, on: !on } };
        return { text: JSON.stringify(data), data };
      },
    });
  }

  if (grants.has('alarms')) {
    changing.push(
      {
        name: TOOL_NAMES.alarmAdd,
        description:
          'Set a new alarm in the Clock at a time (HH:MM, 24 hours), optionally repeating on days (monday to ' +
          'sunday, "weekdays", "weekends", "daily") and with a label. Without days it rings once. Say when it ' +
          'rings next.',
        inputSchema: {
          type: 'object',
          properties: {
            time: { type: 'string', description: 'HH:MM, 24 hours' },
            days: { type: 'array', items: { type: 'string' } },
            label: { type: 'string' },
          },
          required: ['time'],
          additionalProperties: false,
        },
        run: async (args) => {
          check('alarms');
          const { hour, minute } = device.parseTime(requiredText(args, 'time'));
          const rawDays = args['days'];
          if (
            rawDays !== undefined &&
            !(Array.isArray(rawDays) && rawDays.every((day) => typeof day === 'string'))
          ) {
            throw new DeviceError('days must be a list of day names.');
          }
          const days = device.parseDays((rawDays ?? []) as string[]);
          const label = typeof args['label'] === 'string' ? args['label'] : '';
          const id = await device.addAlarm(ctx, { hour, minute, days, label });
          const next = nextRing(ctx.now(), { hour, minute, days });
          const data = {
            alarm_set: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
            id,
            repeats: device.daysText(days),
            ...(next ? { rings: next.at, rings_in: next.in } : {}),
            undo: { tool: TOOL_NAMES.alarmDelete, id },
          };
          return { text: JSON.stringify(data), data };
        },
      },
      {
        name: TOOL_NAMES.alarmDelete,
        description: 'Delete an alarm by its id (see device_alarms). Ask which one when it is ambiguous.',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
        run: async (args) => {
          check('alarms');
          const id = typeof args['id'] === 'string' && args['id'] !== '' ? args['id'] : undefined;
          if (id === undefined) throw new DeviceError('id is missing.');
          const known = await device.listAlarms(ctx);
          if (!known.some((alarm) => alarm.id === id))
            throw new DeviceError(`There is no alarm with id ${id}.`);
          await device.deleteAlarm(ctx, id);
          const data = { deleted: id };
          return { text: JSON.stringify(data), data };
        },
      },
    );
  }

  if (grants.has('calls')) {
    changing.push(
      {
        name: TOOL_NAMES.callsRecent,
        description:
          "Read the phone's call history: the last calls with their direction (in or out), whether a call was " +
          "missed, the other party's number and name when the source has it, when the call started, and how " +
          'long it ran. Newest first; limit says how many calls (1 to 100, default 20).',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: 'how many calls to read, 1 to 100; the default is 20' },
          },
          additionalProperties: false,
        },
        run: async (args) => {
          check('calls');
          const limit = Math.min(100, Math.max(1, Math.round(optionalNumber(args, 'limit') ?? 20)));
          const data = await device.getCallHistory(ctx, limit);
          return { text: JSON.stringify(data), data };
        },
      },
      {
        name: TOOL_NAMES.callCurrent,
        description:
          'Read the call that is live on the phone right now: its state (active, ringing, held, dialing, ' +
          'waiting, connecting, disconnecting), direction, the other party, and how long it has run. A one-time ' +
          'look, not a subscription; when several calls are live, calls[0] is the one the person means. Without ' +
          'a call source it answers source "none" with a note, not an error.',
        inputSchema: NO_ARGUMENTS,
        run: async () => {
          check('calls');
          const data = await device.getCurrentCall(ctx);
          return { text: JSON.stringify(data), data };
        },
      },
    );
  }

  const proposals: ToolDefinition[] = [
    {
      name: TOOL_NAMES.callPropose,
      description:
        'Prepare a phone call. It does NOT dial: it returns the call as a proposal, and the person places it ' +
        'themselves in the Phone app. Use it for "call Anna" or "ring 030 1234". Pass the number or the name as ' +
        'the person said it; do not guess a number.',
      inputSchema: {
        type: 'object',
        properties: { to: { type: 'string', description: 'a phone number or a contact name' } },
        required: ['to'],
        additionalProperties: false,
      },
      run: (args): ToolResult => {
        const to = requiredText(args, 'to');
        const data = {
          proposal: 'call',
          executed: false,
          to,
          would: `place a call to ${to} over the mobile network`,
          next: 'The person has to confirm and dial; nothing has been dialled.',
        };
        return { text: JSON.stringify(data), data };
      },
    },
    {
      name: TOOL_NAMES.messagePropose,
      description:
        'Prepare a text message (SMS). It does NOT send: it returns the message as a proposal, and the person ' +
        'reads it and sends it themselves in the Messaging app. Use it for "text Anna that I am late".',
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'a phone number or a contact name' },
          text: { type: 'string' },
        },
        required: ['to', 'text'],
        additionalProperties: false,
      },
      run: (args): ToolResult => {
        const to = requiredText(args, 'to');
        const text = requiredText(args, 'text');
        const data = {
          proposal: 'message',
          executed: false,
          to,
          text,
          would: `send this text message to ${to} by SMS`,
          next: 'The person has to read and send it; nothing has been sent.',
        };
        return { text: JSON.stringify(data), data };
      },
    },
  ];

  return [...reading, ...changing, ...proposals];
}

function findTorchState(ctx: DeviceContext): boolean | undefined {
  const torch = device.findTorch(ctx);
  return torch ? device.torchIsOn(ctx, torch) : undefined;
}
