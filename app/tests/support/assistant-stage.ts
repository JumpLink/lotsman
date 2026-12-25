/**
 * The two staged directions for the main session's page (ADR 0061), from real Adwaita widgets: `calm`
 * (voice first, one question and one answer in large type) and `chat` (a messenger with a talk button).
 * Nothing here is wired to a session, a microphone or a voice. Shown and checked by
 * `probes/assistant-layout.ts`.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Graphene from '@girs/graphene-1.0';
import Gsk from '@girs/gsk-4.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

// Reached past the barrel on purpose: a staged window, built from the parts the real one will use.
import { ChatBackground } from '../../../packages/widget/src/chat-background.ts';
import { avatarOf } from '../../src/frontends/gui/session-avatar.ts';
import {
  PANEL_SCENE,
  SCENE,
  type Scene,
  type SceneName,
  type StagedSession,
  type Water,
} from './assistant-scenes.ts';

export type Direction = 'calm' | 'chat';

export const STAGE_CSS = `
.stage-talk { padding: 0; border-radius: 28px; }
.stage-talk:focus-visible { outline-width: 3px; }
.stage-state { font-weight: 700; font-size: 1.1em; }
.stage-state.is-open { color: var(--error-color); }
.stage-heard { border-radius: 22px; padding: 10px 18px; }
.stage-large { font-size: 1.75em; font-weight: 600; line-height: 1.25; }
.stage-small { font-size: 1.1em; line-height: 1.3; }
.stage-mark { border-radius: 999px; min-width: 40px; min-height: 40px; border: 3px solid var(--window-bg-color); }
.stage-mark.is-calm { background-color: var(--card-shade-color); background-color: mix(var(--window-bg-color), var(--window-fg-color), 0.16); }
.stage-mark.is-open { background-color: var(--error-bg-color); color: var(--error-fg-color); }
.stage-mark.is-warn { background-color: var(--warning-bg-color); color: var(--warning-fg-color); }
.stage-answers button { padding: 10px 8px; font-size: 1.1em; }
.stage-status { font-weight: 600; }
.stage-status.is-open { color: var(--error-color); }
.stage-bubble-text { font-size: 1.12em; }
.stage-dock { border-radius: 32px; padding: 6px; }
.stage-strip-name { font-size: 0.85em; }
`;

/** The repository's own icon, not the theme's: an installed Lotsman may still bring an older one. */
const BOAT = 'data/icons/hicolor/symbolic/apps/eu.jumplink.Lotsman-symbolic.svg';

/** How often the water may move: a voice needs to be seen, a wait only needs to be alive. */
const FRAME_MS: Record<Water, number> = { still: 0, grey: 0, wait: 1000, hear: 125, speak: 125 };

function rgba(text: string): Gdk.RGBA {
  const color = new Gdk.RGBA();
  color.parse(text);
  return color;
}
const GREY = rgba('rgba(128,128,128,0.35)');
const FOAM = rgba('rgba(255,255,255,0.28)');
const DEEP = rgba('rgba(255,255,255,0.18)');
const WHITE = rgba('#ffffff');

/**
 * The pilot boat of the app icon on water that moves with the voice. A few plain shapes per frame, and
 * no frame at all without a reason: a timer of its own at 8 frames a second at most, never GTK's 60, and
 * none while the state is still, the widget is not on screen, nobody can see the window or animations
 * are switched off.
 */
export const BoatDisc = GObject.registerClass(
  { GTypeName: 'LotsmanProbeBoatDisc' },
  class BoatDisc extends Gtk.Widget {
    private water: Water = 'still';
    private level = 0;
    private phase = 0.6;
    private timer = 0;
    private seen = true;
    private readonly boat: Gtk.IconPaintable;
    /** Frames asked for, so the probe can hold the state against them. */
    steps = 0;

    constructor(private readonly size: number) {
      super({ widthRequest: size, heightRequest: size, halign: Gtk.Align.CENTER, canTarget: false });
      this.boat = Gtk.IconPaintable.new_for_file(Gio.File.new_for_path(BOAT), Math.round(size * 0.42), 1);
      this.connect('map', () => this.pace());
      this.connect('unmap', () => this.pace());
    }

    show_(water: Water): void {
      this.water = water;
      this.level = water === 'hear' ? 0.55 : water === 'speak' ? 0.8 : 0;
      this.pace();
      this.queue_draw();
    }

    /** From the window: false while it is locked, covered or suspended. */
    setSeen(seen: boolean): void {
      this.seen = seen;
      this.pace();
    }

    get moving(): boolean {
      return this.timer !== 0;
    }

    private pace(): void {
      if (this.timer) GLib.source_remove(this.timer);
      this.timer = 0;
      const every = FRAME_MS[this.water];
      const allowed = Gtk.Settings.get_default()?.gtkEnableAnimations ?? true;
      if (!every || !this.seen || !allowed || !this.get_mapped()) return;
      this.timer = GLib.timeout_add(GLib.PRIORITY_LOW, every, () => {
        this.steps++;
        this.phase += every === 1000 ? 0.5 : 0.45;
        // A staged voice: two slow waves on top of each other look like syllables. The product reads the level.
        if (every !== 1000)
          this.level = 0.45 + 0.35 * Math.sin(this.phase * 1.3) * Math.cos(this.phase * 0.4);
        this.queue_draw();
        return GLib.SOURCE_CONTINUE;
      });
    }

    private wave(height: number, amplitude: number, shift: number): Gsk.Path {
      const s = this.size;
      const path = new Gsk.PathBuilder();
      path.move_to(0, s);
      path.line_to(0, height + amplitude * Math.sin(shift));
      const parts = 12;
      for (let n = 1; n <= parts; n++)
        path.line_to((s * n) / parts, height + amplitude * Math.sin(shift + (n / parts) * Math.PI * 2.2));
      path.line_to(s, s);
      path.close();
      return path.to_path();
    }

    override vfunc_snapshot(snapshot: Gtk.Snapshot): void {
      const s = this.size;
      const box = new Graphene.Rect().init((this.get_width() - s) / 2, 0, s, s);
      const accent = Adw.StyleManager.get_default().get_accent_color_rgba();
      const grey = this.water === 'grey';
      const loud = this.level * s * 0.045;
      const calm = s * 0.018;
      const lift = (calm + loud) * Math.sin(this.phase + Math.PI * 1.1);

      snapshot.save();
      snapshot.translate(new Graphene.Point({ x: box.get_x(), y: 0 }));
      const disc = new Graphene.Rect().init(0, 0, s, s);
      const round = new Gsk.RoundedRect();
      round.init_from_rect(disc, s / 2);
      snapshot.push_rounded_clip(round);
      snapshot.append_color(grey ? GREY : accent, disc);
      const fill = Gsk.FillRule.WINDING;
      snapshot.append_fill(this.wave(s * 0.66, calm + loud, this.phase + 1.4), fill, DEEP);
      snapshot.save();
      const icon = Math.round(s * 0.42);
      snapshot.translate(new Graphene.Point({ x: (s - icon) / 2, y: s * 0.29 + lift }));
      this.boat.snapshot_symbolic(snapshot, icon, icon, [grey ? this.get_color() : WHITE]);
      snapshot.restore();
      snapshot.append_fill(this.wave(s * 0.7, calm + loud, this.phase), fill, FOAM);
      snapshot.pop();
      snapshot.restore();
    }
  },
);
export type BoatDisc = InstanceType<typeof BoatDisc>;

const HEARD = ['lotsman-bubble-user', 'stage-heard'];

function setName(widget: Gtk.Widget, name: string): void {
  widget.update_property([Gtk.AccessibleProperty.LABEL], [name]);
}

function clear(box: Gtk.Box): void {
  for (let child = box.get_first_child(); child; child = box.get_first_child()) box.remove(child);
}

function text(label: string, cssClasses: string[], xalign = 0): Gtk.Label {
  return new Gtk.Label({ label, cssClasses, xalign, wrap: true, wrapMode: Pango.WrapMode.WORD_CHAR });
}

/** A round icon button that keeps the 48 px a thumb needs. */
function roundButton(iconName: string, name: string, onClick: () => void): Gtk.Button {
  const button = new Gtk.Button({
    iconName,
    tooltipText: name,
    cssClasses: ['circular'],
    valign: Gtk.Align.END,
    widthRequest: 48,
    heightRequest: 48,
  });
  setName(button, name);
  button.connect('clicked', onClick);
  return button;
}

function avatar(session: StagedSession): Gtk.Widget {
  const image = new Gtk.Image({
    iconName: session.icon,
    pixelSize: 20,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
    cssClasses: ['lotsman-avatar', avatarOf(session.id).color],
  });
  const picture = new Gtk.Overlay({
    child: image,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
  });
  if (session.state === 'running' || session.state === 'waiting')
    picture.add_overlay(
      new Gtk.Label({
        label: session.state === 'waiting' ? '?' : '',
        halign: Gtk.Align.END,
        valign: Gtk.Align.END,
        cssClasses: ['lotsman-badge', `is-${session.state}`],
      }),
    );
  return picture;
}

function sessionRow(session: StagedSession): Gtk.ListBoxRow {
  const words = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.CENTER });
  words.append(
    new Gtk.Label({
      label: session.name,
      xalign: 0,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: ['lotsman-session-title'],
    }),
  );
  words.append(
    new Gtk.Label({
      label: session.word,
      xalign: 0,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: ['caption', 'lotsman-activity', `is-${session.state}`],
    }),
  );
  const line = new Gtk.Box({
    spacing: 12,
    marginStart: 12,
    marginEnd: 12,
    marginTop: 6,
    marginBottom: 6,
  });
  line.append(avatar(session));
  line.append(words);
  const row = new Gtk.ListBoxRow({ child: line, sensitive: session.state !== 'unknown' });
  // One sentence per row, so a swipe reads "Kalender testen, wartet auf dich" and not five parts.
  setName(row, `${session.name}, ${session.word}`);
  return row;
}

export interface StageHost {
  /** Told to a screen reader when the state changes; the probe counts it. */
  announce(sentence: string): void;
  openChats(): void;
}

/** What the probe needs from either direction. */
export interface Stage {
  readonly widget: Gtk.Widget;
  readonly talk: Gtk.Button;
  readonly disc: BoatDisc | null;
  show(scene: SceneName): void;
  setWide(wide: boolean): void;
  setTyping(typing: boolean): void;
}

function questionButtons(scene: Scene): Gtk.Widget {
  const box = new Gtk.Box({ spacing: 12, homogeneous: true, cssClasses: ['stage-answers'] });
  const no = new Gtk.Button({ label: 'Nein', cssClasses: ['pill'], heightRequest: 56 });
  const yes = new Gtk.Button({ label: 'Ja, einmal', cssClasses: ['pill'], heightRequest: 56 });
  setName(no, `Nein, ${scene.question?.text ?? ''} ablehnen`);
  setName(yes, `Ja, ${scene.question?.text ?? ''}, nur dieses eine Mal`);
  // "Nein" first and neither of them suggested: a yes is never what a stray tap or Enter gives.
  box.append(no);
  box.append(yes);
  return box;
}

function entry(): Gtk.Entry {
  const field = new Gtk.Entry({
    placeholderText: 'Schreib Lotsman …',
    hexpand: true,
    heightRequest: 48,
    secondaryIconName: 'go-up-symbolic',
    secondaryIconTooltipText: 'Senden',
  });
  setName(field, 'Nachricht an Lotsman');
  return field;
}

function header(title: Gtk.Widget, host: StageHost | null): Adw.HeaderBar {
  const bar = new Adw.HeaderBar({ titleWidget: title, showTitle: true });
  if (host) {
    const chats = new Gtk.Button({ iconName: 'view-list-symbolic', tooltipText: 'Alle Chats' });
    setName(chats, 'Alle Chats');
    chats.connect('clicked', () => host.openChats());
    bar.pack_start(chats);
  }
  const menu = new Gtk.MenuButton({ iconName: 'open-menu-symbolic', tooltipText: 'Menü' });
  setName(menu, 'Menü');
  bar.pack_end(menu);
  return bar;
}

/**
 * Direction "calm": one exchange, one control. The whole lower middle is the control, so a thumb that
 * cannot see finds it, and it never moves between states.
 *
 * `panel`: the same view inside another app's side panel. The panel has a title of its own and that app
 * has one conversation, so there is no header bar, no list of sessions and no way to other chats, only
 * the way to this chat's text.
 */
export function calmStage(host: StageHost, panel = false): Stage {
  const scenes = panel ? PANEL_SCENE : SCENE;
  const title = new Adw.WindowTitle({ title: 'Lotsman' });

  const small = text('', ['stage-small', ...HEARD], 0.5);
  small.halign = Gtk.Align.CENTER;
  small.justify = Gtk.Justification.CENTER;
  const large = text('', ['stage-large'], 0.5);
  large.justify = Gtk.Justification.CENTER;
  large.halign = Gtk.Align.CENTER;
  const words = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 16,
    valign: Gtk.Align.CENTER,
    marginStart: 16,
    marginEnd: 16,
    marginTop: 6,
    marginBottom: 6,
  });
  // Taller words scroll; they never push the control away.
  const wordsScroll = new Gtk.ScrolledWindow({
    child: words,
    vexpand: true,
    hscrollbarPolicy: Gtk.PolicyType.NEVER,
  });

  const list = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
  setName(list, 'Aufgaben');
  const below = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    marginStart: 12,
    marginEnd: 12,
  });
  if (!panel) below.append(list);

  const disc = new BoatDisc(132);
  const mark = new Gtk.Image({
    pixelSize: 20,
    halign: Gtk.Align.END,
    valign: Gtk.Align.END,
    cssClasses: ['stage-mark'],
  });
  const face = new Gtk.Overlay({ child: disc, halign: Gtk.Align.CENTER });
  face.add_overlay(mark);
  const state = new Gtk.Label({ ellipsize: Pango.EllipsizeMode.END });
  const tap = new Gtk.Label({ cssClasses: ['dim-label'], ellipsize: Pango.EllipsizeMode.END });
  const talkBox = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 2,
    valign: Gtk.Align.CENTER,
  });
  face.marginBottom = 6;
  talkBox.append(face);
  talkBox.append(state);
  talkBox.append(tap);
  const talk = new Gtk.Button({
    child: talkBox,
    hexpand: true,
    heightRequest: 196,
    cssClasses: ['flat', 'stage-talk'],
  });

  const typed = entry();
  const typing = new Gtk.Box({ spacing: 6, visible: false, marginStart: 12, marginEnd: 12 });
  typing.append(typed);
  const setTyping = (on: boolean): void => {
    typing.visible = on;
    // While somebody types the on-screen keyboard takes half the phone: the list gives way, the control stays.
    below.visible = !on || current.question !== undefined;
    if (on) typed.grab_focus();
  };
  const keyboard = roundButton('input-keyboard-symbolic', 'Schreiben', () => setTyping(!typing.visible));
  const chats = panel
    ? roundButton('format-justify-left-symbolic', 'Verlauf', () => host.openChats())
    : roundButton('view-list-symbolic', 'Alle Chats', () => host.openChats());
  const thumb = new Gtk.Box({ spacing: 6, marginStart: 12, marginEnd: 12, marginBottom: 12 });
  thumb.append(keyboard);
  thumb.append(talk);
  thumb.append(chats);

  const stage = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12, hexpand: true });
  stage.append(wordsScroll);
  stage.append(below);
  stage.append(typing);
  stage.append(thumb);
  const side = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    widthRequest: 320,
    marginEnd: 24,
    marginTop: 24,
    visible: false,
  });
  side.append(text('Aufgaben', ['heading']));
  const body = new Gtk.Box();
  body.append(new Adw.Clamp({ child: stage, maximumSize: 620, hexpand: true }));
  body.append(side);
  const view = new Adw.ToolbarView({ content: body });
  // Nothing but the name and the menu up here: what is used often is where the thumb is.
  if (!panel) view.add_top_bar(header(title, null));

  let current: Scene = SCENE.rest;
  let answers: Gtk.Widget | null = null;
  let wide = false;
  const show = (name: SceneName): void => {
    const scene = scenes[name];
    current = scene;
    state.label = scene.status;
    state.cssClasses = ['stage-state', ...(scene.mark.tone === 'open' ? ['is-open'] : [])];
    const news = scene.large === 'heard' ? scene.heard : scene.said;
    const before = scene.large === 'heard' ? '' : scene.heard;
    large.label = news;
    // The person's words wear the bubble they have in every chat, large while they are the news.
    large.cssClasses = ['stage-large', ...(scene.large === 'heard' ? HEARD : [])];
    small.label = before;
    small.visible = before !== '';
    clear(words);
    words.append(small);
    words.append(large);
    tap.label = scene.tap;
    setName(talk, scene.tap);
    mark.iconName = scene.mark.icon;
    mark.cssClasses = ['stage-mark', `is-${scene.mark.tone}`];
    disc.show_(scene.water);
    if (answers) below.remove(answers);
    answers = scene.question ? questionButtons(scene) : null;
    if (answers) below.prepend(answers);
    list.remove_all();
    // A phone shows the two that matter most; the rest is one tap away under "Alle Chats".
    for (const session of scene.sessions.slice(0, wide ? 8 : 2)) list.append(sessionRow(session));
    host.announce(scene.question ? scene.said : scene.status);
  };
  return {
    widget: view,
    talk,
    disc,
    show,
    setTyping,
    setWide: (next) => {
      if (next === wide) return;
      wide = next;
      (list.get_parent() as Gtk.Box).remove(list);
      (wide ? side : below).append(list);
      side.visible = wide;
    },
  };
}

function bubble(words: string, mine: boolean): Gtk.Widget {
  const label = text(words, [
    'stage-bubble-text',
    ...(mine ? ['lotsman-bubble', 'lotsman-bubble-user'] : []),
  ]);
  label.halign = mine ? Gtk.Align.END : Gtk.Align.START;
  if (mine) label.marginStart = 48;
  return label;
}

/**
 * Direction "chat": the chat as it is, with the assistant as a contact, its sessions as a row of faces
 * and a talk button in the composer. Closest to today's page, smaller type and a smaller target.
 */
export function chatStage(host: StageHost): Stage {
  const title = new Adw.WindowTitle({ title: 'Lotsman', subtitle: '' });

  const strip = new Gtk.Box({ spacing: 6, marginStart: 12, marginEnd: 12, marginTop: 6, marginBottom: 6 });
  const list = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['navigation-sidebar'] });
  setName(list, 'Aufgaben');
  const side = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    widthRequest: 300,
    marginTop: 12,
    visible: false,
  });
  side.append(list);

  const column = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 14,
    valign: Gtk.Align.END,
    marginStart: 16,
    marginEnd: 16,
    marginTop: 12,
    marginBottom: 12,
  });
  const scroll = new Gtk.ScrolledWindow({
    child: new Adw.Clamp({ child: column, maximumSize: 720 }),
    vexpand: true,
    hscrollbarPolicy: Gtk.PolicyType.NEVER,
  });
  const page = new Gtk.Overlay({ child: new ChatBackground(), vexpand: true });
  page.add_overlay(scroll);

  const status = new Gtk.Label({ cssClasses: ['stage-status'], ellipsize: Pango.EllipsizeMode.END });
  const typed = entry();
  typed.hasFrame = false;
  const icon = new Gtk.Image({ pixelSize: 28 });
  const talk = new Gtk.Button({
    child: icon,
    cssClasses: ['circular', 'suggested-action'],
    widthRequest: 64,
    heightRequest: 64,
    valign: Gtk.Align.CENTER,
  });
  const dock = new Gtk.Box({ spacing: 6, cssClasses: ['card', 'stage-dock'] });
  dock.append(typed);
  dock.append(talk);
  const bottom = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    marginStart: 12,
    marginEnd: 12,
    marginBottom: 12,
    marginTop: 6,
  });
  bottom.append(status);
  bottom.append(dock);

  const main = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, hexpand: true });
  main.append(strip);
  main.append(page);
  main.append(new Adw.Clamp({ child: bottom, maximumSize: 720 }));
  const body = new Gtk.Box();
  body.append(side);
  body.append(main);
  const view = new Adw.ToolbarView({ content: body });
  view.add_top_bar(header(title, host));

  const TAP_ICON: Record<Water, string> = {
    still: 'audio-input-microphone-symbolic',
    hear: 'media-playback-stop-symbolic',
    wait: 'media-playback-stop-symbolic',
    speak: 'media-playback-stop-symbolic',
    grey: '',
  };
  const show = (name: SceneName): void => {
    const scene = SCENE[name];
    title.subtitle = scene.status;
    status.label = scene.water === 'still' ? scene.tap : `${scene.status} · ${scene.tap}`;
    status.cssClasses = ['stage-status', 'caption', scene.mark.tone === 'open' ? 'is-open' : 'dim-label'];
    setName(talk, scene.tap);
    icon.iconName = TAP_ICON[scene.water] || scene.mark.icon;
    talk.cssClasses = ['circular', scene.water === 'grey' ? 'raised' : 'suggested-action'];
    clear(column);
    column.append(bubble('Was steht heute an?', true));
    column.append(bubble(SCENE.rest.said, false));
    if (scene.heard) column.append(bubble(scene.heard, true));
    if (scene.said && scene.said !== SCENE.rest.said) column.append(bubble(scene.said, false));
    if (scene.question) column.append(questionButtons(scene));
    clear(strip);
    for (const session of scene.sessions) {
      const face = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
      face.append(avatar(session));
      face.append(
        new Gtk.Label({
          label: session.name,
          maxWidthChars: 9,
          ellipsize: Pango.EllipsizeMode.END,
          cssClasses: ['stage-strip-name'],
        }),
      );
      const open = new Gtk.Button({ child: face, cssClasses: ['flat'], hexpand: true });
      setName(open, `${session.name}, ${session.word}`);
      strip.append(open);
    }
    list.remove_all();
    for (const session of scene.sessions) list.append(sessionRow(session));
    host.announce(scene.question ? scene.said : scene.status);
  };
  return {
    widget: view,
    talk,
    disc: null,
    show,
    setTyping: (on) => {
      if (on) typed.grab_focus();
    },
    setWide: (wide) => {
      side.visible = wide;
      strip.visible = !wide;
    },
  };
}

/**
 * A bookkeeping app that embeds the talk view in its side panel: the app's own page on the left, its own
 * title bar over the panel, and in it `calmStage` as a panel. Invented app, invented receipts.
 */
export function hostWindow(stage: Stage): Gtk.Widget {
  const receipts = new Adw.PreferencesGroup({ title: 'Ohne Kategorie' });
  for (const [name, detail] of [
    ['Bürobedarf', '14. März · 23,80 €'],
    ['Fahrkarte', '2. April · 41,00 €'],
    ['Fachbuch', '19. Mai · 34,90 €'],
  ] as const) {
    const row = new Adw.ActionRow({ title: name, subtitle: detail });
    row.add_suffix(new Gtk.Button({ label: 'Zuordnen', valign: Gtk.Align.CENTER }));
    receipts.add(row);
  }
  const done = new Adw.PreferencesGroup({ title: 'Zugeordnet' });
  for (const [name, detail] of [
    ['Werkzeug', 'Arbeitsmittel · 118,00 €'],
    ['Porto', 'Büro · 9,50 €'],
  ] as const)
    done.add(new Adw.ActionRow({ title: name, subtitle: detail }));
  const list = new Adw.PreferencesPage({ hexpand: true });
  list.add(receipts);
  list.add(done);

  const heading = new Gtk.Box({
    spacing: 8,
    marginTop: 12,
    marginBottom: 12,
    marginStart: 14,
    marginEnd: 10,
  });
  heading.append(new Gtk.Image({ iconName: 'starred-symbolic', cssClasses: ['accent'] }));
  heading.append(new Gtk.Label({ label: 'Assistent', xalign: 0, hexpand: true, cssClasses: ['heading'] }));
  const close = new Gtk.Button({ iconName: 'window-close-symbolic', cssClasses: ['flat', 'circular'] });
  setName(close, 'Schließen');
  heading.append(close);
  const panel = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    widthRequest: HOST_PANEL_PX,
    hexpand: false,
  });
  panel.append(heading);
  panel.append(new Gtk.Separator());
  stage.widget.vexpand = true;
  panel.append(stage.widget);

  const body = new Gtk.Box();
  body.append(list);
  body.append(new Gtk.Separator({ orientation: Gtk.Orientation.VERTICAL }));
  body.append(panel);
  const view = new Adw.ToolbarView({ content: body });
  view.add_top_bar(new Adw.HeaderBar({ titleWidget: new Adw.WindowTitle({ title: 'Belege 2025' }) }));
  return view;
}

/** The side panel of the staged host. The narrowest one known asks for 320 px. */
export const HOST_PANEL_PX = 360;
