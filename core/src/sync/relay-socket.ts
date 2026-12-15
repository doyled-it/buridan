// The WebSocket port of the relay transport (app-runtime design 6.6). Types only: the app
// supplies `OpenSocket` over React Native's `WebSocket`, the simulation over the Worker's socket,
// and `relay-transport.ts` drives it. Handlers are plain properties so a fake can fire them.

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
