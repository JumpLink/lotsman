# @lotsman/device-mcp

The phone's own tools as a stdio MCP server, `lotsman-device-mcp`. An agent (Lotsman's ACP agent on
VibeOS, or any MCP client) starts it as a child process and can then read and, with a grant, change the
phone's switches.

Licence: **LGPL-3.0-or-later** (`LICENSE`, `COPYING` in this directory).

## Tools

| Tool | Kind | Needs grant |
|---|---|---|
| `device_status` | flashlight, Do Not Disturb, airplane mode, mobile data, battery saver, volumes, brightness | none (reads) |
| `device_battery` | charge, charging, time to full / left | none (reads) |
| `device_connectivity` | Wi-Fi (network) and Bluetooth (connected devices) | none (reads) |
| `device_mobile_network` | SIM, registration state, operator, signal bars, network type, roaming, mobile data | none (reads) |
| `device_alarms` | alarms with the time each next rings | none (reads) |
| `device_time` | local time, date, weekday, time zone, UTC offset | none (reads) |
| `device_storage` | home filesystem: `free_gb`, `total_gb`, `used_percent` | none (reads) |
| `device_switches` | flashlight, Wi-Fi, Bluetooth, mobile data, airplane mode, volumes, brightness at once | none (reads) |
| `device_torch_set` | flashlight on/off | `torch` |
| `device_switch_set` | Do Not Disturb, airplane mode, mobile data, battery saver | one capability per switch |
| `device_volume_set` | media, ring, alarm volume (level, up/down, mute) | `volume` |
| `device_brightness_set` | screen brightness | `brightness` |
| `device_radio_set` | Wi-Fi, Bluetooth | `wifi`, `bluetooth` |
| `device_alarm_add`, `device_alarm_delete` | alarms in the Clock | `alarms` |
| `device_calls_recent` | the call history: direction, missed, other party, start, duration | `calls` |
| `device_call_current` | the live call: state, direction, other party, duration so far | `calls` |
| `device_call_propose`, `device_message_propose` | **proposals only** | none |

Calls are the one read behind a grant: the history and the live call are personal data. Calls and SMS
still never *happen* here. The two proposal tools return what would be done, with `executed: false`;
the person places the call or sends the text in the Phone and Messaging apps. No code path in this
package dials or sends.

## The grant

Without a grant the server only reads — and the call reads need the `calls` capability with it. A tool
that changes the phone is served only for a capability named at start, and each call checks it again:

```sh
lotsman-device-mcp                              # read-only, no call reads
lotsman-device-mcp --grant torch,volume         # these two may change things
LOTSMAN_DEVICE_GRANTS=alarms lotsman-device-mcp
```

Capabilities: `torch`, `do_not_disturb`, `airplane_mode`, `mobile_data`, `battery_saver`, `volume`,
`brightness`, `wifi`, `bluetooth`, `alarms`, `calls`. A wildcard or an unknown name stops the server at
start: a grant that cannot be read is no grant.

## Where each fact comes from

The names follow VibeOS's voice assistant Vibe: logind (`Session.SetBrightness` for the torch LED),
`org.gnome.SettingsDaemon.Rfkill` (airplane mode), NetworkManager (Wi-Fi, mobile data), ModemManager
(the modem: SIM, registration state, operator, signal, network type), power-profiles-daemon
(battery saver), BlueZ, UPower, `vibeos.Shell` (brightness), `vibeos.Clock.Alarms`, GSettings for Do Not
Disturb and the ring and alarm volumes, `wpctl` for the media volume, the system clock for `device_time`,
Gio's filesystem info for `device_storage`, `org.gnome.SettingsDaemon.Power.Screen` for the brightness in
`device_switches`.

`device_time`, `device_storage` and `device_switches` always answer with every field: a source this phone
does not have leaves its field `null` — only the time zone falls back to the UTC offset — instead of
failing the tool.

`device_mobile_network` reads only its named fields out of ModemManager's answer: the identifiers that
answer also carries (IMEI, IMSI, ICCID, the own number) never reach a reply. A phone without a modem,
or one whose ModemManager does not answer, gets an in-band note instead of an error.

Without the Clock service the alarms live in GNOME Clocks instead: `org.gnome.clocks`' `alarms` key.
Alarms are read and written at any time, also while GNOME Clocks runs: Atoll's Clocks
(gnome-clocks >= 51.0-1+atoll3) picks up the change while running, and upstream GNOME Clocks
without that fork may overwrite it on its next save.

The calls fall back the same way. The history comes from `vibeos.Dialer.Calls`' `GetCallLog` while the
Dialer service runs, and otherwise from GNOME Calls' `records.db`, opened read-only. The live call
comes from the Dialer's `Calls` property, and otherwise from `org.gnome.Calls`' ObjectManager. Without
either source both call tools answer in-band with `source: "none"` and a note, not an error.

## Tests

```sh
gjsify workspace @lotsman/device-mcp test
```

Every tool runs against a **private** `dbus-daemon --session` with small GJS mock services, a temporary
LED directory, a private GSettings schema on a memory backend and a fake `wpctl`. The tests never touch
the real session or system bus. Needs `dbus-daemon` and `glib-compile-schemas`.

The mocks encode what the source of Vibe says, not what a phone was measured to do. The real services
on the OnePlus 6T are unverified until measured there.

## Build

```sh
gjsify workspace @lotsman/device-mcp build   # dist/lotsman-device-mcp.gjs.mjs
```

Messages of the server itself (help, start-up notes) are translated (`po/`, domain
`lotsman-device-mcp`); tool descriptions and results are for the model and stay English.
