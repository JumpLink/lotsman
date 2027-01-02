/**
 * The page in WebKitGTK, with everything off that a page does not need.
 *
 * It sits in a frame of our own document (`frameDocument`). A script of ours in an isolated world is the only thing
 * that sees both sides: the page has no `webkit.messageHandlers`, only `parent.postMessage`.
 */

import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';
import type WebKitNs from '@girs/webkit-6.0';

import { decideNavigation, frameDocument, PAGE_FRAME, PAGE_POLICY } from '../html.ts';
import { ADDRESS_MAX_CHARS, MESSAGE_MAX_CHARS } from '../limits.ts';
import { Allowance } from '../lines.ts';
import { linkAddress, type FromViewer, type Refusal } from '../protocol.ts';

const WORLD = 'lotsman';
const HANDLER = 'page';
const LINK_HANDLER = 'link';

/** Only what comes from the frame, and only as text that is not too long to be passed on. */
const CHANNEL = `
addEventListener('message', (event) => {
  if (event.source !== document.getElementById('${PAGE_FRAME}')?.contentWindow) return;
  let text;
  try { text = JSON.stringify(event.data); } catch { return; }
  if (text === undefined) return;
  webkit.messageHandlers.${HANDLER}.postMessage(text.length > ${MESSAGE_MAX_CHARS} ? '' : text);
});`;

/**
 * A link the person pressed, in the page's own frame. It is told to the host, for nothing in here opens it. A link to a
 * place in the page is followed here: in a frame like ours it would mean another document. Looked at after the page's
 * own listeners, which may have used the press for something else.
 */
const LINKS = `
addEventListener('click', (event) => {
  if (!event.isTrusted || event.button !== 0) return;
  const link = event.composedPath().find((one) => one instanceof Element && one.matches('a[href], area[href]'));
  if (!link) return;
  setTimeout(() => {
    if (event.defaultPrevented) return;
    const href = link.getAttribute('href').trim();
    if (!href.startsWith('#')) {
      if (link.href.length <= ${ADDRESS_MAX_CHARS}) webkit.messageHandlers.${LINK_HANDLER}.postMessage(link.href);
      return;
    }
    let name = href.slice(1);
    try { name = decodeURIComponent(name); } catch {}
    const place = document.getElementById(name) ?? document.getElementsByName(name)[0];
    if (place) place.scrollIntoView();
    else if (name === '' || name === 'top') scrollTo(0, 0);
  });
}, true);`;

/**
 * An on-screen keyboard makes the window shorter, and WebKit leaves the page where it is: the field somebody types into
 * lies below the edge (measured). So a field that was in sight before stays in sight. One the person had scrolled away
 * from stays away, and one taller than the page is left alone: there is no right place for it.
 */
const KEEP_FIELD = `
let height = innerHeight;
addEventListener('resize', () => {
  const before = height;
  height = innerHeight;
  if (height >= before) return;
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  if (!field?.matches(':read-write')) return;
  const { top, bottom } = field.getBoundingClientRect();
  if (top < before && bottom > 0 && bottom - top <= height)
    field.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
});`;

/** A page may say a hundred things at once and twenty a second after that; the rest is dropped. */
const MESSAGES_AT_ONCE = 100;
const MESSAGES_PER_SECOND = 20;

/** Kept for the page until it has loaded, at most so many. */
const WAITING_MAX = 100;

/** What a page does not need. A name this WebKit does not know is left out: there is nothing to turn off then. */
const OFF = [
  'allow-file-access-from-file-urls',
  'allow-top-navigation-to-data-urls',
  'allow-universal-access-from-file-urls',
  'enable-back-forward-navigation-gestures',
  'enable-developer-extras',
  'enable-dns-prefetching',
  'enable-encrypted-media',
  // A page over the whole screen would cover the header bar that says whose it is.
  'enable-fullscreen',
  'enable-html5-database',
  'enable-html5-local-storage',
  'enable-hyperlink-auditing',
  'enable-media-stream',
  'enable-mediasource',
  'enable-page-cache',
  'enable-webgl',
  'enable-webrtc',
  'javascript-can-access-clipboard',
  'javascript-can-open-windows-automatically',
];

export interface HtmlView {
  readonly widget: Gtk.Widget;
  /** Hand a message to the page. Before it has loaded, it waits. */
  receive(message: unknown): void;
  /** Ask the page's own thread; the answer is a `pong`, or nothing. */
  ping(): void;
}

function settings(WebKit: typeof WebKitNs): WebKitNs.Settings {
  const made = new WebKit.Settings();
  made.set_hardware_acceleration_policy(WebKit.HardwareAccelerationPolicy.NEVER);
  const known = new Set(WebKit.Settings.list_properties().map((property) => property.get_name()));
  for (const name of OFF) if (known.has(name)) made.set_property(name, false);
  return made;
}

/** The network session in memory, with a second lock: every request goes to a proxy that is not there. */
function noNetwork(WebKit: typeof WebKitNs): WebKitNs.NetworkSession {
  const session = WebKit.NetworkSession.new_ephemeral();
  session.set_proxy_settings(
    WebKit.NetworkProxyMode.CUSTOM,
    WebKit.NetworkProxySettings.new('http://127.0.0.1:1', null),
  );
  return session;
}

export function htmlView(WebKit: typeof WebKitNs, html: string, say: (event: FromViewer) => void): HtmlView {
  const refused = (what: Refusal, address?: string | null): void =>
    say({
      event: 'refused',
      what,
      ...(address ? { address: address.slice(0, ADDRESS_MAX_CHARS) } : {}),
    });

  const waiting: unknown[] = [];
  let listens = false;
  const messages = new Allowance(MESSAGES_AT_ONCE, MESSAGES_PER_SECOND);
  const complaints = new Allowance(1, 1);

  const content = new WebKit.UserContentManager();
  content.connect(`script-message-received::${HANDLER}`, (_content, value) => {
    if (!messages.take(1, GLib.get_monotonic_time() / 1000)) {
      if (complaints.take(1, GLib.get_monotonic_time() / 1000)) refused('message-rate');
      return;
    }
    const text = value.is_string() ? value.to_string() : '';
    if (text === '' || text.length > MESSAGE_MAX_CHARS) {
      refused('message-size');
      return;
    }
    say({ event: 'message', data: JSON.parse(text) });
    // Who speaks can listen: an answer to the first question must not wait for the last picture.
    startListening();
  });
  content.connect(`script-message-received::${LINK_HANDLER}`, (_content, value) => {
    const address = value.is_string() ? linkAddress(value.to_string()) : null;
    if (address !== null && messages.take(1, GLib.get_monotonic_time() / 1000))
      say({ event: 'link', address });
  });
  const { ALL_FRAMES, TOP_FRAME } = WebKit.UserContentInjectedFrames;
  const { START } = WebKit.UserScriptInjectionTime;
  for (const handler of [HANDLER, LINK_HANDLER]) content.register_script_message_handler(handler, WORLD);
  content.add_script(WebKit.UserScript.new_for_world(CHANNEL, TOP_FRAME, START, WORLD, null, null));
  for (const script of [LINKS, KEEP_FIELD])
    content.add_script(WebKit.UserScript.new_for_world(script, ALL_FRAMES, START, WORLD, null, null));

  const session = noNetwork(WebKit);
  session.connect('download-started', (_session, download) => {
    refused('download', download.get_request()?.get_uri());
    download.cancel();
  });

  const view = new WebKit.WebView({
    webContext: new WebKit.WebContext(),
    networkSession: session,
    userContentManager: content,
    settings: settings(WebKit),
    defaultContentSecurityPolicy: PAGE_POLICY,
    hexpand: true,
    vexpand: true,
  });

  let started = false;
  view.connect('decide-policy', (_view, decision, type) => {
    if (type === WebKit.PolicyDecisionType.RESPONSE) return false;
    const action = (decision as WebKitNs.NavigationPolicyDecision).get_navigation_action();
    const address = action.get_request().get_uri();
    const isWindow = type === WebKit.PolicyDecisionType.NEW_WINDOW_ACTION;
    const answer = decideNavigation({ address, pressed: action.is_user_gesture(), started });
    started = true;
    // A second window is never made, wherever it would go.
    if (answer === 'go' && !isWindow) return false;
    decision.ignore();
    if (answer !== 'quiet') refused(isWindow ? 'window' : 'navigation', address);
    return true;
  });
  // Nothing returned is no window.
  view.connect('create', () => {
    refused('window');
    return null as unknown as Gtk.Widget;
  });
  view.connect('permission-request', (_view, permission) => {
    refused('permission');
    permission.deny();
    return true;
  });
  view.connect('run-file-chooser', (_view, chooser) => {
    refused('file-chooser');
    chooser.cancel();
    return true;
  });
  view.connect('enter-fullscreen', () => true);
  view.connect('context-menu', () => true);
  view.connect('print', () => true);
  view.connect('show-notification', () => true);
  view.connect('script-dialog', () => true);
  view.connect('web-process-terminated', (_view, reason) =>
    say({
      event: 'page-ended',
      why: reason === WebKit.WebProcessTerminationReason.EXCEEDED_MEMORY_LIMIT ? 'memory' : 'crashed',
    }),
  );
  view.connect('load-changed', (_view, state) => {
    if (state !== WebKit.LoadEvent.FINISHED) return;
    say({ event: 'loaded' });
    startListening();
  });

  /** As an argument, never as a part of the script. */
  function pass(message: unknown): void {
    view.call_async_javascript_function(
      `document.getElementById('${PAGE_FRAME}').contentWindow.postMessage(JSON.parse(text), '*')`,
      -1,
      new GLib.Variant('a{sv}', { text: new GLib.Variant('s', JSON.stringify(message)) }),
      WORLD,
      null,
      null,
      null,
    );
  }

  function startListening(): void {
    if (listens) return;
    listens = true;
    for (const message of waiting.splice(0)) pass(message);
  }

  view.load_html(frameDocument(html), null);
  return {
    widget: view,
    receive(message) {
      if (listens) pass(message);
      else if (waiting.length < WAITING_MAX) waiting.push(message);
    },
    ping() {
      view.evaluate_javascript('1', -1, WORLD, null, null, (_view, result) => {
        try {
          view.evaluate_javascript_finish(result);
          say({ event: 'pong', who: 'page' });
        } catch {
          // The page's process is gone, which `web-process-terminated` says.
        }
      });
    },
  };
}
