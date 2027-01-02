/**
 * The connection for hearing through a service (ADR 0069), as core's `OpenHearingSocket` wants it.
 *
 * **Soup itself, not gjsify's `WebSocket`**: that one follows a redirect and sends the headers along, and one of
 * them is the key. Here a redirect is a failed connection, as it is for the voice. The key is in that header and
 * nowhere else, and no error of Soup is passed on.
 *
 * `imports.gi` at the first use, so that the modules around this one load on Node too.
 */

import type Gio from '@girs/gio-2.0';
import type GLib from '@girs/glib-2.0';
import type Soup from '@girs/soup-3.0';

import type { HearingSocket, OpenHearingSocket } from '@lotsman/core';

interface Gi {
  readonly versions: Record<string, string>;
  readonly Gio: typeof Gio;
  readonly GLib: typeof GLib;
  readonly Soup: typeof Soup;
}

function gi(): Gi {
  const { gi: libraries } = (globalThis as unknown as { imports: { gi: Gi } }).imports;
  libraries.versions['Soup'] = '3.0';
  return libraries;
}

/** Between two questions whether the other end is there, and the time it has for an answer. */
const PING_SECONDS = 5;

export const openHearingSocket: OpenHearingSocket = ({ url, headers }, on): HearingSocket => {
  const { Gio, GLib, Soup } = gi();
  const session = new Soup.Session();
  const cancel = new Gio.Cancellable();
  const message = new Soup.Message({ method: 'GET', uri: GLib.Uri.parse(url, GLib.UriFlags.NONE) });
  message.add_flags(Soup.MessageFlags.NO_REDIRECT);
  for (const [name, value] of Object.entries(headers)) message.get_request_headers().replace(name, value);

  let socket: Soup.WebsocketConnection | null = null;
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    const code = socket?.get_close_code();
    // No status: nobody answered. A code of 0: the connection was cut without a word.
    const status = message.get_status();
    on.closed(socket ? { code } : { status: status === Soup.Status.NONE ? undefined : status });
  };
  session.websocket_connect_async(message, null, null, GLib.PRIORITY_DEFAULT, cancel, (_session, result) => {
    try {
      socket = session.websocket_connect_finish(result);
    } catch {
      return end();
    }
    if (over) return socket.close(Soup.WebsocketCloseCode.NORMAL, null);
    // A network that is gone without a word is found by asking, also while nobody speaks.
    socket.keepalive_interval = PING_SECONDS;
    if ('keepalive_pong_timeout' in socket) socket.keepalive_pong_timeout = PING_SECONDS;
    const decoder = new TextDecoder();
    socket.connect('message', (_socket, type, data) => {
      if (!over && type === Soup.WebsocketDataType.TEXT) on.message(decoder.decode(data.toArray()));
    });
    socket.connect('error', end);
    socket.connect('closed', end);
    on.open();
  });
  return {
    send: (text) => {
      if (socket?.get_state() === Soup.WebsocketState.OPEN) socket.send_text(text);
    },
    close: () => {
      over = true;
      if (!socket) cancel.cancel();
      else if (socket.get_state() === Soup.WebsocketState.OPEN)
        socket.close(Soup.WebsocketCloseCode.NORMAL, null);
    },
  };
};
