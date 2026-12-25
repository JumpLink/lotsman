/**
 * The staged main page of ADR 0061: two directions, nine states, light and dark, from real Adwaita
 * widgets with invented German content. No session, no microphone, no voice.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/assistant-layout.ts --app gjs --outfile /tmp/assistant-layout.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/assistant-layout.gjs.mjs
 * ```
 *
 * It fills the monitor, so `--size 360x740` is the phone and `--size 1100x740` the wide window. Checks per
 * direction and state: the page fits 360 px, the talk control stands where it stood, every button is at
 * least 44 px and has a name a screen reader can say, the state is announced, an open question gives the
 * focus to no "Ja". Then what the moving control costs: frames, CPU and paint time per state, and that
 * nothing is drawn when the window is not seen or animations are off. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-<direction>-<state>-<light|dark>.png`.
 * `LOTSMAN_PROBE_LOOK=calm|chat` only shows one, with the states on the keys 1 to 9, d for dark, t to type.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { APP_CSS } from '../../src/frontends/gui/css.ts';
import { windowPngBase64 } from '../../src/frontends/gui/self-control-host.ts';
import { SCENES, type SceneName } from '../support/assistant-scenes.ts';
import {
  calmStage,
  chatStage,
  hostWindow,
  STAGE_CSS,
  type Direction,
  type Stage,
  type StageHost,
} from '../support/assistant-stage.ts';

/** The phone's width, and the least a finger needs. */
const PHONE_PX = 360;
const TARGET_PX = 44;
/** The least a known host gives its assistant's side panel. */
const NARROW_PANEL_PX = 320;
const WIDE_PX = 860;
/** A voice may be seen moving, a wait may tick; anything above is GTK's own clock left running. */
const MAX_FPS: Partial<Record<SceneName, number>> = { listening: 10, speaking: 10, question: 10 };
const REST_FPS = 2;
const PHASE_MS = Number(GLib.getenv('LOTSMAN_PROBE_PHASE_MS') ?? '4000');

// headless-run switches accessibility off; the test backend keeps names in the process, on no bus.
GLib.setenv('GTK_A11Y', 'test', true);
Adw.init();
const loop = new GLib.MainLoop(null, false);
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  if (!ok || detail) print(`${ok ? 'ok     ' : 'FAILED '} ${name}${detail ? `: ${detail}` : ''}`);
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

const display = Gdk.Display.get_default();
if (!display) throw new Error('no display: run it with headless-run');
const settings = Gtk.Settings.get_for_display(display);
installWidgetCss();
const provider = new Gtk.CssProvider();
provider.load_from_string(`${APP_CSS}\n${STAGE_CSS}`);
Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

const window = new Adw.Window({ defaultWidth: PHONE_PX, defaultHeight: 740 });
let announced = '';
const host: StageHost = {
  // Kept, not spoken: `Gtk.Accessible.announce` crashes on GTK 4.24's test backend. The product calls it.
  announce: (sentence) => (announced = sentence),
  openChats: () => {},
};
const make: Record<Direction, () => Stage> = {
  calm: () => calmStage(host),
  chat: () => chatStage(host),
};

let shown: Stage | null = null;
// GNOME calls a covered or minimised window suspended; the product adds the screen lock (`screen-lock.ts`).
window.connect('notify::suspended', () => shown?.disc?.setSeen(!window.suspended));

function open(direction: Direction): Stage {
  const stage = make[direction]();
  stage.show('rest');
  stage.setWide(window.get_width() >= WIDE_PX);
  window.content = stage.widget;
  shown = stage;
  return stage;
}

function* walk(widget: Gtk.Widget): Generator<Gtk.Widget> {
  yield widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield* walk(child);
}

function boundsOf(widget: Gtk.Widget): string {
  const [ok, rect] = widget.compute_bounds(window);
  if (!ok) return 'none';
  return [rect.get_x(), rect.get_y(), rect.get_width(), rect.get_height()].map(Math.round).join(' ');
}

async function shoot(name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  GLib.file_set_contents(`${prefix}-${name}.png`, GLib.base64_decode(await windowPngBase64(window)));
}

function checkPage(where: string, stage: Stage, scene: SceneName, at: string): void {
  const [least] = stage.widget.measure(Gtk.Orientation.HORIZONTAL, -1);
  if (window.get_width() < WIDE_PX)
    check(`${where} fits ${PHONE_PX} px`, least <= PHONE_PX, least <= PHONE_PX ? '' : `${least}`);
  const now = boundsOf(stage.talk);
  check(`${where} talk control stays`, now === at, now === at ? '' : `${at} -> ${now}`);
  check(`${where} announced`, announced !== '');
  for (const widget of walk(stage.widget)) {
    if (!(widget instanceof Gtk.Button || widget instanceof Gtk.ListBoxRow) || !widget.get_mapped()) continue;
    // The header bar's own buttons follow the theme; everything it holds is also in thumb's reach below.
    if (widget.get_ancestor(Adw.HeaderBar.$gtype)) continue;
    // The outline with its padding; `get_width()` is the content's alone.
    const [, box] = widget.compute_bounds(window);
    if (Math.min(box.get_width(), box.get_height()) < TARGET_PX)
      check(`${where} target`, false, `${widget.constructor.name} ${box.get_width()}x${box.get_height()}`);
    if (!Gtk.test_accessible_has_property(widget, Gtk.AccessibleProperty.LABEL))
      check(`${where} name`, false, widget.constructor.name);
  }
  if (scene === 'question') {
    const focus = window.get_focus();
    check(`${where} no yes in focus`, !(focus instanceof Gtk.Button && focus.label?.startsWith('Ja')));
  }
}

async function look(direction: Direction): Promise<void> {
  const stage = open(direction);
  stage.talk.grab_focus();
  await pause(300);
  let at = '';
  for (const scheme of ['light', 'dark'] as const) {
    Adw.StyleManager.get_default().colorScheme =
      scheme === 'dark' ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
    for (const scene of SCENES) {
      announced = '';
      stage.show(scene);
      await pause(260);
      at ||= boundsOf(stage.talk);
      checkPage(`${direction} ${scene} ${scheme}`, stage, scene, at);
      await shoot(`${direction}-${scene}-${scheme}`);
    }
  }
  Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_LIGHT;
  print(`${direction}: talk control at ${at} (x y width height)`);

  stage.show('rest');
  if (window.get_width() >= WIDE_PX) return;
  stage.setTyping(true);
  await pause(260);
  // The height a phone has left above its keyboard, about 300 px of 740.
  const [short] = stage.widget.measure(Gtk.Orientation.VERTICAL, PHONE_PX);
  check(`${direction} typing fits above a phone keyboard`, short <= 440, `${short} px of 440`);
  await shoot(`${direction}-typing-light`);
  stage.setTyping(false);

  const dpi = settings.gtkXftDpi;
  settings.gtkXftDpi = Math.round(dpi * 1.5);
  stage.show('question');
  await pause(300);
  const [wide] = stage.widget.measure(Gtk.Orientation.HORIZONTAL, -1);
  const [tall] = stage.widget.measure(Gtk.Orientation.VERTICAL, PHONE_PX);
  check(`${direction} text at 150 %`, wide <= PHONE_PX && tall <= 740, `needs ${wide} x ${tall} px`);
  await shoot(`${direction}-large-text-light`);
  settings.gtkXftDpi = dpi;
}

/** utime + stime of every thread, in clock ticks (100 a second on Linux). */
function cpuTicks(): number {
  const [, bytes] = GLib.file_get_contents('/proc/self/stat');
  const stat = new TextDecoder().decode(bytes);
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[11]) + Number(fields[12]);
}

async function cost(stage: Stage, name: string, limit: number): Promise<void> {
  await pause(600);
  const clock = window.get_frame_clock();
  let frames = 0;
  let from = 0;
  let paintUs = 0;
  const ids = [
    clock?.connect('before-paint', () => (from = GLib.get_monotonic_time())),
    clock?.connect('after-paint', () => {
      frames++;
      paintUs += GLib.get_monotonic_time() - from;
    }),
  ];
  const ticks = cpuTicks();
  const start = GLib.get_monotonic_time();
  await pause(PHASE_MS);
  const seconds = (GLib.get_monotonic_time() - start) / 1e6;
  for (const id of ids) if (id !== undefined) clock?.disconnect(id);
  const fps = frames / seconds;
  const cpu = (cpuTicks() - ticks) / seconds;
  check(
    `cost ${name}`,
    fps <= limit,
    `${fps.toFixed(1)} frames/s, cpu ${cpu.toFixed(1)} % of a core, ` +
      `${frames ? (paintUs / frames / 1000).toFixed(2) : '0'} ms/frame${stage.disc?.moving ? '' : ', still'}`,
  );
}

async function costs(): Promise<void> {
  const stage = open('calm');
  await pause(1500);
  for (const scene of ['rest', 'listening', 'thinking', 'speaking'] as const) {
    stage.show(scene);
    await cost(stage, scene, MAX_FPS[scene] ?? REST_FPS);
  }
  stage.disc?.setSeen(false);
  check('still when not seen', stage.disc?.moving === false);
  await cost(stage, 'speaking, not seen', 0.5);
  stage.disc?.setSeen(true);
  check('moves again when seen', stage.disc?.moving === true);
  settings.gtkEnableAnimations = false;
  stage.show('speaking');
  check('still with animations off', stage.disc?.moving === false);
  await cost(stage, 'speaking, animations off', 0.5);
  await shoot('calm-speaking-reduced-motion');
  settings.gtkEnableAnimations = true;
}

/** The talk view in another app's side panel: every state fits the narrowest one, and the control stays. */
async function inHost(): Promise<void> {
  const stage = calmStage(host, true);
  stage.show('speaking');
  window.content = hostWindow(stage);
  shown = stage;
  await pause(400);
  await shoot('host-panel-light');
  const at = boundsOf(stage.talk);
  for (const scene of SCENES) {
    stage.show(scene);
    await pause(150);
    checkPage(`panel ${scene}`, stage, scene, at);
    const [least] = stage.widget.measure(Gtk.Orientation.HORIZONTAL, -1);
    check(`panel ${scene} fits ${NARROW_PANEL_PX} px`, least <= NARROW_PANEL_PX, `needs ${least}`);
  }
}

function interactive(direction: Direction): void {
  const stage = open(direction);
  const keys = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
  let typing = false;
  keys.connect('key-pressed', (_controller, key) => {
    const char = String.fromCharCode(Gdk.keyval_to_unicode(key));
    const scene = SCENES[Number(char) - 1];
    if (scene) stage.show(scene);
    else if (char === 'd') Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_DARK;
    else if (char === 't') stage.setTyping((typing = !typing));
    else return false;
    return true;
  });
  window.add_controller(keys);
}

async function main(): Promise<void> {
  window.maximize();
  window.present();
  // The compositor's own start still sends the window frames for a moment.
  await pause(1500);
  print(`window ${window.get_width()}x${window.get_height()}`);
  const only = GLib.getenv('LOTSMAN_PROBE_LOOK');
  if (only === 'calm' || only === 'chat') {
    interactive(only);
    window.connect('close-request', () => (loop.quit(), false));
    return;
  }
  await look('calm');
  await look('chat');
  if (window.get_width() >= WIDE_PX) await inHost();
  await costs();
  print(failures ? `${failures} FAILED` : 'OK: both directions in every state');
  loop.quit();
}

main().catch((error: unknown) => {
  failures++;
  print(`probe failed: ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
// Not `run()`: the bundle is a promise job itself, and a loop nested in one never settles another.
await loop.runAsync();
imports.system.exit(failures === 0 ? 0 : 1);
