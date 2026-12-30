/**
 * An HTML page in WebKitGTK with everything off that a page does not need.
 *
 * The page sits in an `<iframe sandbox="allow-scripts" srcdoc>` inside a frame document of ours, as MCP Apps
 * asks for. So `window.parent.postMessage` is its ONE channel: a script of ours in an isolated world hands the
 * messages on, and `webkit.messageHandlers` does not exist in the page's own world.
 */
import GLib from 'gi://GLib';
import WebKit from 'gi://WebKit?version=6.0';

/** The default of the MCP Apps specification (2026-01-26, where the host builds it) with 'self' taken out. */
export const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'media-src data:',
  'font-src data:',
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const WORLD = 'lotsman';
const CHANNEL = `
  addEventListener('message', (event) => {
    if (event.source !== document.getElementById('page').contentWindow) return;
    webkit.messageHandlers.page.postMessage(JSON.stringify(event.data));
  });`;

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const frameDocument = (source) => `<!doctype html><meta name="color-scheme" content="light dark">
<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style>
<iframe id="page" sandbox="allow-scripts" srcdoc="${escape(source)}"></iframe>`;

function settings(open) {
  const made = new WebKit.Settings();
  // Both off on every run, the control run too.
  made.enableWebgl = false;
  made.hardwareAccelerationPolicy = WebKit.HardwareAccelerationPolicy.NEVER;
  if (open) return made;
  for (const name of [
    'enable-webrtc',
    'enable-media-stream',
    'enable-mediasource',
    'enable-encrypted-media',
    'enable-html5-database',
    'enable-html5-local-storage',
    'enable-page-cache',
    'enable-dns-prefetching',
    'enable-developer-extras',
    'javascript-can-open-windows-automatically',
    'javascript-can-access-clipboard',
    'allow-file-access-from-file-urls',
    'allow-universal-access-from-file-urls',
    'allow-top-navigation-to-data-urls',
  ])
    if (made.find_property?.(name) !== null) made.set_property(name, false);
  return made;
}

/**
 * `request.webkit`: `shut` (default); `guard`, the page as top document held by the navigation guard alone;
 * or `open`, the control run without any of it.
 */
export function build(request, say) {
  const open = request.webkit === 'open' || request.webkit === 'guard';
  const session = WebKit.NetworkSession.new_ephemeral();
  const pressure = WebKit.MemoryPressureSettings.new();
  if (request.webLimitMb) {
    pressure.set_memory_limit(request.webLimitMb);
    pressure.set_kill_threshold(1);
    pressure.set_strict_threshold(0.8);
    pressure.set_conservative_threshold(0.6);
    pressure.set_poll_interval(1);
  }
  const context = new WebKit.WebContext({ memoryPressureSettings: pressure });
  const content = new WebKit.UserContentManager();
  const world = open ? null : WORLD;
  content.connect('script-message-received::page', (_content, value) => {
    // A string and nothing else; Lotsman parses and checks it, as it does with an agent's.
    if (value.is_string()) say('message', { data: JSON.parse(value.to_string()) });
  });
  content.register_script_message_handler('page', world);
  if (!open) {
    // A second lock on the network where bubblewrap is missing: every request goes to a proxy that is not there.
    session.set_proxy_settings(
      WebKit.NetworkProxyMode.CUSTOM,
      WebKit.NetworkProxySettings.new('http://127.0.0.1:1', null),
    );
    content.add_script(
      WebKit.UserScript.new_for_world(
        CHANNEL,
        WebKit.UserContentInjectedFrames.TOP_FRAME,
        WebKit.UserScriptInjectionTime.START,
        WORLD,
        null,
        null,
      ),
    );
  }
  const view = new WebKit.WebView({
    webContext: context,
    networkSession: session,
    userContentManager: content,
    settings: settings(open),
    ...(open ? {} : { defaultContentSecurityPolicy: CSP }),
    hexpand: true,
    vexpand: true,
  });
  const refuse = (what, uri = '') => say('refused', { what, uri: uri.slice(0, 120) });
  if (request.webkit !== 'open') {
    let first = true;
    view.connect('decide-policy', (_view, decision, type) => {
      if (type === WebKit.PolicyDecisionType.RESPONSE) return false;
      const action = decision.get_navigation_action();
      const uri = action.get_request().get_uri();
      // Our frame document once, then its srcdoc. Everything after that is the page trying to leave.
      if (type === WebKit.PolicyDecisionType.NAVIGATION_ACTION && (first || uri === 'about:srcdoc')) {
        first = false;
        return false;
      }
      refuse('navigation', uri);
      decision.ignore();
      return true;
    });
    view.connect('create', () => null);
    view.connect('permission-request', (_view, permission) => {
      refuse('permission', permission.constructor.name);
      permission.deny();
      return true;
    });
    view.connect('run-file-chooser', (_view, chooser) => {
      refuse('file chooser');
      chooser.cancel();
      return true;
    });
    view.connect('context-menu', () => true);
    view.connect('print', () => true);
    session.connect('download-started', (_session, download) => {
      refuse('download');
      download.cancel();
    });
  }
  view.connect('web-process-terminated', (_view, reason) => {
    const { CRASHED, EXCEEDED_MEMORY_LIMIT } = WebKit.WebProcessTerminationReason;
    const why = reason === EXCEEDED_MEMORY_LIMIT ? 'memory' : reason === CRASHED ? 'crashed' : 'stopped';
    say('web-process', { why });
  });
  view.connect('notify::is-web-process-responsive', () =>
    say('web-process', { why: view.isWebProcessResponsive ? 'answers' : 'hangs' }),
  );
  view.connect('load-changed', (_view, state) => {
    if (state !== WebKit.LoadEvent.FINISHED) return;
    say('loaded');
  });
  view.load_html(open ? request.source : frameDocument(request.source), open ? 'http://page.invalid/' : null);
  return {
    widget: view,
    /** Whether the page's own thread still runs. WebKit says so by itself only after input from the person. */
    ping: () =>
      view.evaluate_javascript('1', -1, world, null, null, (_view, result) => {
        try {
          view.evaluate_javascript_finish(result);
          say('page-pong');
        } catch {}
      }),
    /** Arguments, never spliced into the script. */
    receive(message) {
      const target = open ? 'window' : "document.getElementById('page').contentWindow";
      view.call_async_javascript_function(
        `${target}.postMessage(JSON.parse(text), '*')`,
        -1,
        new GLib.Variant('a{sv}', { text: new GLib.Variant('s', JSON.stringify(message)) }),
        world,
        null,
        null,
        null,
      );
    },
  };
}
