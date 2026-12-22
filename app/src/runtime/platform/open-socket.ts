// The OpenSocket port over React Native's `WebSocket` (app-runtime design 6.6).
//
// What it promises the transport:
// - Text frames only. A binary frame is dropped.
// - Exactly one terminal event per socket: one `onclose(code, reason)`. `onerror` is never
//   called, so the transport cannot see "error then close" as two endings. React Native reports a
//   failed connection as an error event followed by a close event; the error is held and the
//   close is delivered once.
// - After `close()` no event reaches the transport.
// - `new WebSocket` throwing (a bad URL) is reported the same way, as one close on a later tick
//   (handlers are set after this function returns).
//
// What it cannot learn. React Native does not expose the HTTP status of a refused upgrade, so a
// relay 404 or 410 at the upgrade looks like any other failure: code 1006 and an empty reason. This
// adapter never reports the reasons `gone` or `not_found` for a connection that failed. The
// transport reads such a close as the network, and a "space is gone" verdict comes only from a
// verified tombstone. A close frame the relay sent on an open connection is passed on as it came
// (code and reason), because the transport maps its closed set of reasons (relay-frames
// `closeReasonOf`). Nothing here logs a URL, a frame or a reason.

import type { OpenSocket, RelaySocket } from '@buridan/core';
import { log } from './log';

/** The WebSocket close code for an abnormal closure; also the generic code of a failed connection. */
const ABNORMAL = 1006;
const OPEN = 1;
const MAX_REASON = 123;

type WsEvent = { data?: unknown; code?: unknown; reason?: unknown };
type WsLike = {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((e: WsEvent) => void) | null;
  onerror: ((e: WsEvent) => void) | null;
  onclose: ((e: WsEvent) => void) | null;
  send(data: string): void;
  close(): void;
};

export const rnOpenSocket: OpenSocket = (url: string): RelaySocket => {
  const socket: RelaySocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: () => {
      throw new Error('socket not open');
    },
    close: () => undefined,
  };

  let ws: WsLike;
  try {
    const Ctor = (globalThis as unknown as { WebSocket: new (u: string) => WsLike }).WebSocket;
    ws = new Ctor(url);
  } catch {
    log('socket_failed');
    // The caller sets its handlers after this returns; report on the next tick, once.
    setTimeout(() => socket.onclose?.(ABNORMAL, ''), 0);
    return socket;
  }

  let ended = false;
  let failed = false;
  let opened = false;

  const detach = (): void => {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
  };

  ws.onopen = () => {
    if (ended) return;
    opened = true;
    log('socket_opened');
    socket.onopen?.();
  };
  ws.onmessage = (e) => {
    if (ended || typeof e.data !== 'string') return;
    socket.onmessage?.(e.data);
  };
  ws.onerror = () => {
    // Held: the close that follows is the one ending.
    failed = true;
  };
  ws.onclose = (e) => {
    if (ended) return;
    ended = true;
    let code = ABNORMAL;
    let reason = '';
    if (!failed) {
      if (
        typeof e.code === 'number' &&
        Number.isInteger(e.code) &&
        e.code >= 1000 &&
        e.code <= 4999
      ) {
        code = e.code;
      }
      if (typeof e.reason === 'string') reason = e.reason.slice(0, MAX_REASON);
    }
    log(failed || !opened ? 'socket_failed' : 'socket_closed');
    detach();
    socket.onclose?.(code, reason);
  };

  socket.send = (text: string) => {
    if (ended || ws.readyState !== OPEN) throw new Error('socket not open');
    ws.send(text);
  };
  socket.close = () => {
    if (ended) return;
    ended = true;
    detach();
    try {
      ws.close();
    } catch {
      // Already closing.
    }
  };
  return socket;
};
