/**
 * The strip about interrupted sessions (ADR 0045): that they go on, with a way to stop them all; after a
 * quit, the offer to go on; the one question about Auto; those that stand still; and a question that was lost with
 * its session. It draws `ContinueView` and reports taps. When what runs the sessions is gone, that is all it says.
 *
 * **Never a `Gio.Action`.** A window's actions are on the session bus, where an agent could activate them;
 * the Auto question grants something, so only its own buttons answer it. No button there is suggested
 * and none takes the focus (guardrail 2).
 */

import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { createFolderLabel } from '@lotsman/core';

import type { ContinueView, StandingView } from '../../core/continue-sessions.ts';
import { _, _n, fmt } from '../../i18n.ts';
import { CSS } from './css.ts';

export interface ContinueStripActions {
  readonly onContinue: () => void;
  readonly onDecline: () => void;
  readonly onStop: () => void;
  readonly onDismiss: () => void;
  /** `always`: also after every later restart. */
  readonly onAuto: (answer: 'no' | 'yes' | 'always') => void;
  /** The sessions that stand still: go on with them, leave them so, or look at one. */
  readonly onGoOnStanding: () => void;
  readonly onDismissStanding: () => void;
  readonly onOpenStanding: (id: string) => void;
  readonly onRestartApp: () => void;
  readonly onOpenLost: (id: string) => void;
  readonly onDismissLost: (id: string) => void;
  /** Create the folder of that session again and go on with it. */
  readonly onFolderLost: (id: string) => void;
}

/** One card: text over its buttons, so it holds at the phone's 360 px. */
export class Card {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    cssClasses: ['card', CSS.continueCard],
    visible: false,
  });
  readonly #title = new Gtk.Label({ xalign: 0, wrap: true, cssClasses: ['heading'] });
  readonly #body = new Gtk.Label({
    xalign: 0,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    cssClasses: ['caption'],
  });

  /**
   * `stacked`: one button per row, for labels a narrow sidebar would cut off side by side. `first` has a row of
   * its own above the others.
   */
  constructor(buttons: readonly Gtk.Button[], stacked = false, first?: Gtk.Button) {
    const row = new Gtk.Box({
      orientation: stacked ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      homogeneous: true,
    });
    for (const button of buttons) row.append(button);
    for (const child of [this.#title, this.#body, ...(first ? [first] : []), row]) this.widget.append(child);
  }

  /** `null` hides it. */
  show(text: { readonly title: string; readonly body: string } | null): void {
    this.widget.visible = text !== null;
    if (!text) return;
    if (this.#title.label !== text.title) this.#title.label = text.title;
    if (this.#body.label !== text.body) this.#body.label = text.body;
    this.#body.visible = text.body !== '';
  }
}

export function button(label: string, onClicked: () => void, focusOnClick = true): Gtk.Button {
  const made = new Gtk.Button({ label, focusOnClick, canShrink: true });
  made.connect('clicked', onClicked);
  return made;
}

export class ContinueStrip {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    marginTop: 8,
    marginBottom: 8,
    marginStart: 8,
    marginEnd: 8,
    visible: false,
  });
  readonly #offer: Card;
  readonly #progress: Card;
  readonly #auto: Card;
  readonly #standing: Card;
  readonly #standingGoOn: Gtk.Button;
  readonly #standingOpen: Gtk.Button;
  /** The session the notice opens. */
  #standingId = '';
  readonly #hostGone: Card;
  readonly #lost: Card;
  readonly #lostFolder: Gtk.Button;
  /** Whose question the card shows. */
  #lostId = '';

  readonly #overChat: boolean;

  /** `overChat`: it stands over a conversation, where there is room for one thing to decide, not two. */
  constructor(actions: ContinueStripActions, overChat = false) {
    this.#overChat = overChat;
    this.#offer = new Card(
      [button(_('Not Now'), actions.onDecline), button(_('Continue All'), actions.onContinue)],
      true,
    );
    this.#progress = new Card(
      [button(_('Stop All'), actions.onStop), button(_('OK'), actions.onDismiss)],
      true,
    );
    this.#auto = new Card(
      [
        button(_('Stay in Manual'), () => actions.onAuto('no'), false),
        button(_('Use Auto'), () => actions.onAuto('yes'), false),
        button(_('Always'), () => actions.onAuto('always'), false),
      ],
      true,
    );
    this.#standingGoOn = button(_('Continue All'), actions.onGoOnStanding);
    this.#standingOpen = button(_('Open'), () => actions.onOpenStanding(this.#standingId));
    this.#standing = new Card(
      [button(_('Dismiss'), actions.onDismissStanding), this.#standingOpen, this.#standingGoOn],
      true,
    );
    this.#hostGone = new Card([button(_('Restart Lotsman'), actions.onRestartApp)], true);
    this.#lostFolder = button(createFolderLabel(), () => actions.onFolderLost(this.#lostId));
    // The sidebar is too narrow for it on one line.
    const label = this.#lostFolder.get_child();
    if (label instanceof Gtk.Label)
      label.set({ ellipsize: Pango.EllipsizeMode.NONE, wrap: true, justify: Gtk.Justification.CENTER });
    this.#lost = new Card(
      [
        button(_('Dismiss'), () => actions.onDismissLost(this.#lostId)),
        button(_('Open'), () => actions.onOpenLost(this.#lostId)),
      ],
      false,
      this.#lostFolder,
    );
    for (const card of [this.#hostGone, this.#auto, this.#offer, this.#standing, this.#lost, this.#progress])
      this.widget.append(card.widget);
  }

  /** `hostGone`: what runs the sessions ended, and so many worked; `null` while it is there. */
  show(view: ContinueView, hostGone: number | null = null): void {
    this.#hostGone.show(hostGone === null ? null : hostGoneText(hostGone));
    if (hostGone !== null) {
      // Everything else is about sessions nobody can reach now.
      for (const card of [this.#auto, this.#offer, this.#standing, this.#lost, this.#progress])
        card.show(null);
      this.widget.visible = true;
      return;
    }
    const { standing } = view;
    // No more cards at once than a small window has room for; the notice waits for what the person decides first.
    const decides = this.#overChat
      ? view.auto !== null || view.offered > 0
      : view.auto !== null && view.progress !== null;
    this.#standingId = standing?.first ?? '';
    this.#standingGoOn.visible = standing?.canGoOn === true;
    this.#standingOpen.visible = standing?.canGoOn === false;
    this.#standing.show(standing && !decides ? standingText(standing) : null);
    this.#offer.show(view.offered > 0 ? offerText(view.offered, view.offeredAuto) : null);
    this.#progress.show(view.progress ? progressText(view.progress) : null);
    this.#auto.show(view.auto ? autoText(view.auto) : null);
    // Going on with those that stand still tells them that their question got no answer, so it comes first.
    const busy = standing !== null || (this.#overChat && decides);
    const [lost] = busy ? [] : view.lost;
    this.#lostId = lost?.id ?? '';
    this.#lostFolder.visible = lost?.folder === true;
    this.#lost.show(lost ? lostText(lost, view.lost.length - 1) : null);
    this.widget.visible =
      view.offered > 0 ||
      view.progress !== null ||
      view.auto !== null ||
      standing !== null ||
      lost !== undefined;
  }
}

const hostGoneText = (count: number) => ({
  title:
    count === 0
      ? _('No session can work right now')
      : fmt(_n('{count} session stands still', '{count} sessions stand still', count), { count }),
  body: _(
    'The part of Lotsman that runs the sessions ended unexpectedly. It normally starts again within a minute, and they go on by themselves. If it does not, restart Lotsman.',
  ),
});

const standingText = ({ titles, why, auto }: StandingView) => ({
  title: fmt(_n('{count} session stands still', '{count} sessions stand still', titles.length), {
    count: titles.length,
  }),
  body: [
    standingReason(why, titles.length),
    titles.join(' · '),
    ...(auto ? [_('Those that ran in Auto go on in Auto.')] : []),
  ].join('\n'),
});

function standingReason(why: StandingView['why'], count: number): string {
  if (why === 'crash')
    return _n(
      'Lotsman ended unexpectedly more than once while it was going on with it.',
      'Lotsman ended unexpectedly more than once while it was going on with them.',
      count,
    );
  if (why === 'old')
    return _n('It was cut off more than a day ago.', 'They were cut off more than a day ago.', count);
  return _n(
    'Lotsman could not go on with it. The reason is in its chat.',
    'Lotsman could not go on with them. The reason is in each chat.',
    count,
  );
}

/** One at a time: with ten of them the list below would be pushed off a phone's screen. */
const lostText = ({ title, asked, why, folder }: ContinueView['lost'][number], more: number) => ({
  title: fmt(_('A question from “{title}” was not answered'), { title }),
  body: [
    fmt(_('It had asked: {question}'), { question: asked }),
    why,
    ...(folder ? [_('Lotsman can create it again, but it will be empty.')] : []),
    ...(more > 0
      ? [
          fmt(_n('{count} more question after this one', '{count} more questions after this one', more), {
            count: more,
          }),
        ]
      : []),
  ].join('\n'),
});

const offerText = (count: number, auto: boolean) => ({
  title: fmt(_n('{count} session was interrupted', '{count} sessions were interrupted', count), { count }),
  body: [
    _('They were still working when you quit Lotsman.'),
    ...(auto ? [_('Those that ran in Auto go on in Auto.')] : []),
  ].join(' '),
});

const progressText = ({
  started,
  total,
  shortOfMemory,
  oneAtATime,
  auto,
}: NonNullable<ContinueView['progress']>) => ({
  title: fmt(
    _n('Going on with {count} interrupted session', 'Going on with {count} interrupted sessions', total),
    {
      count: total,
    },
  ),
  body: [
    ...(started >= total
      ? []
      : [
          shortOfMemory
            ? fmt(_('{started} of {total} started. The next one waits for free memory.'), { started, total })
            : oneAtATime
              ? fmt(
                  _(
                    '{started} of {total} started. Lotsman ended unexpectedly more than once, so the others follow one at a time, a few minutes apart.',
                  ),
                  { started, total },
                )
              : fmt(_('{started} of {total} started'), { started, total }),
        ]),
    ...(auto.length > 0 ? [fmt(_('In Auto, as before: {titles}'), { titles: auto.join(' · ') })] : []),
  ].join('\n'),
});

const autoText = (titles: readonly string[]) => ({
  title: fmt(
    _n(
      '{count} session ran in Auto. Continue it in Auto?',
      '{count} sessions ran in Auto. Continue them in Auto?',
      titles.length,
    ),
    { count: titles.length },
  ),
  body: [
    titles.join(' · '),
    _('“Always” does the same after every restart. You can change it in Preferences.'),
  ].join('\n'),
});
