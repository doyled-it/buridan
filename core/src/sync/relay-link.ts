import type { SyncCloseReason } from './ports';
import { closeReasonOf, errorBodyReason, parseChallenge } from './relay-frames';
import type { ParsedChallenge } from './relay-frames';
import { OPS_MAX_RESPONSE_BYTES, REQUEST_TIMEOUT_MS } from './relay-http';
import type { Json, Scheduler } from './relay-http';
import type { OpenSocket, RelaySocket } from './relay-socket';

// One relay WebSocket from the inside (app-runtime design 6.6): the frame cap, the three-strikes
// rule for unparsable frames, the ping and pong liveness, and the single end of a connection. The
// sync connection and the pairing stream are both built on it. Nothing here logs, and nothing it
// raises carries a frame, a signature or an id.

/** The text ping goes out this often while the socket is open (the phone is active). */
export const PING_INTERVAL_MS = 25_000;
/** A `pong` must come this soon after a ping, or the socket is dead. */
export const PONG_WAIT_MS = 10_000;
/** This many unparsable frames in a row close the socket as `bad_request`. */
export const MAX_BAD_FRAMES = 3;
/** The longest text frame accepted (the ops batch cap of Task 7, in characters). */
export const FRAME_MAX_CHARS = OPS_MAX_RESPONSE_BYTES;

export type LinkEvent = { k: 'frame'; json: Json } | { k: 'end'; reason: SyncCloseReason };

/** Every live link of one transport, so `notifyActive` can reach them. */
export type LinkRegistry = Set<Link>;

export class Link {
  private sink: ((e: LinkEvent) => void) | null = null;
  private backlog: LinkEvent[] = [];
  private over = false;
  private bad = 0;
  private liveness = false;
  private cancelPing: (() => void) | null = null;
  private cancelPong: (() => void) | null = null;

  constructor(
    private readonly socket: RelaySocket,
    private readonly scheduler: Scheduler,
    private readonly registry: LinkRegistry,
  ) {
    registry.add(this);
    socket.onopen = null;
    socket.onmessage = (text) => this.onText(text);
    socket.onclose = (code, reason) => this.end(closeReasonOf(code, reason));
    socket.onerror = () => this.end({ kind: 'network' });
  }

  get ended(): boolean {
    return this.over;
  }

  /** Receives events from now on. Events that came while nobody listened are delivered first. */
  attach(sink: (e: LinkEvent) => void): void {
    this.sink = sink;
    while (this.sink === sink && this.backlog.length > 0) {
      sink(this.backlog.shift() as LinkEvent);
    }
  }

  /** Holds events until the next `attach`. */
  detach(): void {
    this.sink = null;
  }

  private emit(e: LinkEvent): void {
    if (this.sink === null) this.backlog.push(e);
    else this.sink(e);
  }

  /** Sends one text frame. False when the link is over or the socket refused it. Never throws. */
  send(text: string): boolean {
    if (this.over) return false;
    try {
      this.socket.send(text);
      return true;
    } catch {
      return false;
    }
  }

  /** The owner decoded a frame: the run of unparsable frames starts again. */
  markGood(): void {
    this.bad = 0;
  }

  /** The owner could not decode a frame. The third in a row ends the link as `bad_request`. */
  markBad(): void {
    if (this.over) return;
    this.bad += 1;
    if (this.bad >= MAX_BAD_FRAMES) this.end({ kind: 'bad_request' });
  }

  private onText(text: unknown): void {
    if (this.over) return;
    if (typeof text !== 'string') return this.markBad();
    if (text.length > FRAME_MAX_CHARS) return this.end({ kind: 'bad_request' });
    if (text === 'pong') {
      this.clearPong();
      this.markGood();
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return this.markBad();
    }
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return this.markBad();
    let reason: SyncCloseReason | undefined;
    try {
      reason = errorBodyReason(json as Json);
    } catch {
      return this.markBad();
    }
    if (reason !== undefined) return this.end(reason);
    this.emit({ k: 'frame', json: json as Json });
  }

  /** The relay or the network ended the link (or the owner found it unusable): one `end` event. */
  end(reason: SyncCloseReason): void {
    if (this.over) return;
    this.release();
    this.emit({ k: 'end', reason });
  }

  /** The owner lets go: no event follows, and what was queued for it is dropped. */
  close(): void {
    if (this.over) return;
    this.release();
    this.sink = null;
    this.backlog = [];
  }

  private release(): void {
    this.over = true;
    this.cancelTimers();
    this.registry.delete(this);
    this.socket.onopen = null;
    this.socket.onmessage = null;
    this.socket.onclose = null;
    this.socket.onerror = null;
    try {
      this.socket.close();
    } catch {
      // already closed
    }
  }

  // ---- liveness ----

  /** Starts the 25 s ping cycle. The challenge has arrived; the socket is up. */
  startLiveness(): void {
    if (this.over) return;
    this.liveness = true;
    this.scheduleNextPing();
  }

  /** The app became active: ping at once, unless a ping is already waiting for its pong. */
  pingNow(): void {
    if (this.over || !this.liveness || this.cancelPong !== null) return;
    this.ping();
  }

  private ping(): void {
    if (this.over) return;
    this.send('ping');
    this.cancelPong ??= this.scheduler.after(PONG_WAIT_MS, () => {
      this.cancelPong = null;
      this.end({ kind: 'network' });
    });
    this.scheduleNextPing();
  }

  private scheduleNextPing(): void {
    this.cancelPing?.();
    this.cancelPing = this.scheduler.after(PING_INTERVAL_MS, () => {
      this.cancelPing = null;
      this.ping();
    });
  }

  private clearPong(): void {
    this.cancelPong?.();
    this.cancelPong = null;
  }

  private cancelTimers(): void {
    this.cancelPing?.();
    this.cancelPing = null;
    this.clearPong();
  }
}

export type OpenedLink =
  { ok: true; link: Link; challenge: ParsedChallenge } | { ok: false; reason: SyncCloseReason };

/**
 * Opens a socket and waits for a valid `challenge`. The result is a link with liveness running and
 * no listener attached (frames that follow are held), or the reason the handshake failed: a
 * challenge that does not check out is `bad_request`, a refusal maps to its reason, a silent relay
 * is `network` after the request timeout. `abort` closes the socket at once and settles the result.
 */
export function openLink(deps: {
  openSocket: OpenSocket;
  scheduler: Scheduler;
  registry: LinkRegistry;
  url: string;
}): { result: Promise<OpenedLink>; abort(): void } {
  let abort: () => void = () => undefined;
  const result = new Promise<OpenedLink>((resolve) => {
    let socket: RelaySocket;
    try {
      socket = deps.openSocket(deps.url);
    } catch {
      resolve({ ok: false, reason: { kind: 'network' } });
      return;
    }
    const link = new Link(socket, deps.scheduler, deps.registry);
    let settled = false;
    const fail = (reason: SyncCloseReason): void => {
      if (settled) return;
      settled = true;
      cancelTimeout();
      link.close();
      resolve({ ok: false, reason });
    };
    const cancelTimeout = deps.scheduler.after(REQUEST_TIMEOUT_MS, () => fail({ kind: 'network' }));
    abort = () => fail({ kind: 'network' });
    link.attach((e) => {
      if (settled) return;
      if (e.k === 'end') {
        // The link has already let go of the socket.
        settled = true;
        cancelTimeout();
        resolve({ ok: false, reason: e.reason });
        return;
      }
      let challenge: ParsedChallenge;
      try {
        challenge = parseChallenge(e.json);
      } catch {
        fail({ kind: 'bad_request' });
        return;
      }
      settled = true;
      cancelTimeout();
      link.detach();
      link.startLiveness();
      resolve({ ok: true, link, challenge });
    });
  });
  return { result, abort: () => abort() };
}
