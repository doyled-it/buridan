import { rnOpenSocket } from '../../src/runtime/platform/open-socket';

// A stand-in for React Native's WebSocket: the test plays the network by calling the handlers.
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static throwOnConstruct = false;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null = null;
  sent: unknown[] = [];
  closeCalls = 0;
  constructor(readonly url: string) {
    if (FakeWebSocket.throwOnConstruct) throw new SyntaxError('bad url');
    FakeWebSocket.instances.push(this);
  }
  send(data: unknown): void {
    if (this.readyState !== 1) throw new Error('INVALID_STATE_ERR');
    this.sent.push(data);
  }
  close(): void {
    this.closeCalls += 1;
    this.readyState = 3;
  }
  // The network's side.
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
}

const g = globalThis as unknown as { WebSocket: unknown };
let saved: unknown;
beforeEach(() => {
  saved = g.WebSocket;
  g.WebSocket = FakeWebSocket;
  FakeWebSocket.instances = [];
  FakeWebSocket.throwOnConstruct = false;
});
afterEach(() => {
  g.WebSocket = saved;
});

function open(url = 'wss://relay.example/v1/spaces/x/ws') {
  const socket = rnOpenSocket(url);
  const ws = FakeWebSocket.instances[0] as FakeWebSocket;
  const events: string[] = [];
  socket.onopen = () => events.push('open');
  socket.onmessage = (t) => events.push(`message:${t}`);
  socket.onclose = (code, reason) => events.push(`close:${code}:${reason}`);
  socket.onerror = () => events.push('error');
  return { socket, ws, events };
}

describe('rnOpenSocket', () => {
  it('connects to the url', () => {
    const { ws } = open('wss://relay.example/a');
    expect(ws.url).toBe('wss://relay.example/a');
  });

  it('delivers open, text frames and a server close with its code and reason', () => {
    const { ws, events } = open();
    ws.open();
    ws.onmessage?.({ data: 'hello' });
    ws.onclose?.({ code: 4000, reason: 'space ended' });
    expect(events).toEqual(['open', 'message:hello', 'close:4000:space ended']);
  });

  it('ignores binary frames', () => {
    const { ws, events } = open();
    ws.open();
    ws.onmessage?.({ data: new ArrayBuffer(4) });
    ws.onmessage?.({ data: new Uint8Array(2) });
    ws.onmessage?.({ data: { size: 3, type: 'blob' } });
    ws.onmessage?.({ data: 'text' });
    expect(events).toEqual(['open', 'message:text']);
  });

  it('send writes a text frame and throws while not open', () => {
    const { socket, ws } = open();
    expect(() => socket.send('early')).toThrow();
    ws.open();
    socket.send('{"t":"hello"}');
    expect(ws.sent).toEqual(['{"t":"hello"}']);
  });

  it('a refused upgrade is one close with a generic code and no reason, never error then close', () => {
    const { ws, events } = open();
    // React Native: websocketFailed fires an error event and then a close event with no code.
    ws.onerror?.({ message: 'Expected HTTP 101 response but was 404' });
    ws.onclose?.({ reason: 'Expected HTTP 101 response but was 404' });
    expect(events).toEqual(['close:1006:']);
  });

  it('an error while open is one close too, whatever reason the platform gave', () => {
    const { ws, events } = open();
    ws.open();
    ws.onerror?.({ message: 'Software caused connection abort' });
    ws.onclose?.({ code: 1006, reason: 'gone' });
    expect(events).toEqual(['open', 'close:1006:']);
  });

  it('never reports gone or not_found for a failed connection', () => {
    for (const reason of ['gone', 'not_found']) {
      const { ws, events } = open();
      ws.onerror?.({});
      ws.onclose?.({ code: 1006, reason });
      expect(events).toEqual(['close:1006:']);
      FakeWebSocket.instances = [];
    }
  });

  it('a clean server close that carries gone passes it on', () => {
    const { ws, events } = open();
    ws.open();
    ws.onclose?.({ code: 4001, reason: 'gone' });
    expect(events).toEqual(['open', 'close:4001:gone']);
  });

  it('a close with no code or reason is a generic close', () => {
    const { ws, events } = open();
    ws.open();
    ws.onclose?.({});
    expect(events).toEqual(['open', 'close:1006:']);
  });

  it('reports a close once even if the platform closes twice', () => {
    const { ws, events } = open();
    ws.onclose?.({ code: 1000, reason: '' });
    ws.onclose?.({ code: 1000, reason: '' });
    ws.onerror?.({});
    expect(events).toEqual(['close:1000:']);
  });

  it('close() lets go: nothing follows and the platform socket is closed', () => {
    const { socket, ws, events } = open();
    ws.open();
    socket.close();
    expect(ws.closeCalls).toBe(1);
    ws.onclose?.({ code: 1000, reason: '' });
    ws.onmessage?.({ data: 'late' });
    ws.onerror?.({});
    expect(events).toEqual(['open']);
  });

  it('close() twice is harmless', () => {
    const { socket, ws } = open();
    socket.close();
    expect(() => socket.close()).not.toThrow();
    expect(ws.closeCalls).toBeLessThanOrEqual(2);
  });

  it('a constructor that throws becomes one error-free close on a later tick', async () => {
    FakeWebSocket.throwOnConstruct = true;
    const socket = rnOpenSocket('wss://bad');
    const events: string[] = [];
    socket.onclose = (code, reason) => events.push(`close:${code}:${reason}`);
    socket.onerror = () => events.push('error');
    expect(events).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['close:1006:']);
  });
});
