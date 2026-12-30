/**
 * The agent's answer under a dim caption: who said it, when, and a button that copies it.
 *
 * **Unboxed, at the column's full width, and that is the asymmetry the surface is built on.** A bubble
 * is right for a line somebody typed and wrong for the thing the person came here to read: an answer is
 * this window's body text, and a box around it costs the measure its two side paddings while adding an
 * edge the eye crosses on every paragraph.
 *
 * The caption is the only thing on screen that says *which* agent answered, and on a transcript resumed
 * from another copy (`agentSource`) that is not a detail. Its time is the entry's own `at` in the
 * reader's timezone; an `at` the store carries as garbage drops the time rather than printing it. A
 * merged run of chunks shows the time of its first.
 *
 * **The button copies the agent's Markdown, not what is drawn.** A selection ends at its block, because
 * a block is a widget; the whole answer, tables and fences included, is what this is for.
 */

import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { _, type AgentItem, type LiveBlock, type Fragment, type PageBlock } from '@lotsman/core';

import { CSS } from './css.ts';
import { copyButton } from './code-view.ts';
import { buildFragmentCard } from './fragment-card.ts';
import { MarkdownView } from './markdown-view.ts';
import { buildMediaStrip } from './media-preview.ts';
import { mediaRefsInText } from './media-refs.ts';

export class AgentMessage {
  readonly widget = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
  readonly #view: MarkdownView;
  #text = '';
  #media: Gtk.Widget | null = null;
  #mediaKey = '';

  constructor(at: string, agentName: string, onLabel: (label: Gtk.Label) => void) {
    this.#view = new MarkdownView(onLabel);
    this.widget.append(answerHead(at, agentName, () => this.#text));
    this.widget.append(this.#view.widget);
  }

  /** Show the text as it is now. `streaming`: more of it is coming. */
  update(text: string, streaming: boolean): void {
    this.#text = text;
    this.#view.update(text, streaming);
    // Previews of the local media the answer names, under it; rebuilt only when it names others.
    const refs = mediaRefsInText(text, GLib.get_home_dir());
    const key = refs.map((ref) => ref.path).join('\n');
    if (key === this.#mediaKey) return;
    this.#mediaKey = key;
    if (this.#media) this.widget.remove(this.#media);
    this.#media = buildMediaStrip(refs);
    if (this.#media) this.widget.append(this.#media);
  }
}

/**
 * A fragment (ADR 0065). It came whole, so nothing of it changes later but its answer, which `answer` builds.
 * `follows`: right above is something of the same agent, whose caption is this one's too.
 */
export function buildFragmentMessage(
  { at, text }: AgentItem,
  fragment: Fragment,
  agentName: string,
  follows: boolean,
  answer: (block: LiveBlock | PageBlock) => Gtk.Widget,
): Gtk.Widget {
  const message = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
  if (follows) message.add_css_class(CSS.fragmentFollows);
  else message.append(answerHead(at, agentName));
  message.append(buildFragmentCard(fragment, text, answer));
  return message;
}

/** Without `text` there is no copy button: a fragment has its own. */
function answerHead(at: string, agentName: string, text?: () => string): Gtk.Widget {
  const time = GLib.DateTime.new_from_iso8601(at, null)?.to_local()?.format('%R') ?? null;
  const head = new Gtk.Box({ cssClasses: [CSS.answerHead] });
  head.append(
    new Gtk.Label({
      label: [agentName, time].filter((part): part is string => !!part).join(' · '),
      useMarkup: false,
      xalign: 0,
      cssClasses: [CSS.dim, 'caption'],
    }),
  );
  if (text) head.append(copyButton(_('Copy answer'), text));
  return head;
}
