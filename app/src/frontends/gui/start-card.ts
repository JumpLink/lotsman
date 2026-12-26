/**
 * A proposed start as a card on the main session's page (ADR 0061, point 3.4): what would start, No and Yes that look
 * the same, and the way to the full card, where everything can be changed first.
 */
import Gtk from '@girs/gtk-4.0';

import {
  displayCwd,
  mcpTitle,
  permissionModeDescription,
  permissionModeName,
  type NewSessionSpec,
} from '@lotsman/core';
import { buildConfirmationCard, CSS as WIDGET_CSS } from '@lotsman/widget';

import { _ } from '../../i18n.ts';

/** More of the first message is on the full card: here it would push the answers off a phone. */
const MESSAGE_MAX = 240;

export interface StartCard {
  readonly spec: NewSessionSpec;
  /** The agent as the person knows it, and the model in the agent's words or as it was asked for. */
  readonly agent: string;
  readonly model: string | null;
  readonly prompt: string;
  readonly asksFor: readonly string[];
  readonly home: string | null;
}

export function buildStartCard(
  start: StartCard,
  on: { readonly answer: (yes: boolean) => void; readonly full: () => void },
): Gtk.Widget {
  const { spec, prompt, asksFor } = start;
  const message = prompt.trim();
  const at = new Date();
  const card = buildConfirmationCard(
    {
      id: 'start',
      scope: 'window',
      createdAt: at.toISOString(),
      status: 'pending',
      action: {
        kind: 'start-session',
        summary: _('Start a new session?'),
        details: [
          { label: _('Agent'), value: [start.agent, start.model, spec.effort].filter(Boolean).join(' · ') },
          {
            label: spec.worktree ? _('In a folder of its own, made from') : _('Folder'),
            value: displayCwd(spec.cwd, start.home),
          },
          {
            label: _('Permissions'),
            value: `${permissionModeName(spec.mode)}: ${permissionModeDescription(spec.mode)}`,
          },
          ...(asksFor.length > 0
            ? [
                {
                  label: _('Wants MCP servers the asking session does not have'),
                  value: asksFor.map(mcpTitle).join(', '),
                },
              ]
            : []),
          {
            label: _('First message'),
            value: message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX).trimEnd()} …` : message,
          },
        ],
      },
    },
    at,
    (_id, yes) => on.answer(yes),
    true,
  );
  const full = new Gtk.Button({
    label: _('Show everything'),
    cssClasses: ['flat', WIDGET_CSS.cardQuietAction],
  });
  full.set_focus_on_click(false);
  full.connect('clicked', on.full);
  if (card instanceof Gtk.Box) card.append(full);
  return card;
}
