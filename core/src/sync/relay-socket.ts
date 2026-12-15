// The WebSocket port of the relay transport (app-runtime design 6.6). Types only: the app
// supplies `OpenSocket` over React Native's `WebSocket`, the simulation over the Worker's socket,
// and `relay-link.ts` drives it. Handlers are plain properties so a fake can fire them.
//
// Adapter contract. `onerror` ends the socket for the transport (a later `onclose` is ignored), so
// an adapter that can learn why an upgrade was refused (an HTTP 404 or 410 from the relay) reports
// it with `onclose(code, 'not_found')` or `onclose(code, 'gone')` and no `onerror`. React Native's
// `WebSocket` does not expose the status, so there a refused upgrade looks like the network.

/** One socket. The transport sets the handlers before the first event can arrive. */
export interface RelaySocket {
  onopen: (() => void) | null;
  /** A text frame. The port never delivers binary frames. */
  onmessage: ((text: string) => void) | null;
  onclose: ((code: number, reason: string) => void) | null;
  onerror: (() => void) | null;
  send(text: string): void;
  close(): void;
}

/** Opens a socket to a `ws://` or `wss://` URL. Never throws for a network fault: it reports through `onerror` and `onclose`. */
export type OpenSocket = (url: string) => RelaySocket;
