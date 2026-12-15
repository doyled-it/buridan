import { appTimer } from '../../src/runtime/platform/timer';

const MAX = 2 ** 31 - 1;

// A minimal AppState: tests flip it by hand.
function fakeAppState() {
  const handlers = new Set<(s: string) => void>();
  return {
    addEventListener: (_type: 'change', h: (s: string) => void) => {
      handlers.add(h);
      return { remove: () => handlers.delete(h) };
    },
    emit: (s: string) => handlers.forEach((h) => h(s)),
    listeners: () => handlers.size,
  };
}

const clock = { now: () => BigInt(Date.now()) };

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(1_800_000_000_000);
});
afterEach(() => {
  jest.useRealTimers();
});

describe('appTimer', () => {
  it('fires at the deadline, once', () => {
    const t = appTimer(fakeAppState(), clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('a', BigInt(Date.now()) + 1000n);
    jest.advanceTimersByTime(999);
    expect(fired).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(fired).toEqual(['a']);
    jest.advanceTimersByTime(10_000);
    expect(fired).toEqual(['a']);
  });

  it('a past deadline fires on the next tick, never inside set', () => {
    const t = appTimer(fakeAppState(), clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('late', BigInt(Date.now()) - 5000n);
    expect(fired).toEqual([]);
    jest.advanceTimersByTime(0);
    expect(fired).toEqual(['late']);
  });

  it('a deadline of now fires on the next tick, never inside set', () => {
    const t = appTimer(fakeAppState(), clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('now', BigInt(Date.now()));
    expect(fired).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(fired).toEqual(['now']);
  });

  it('onFire is not called inside set even when set runs inside onFire', () => {
    const t = appTimer(fakeAppState(), clock);
    const trace: string[] = [];
    t.onFire((id) => {
      trace.push(`fire ${id} begin`);
      if (id === 'a') {
        t.set('b', BigInt(Date.now()) - 1n);
        trace.push('set b returned');
      }
      trace.push(`fire ${id} end`);
    });
    t.set('a', BigInt(Date.now()));
    jest.advanceTimersByTime(1);
    jest.advanceTimersByTime(1);
    expect(trace).toEqual([
      'fire a begin',
      'set b returned',
      'fire a end',
      'fire b begin',
      'fire b end',
    ]);
  });

  it('re-arms in chunks for delays above 2^31-1 ms', () => {
    const t = appTimer(fakeAppState(), clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    const delay = BigInt(MAX) * 2n + 500n;
    t.set('far', BigInt(Date.now()) + delay);
    // No single setTimeout is armed with more than 2^31-1.
    jest.advanceTimersByTime(MAX);
    jest.advanceTimersByTime(MAX);
    expect(fired).toEqual([]);
    jest.advanceTimersByTime(499);
    expect(fired).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(fired).toEqual(['far']);
  });

  it('never passes setTimeout a delay above 2^31-1', () => {
    const spy = jest.spyOn(globalThis, 'setTimeout');
    const t = appTimer(fakeAppState(), clock);
    t.set('far', BigInt(Date.now()) + BigInt(MAX) * 3n);
    const delays = spy.mock.calls.map((c) => Number(c[1]));
    expect(delays.length).toBeGreaterThan(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(MAX);
    spy.mockRestore();
  });

  it('set again replaces the old deadline; cancel removes it', () => {
    const t = appTimer(fakeAppState(), clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('a', BigInt(Date.now()) + 1000n);
    t.set('a', BigInt(Date.now()) + 5000n);
    jest.advanceTimersByTime(4999);
    expect(fired).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(fired).toEqual(['a']);
    t.set('c', BigInt(Date.now()) + 100n);
    t.cancel('c');
    t.cancel('never set');
    jest.advanceTimersByTime(1000);
    expect(fired).toEqual(['a']);
  });

  it('becoming active fires every due id and leaves the others armed', () => {
    const app = fakeAppState();
    const t = appTimer(app, clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('due1', BigInt(Date.now()) + 1000n);
    t.set('due2', BigInt(Date.now()) + 2000n);
    t.set('later', BigInt(Date.now()) + 60_000n);
    // The app was suspended: the wall clock moved, the JS timers did not run.
    jest.setSystemTime(Date.now() + 5000);
    app.emit('background');
    expect(fired).toEqual([]);
    app.emit('active');
    expect(fired.sort()).toEqual(['due1', 'due2']);
    jest.advanceTimersByTime(60_000);
    expect(fired.sort()).toEqual(['due1', 'due2', 'later']);
  });

  it('an id that became active-fired does not fire a second time from its old timer', () => {
    const app = fakeAppState();
    const t = appTimer(app, clock);
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('a', BigInt(Date.now()) + 1000n);
    jest.setSystemTime(Date.now() + 2000);
    app.emit('active');
    jest.advanceTimersByTime(10_000);
    expect(fired).toEqual(['a']);
  });

  it('a callback that sets another id while active re-evaluates safely', () => {
    const app = fakeAppState();
    const t = appTimer(app, clock);
    const fired: string[] = [];
    t.onFire((id) => {
      fired.push(id);
      if (id === 'a') t.set('b', BigInt(Date.now()) - 1n);
    });
    t.set('a', BigInt(Date.now()) + 100n);
    jest.setSystemTime(Date.now() + 1000);
    app.emit('active');
    jest.advanceTimersByTime(0);
    expect(fired).toEqual(['a', 'b']);
  });

  it('uses the injected clock, in bigint ms', () => {
    let now = 1_000n;
    const t = appTimer(fakeAppState(), { now: () => now });
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('a', 1_500n);
    now = 1_500n;
    jest.advanceTimersByTime(500);
    expect(fired).toEqual(['a']);
  });

  it('a timer that wakes early re-arms for the rest', () => {
    let now = 0n;
    const t = appTimer(fakeAppState(), { now: () => now });
    const fired: string[] = [];
    t.onFire((id) => fired.push(id));
    t.set('a', 1000n);
    // The platform timer fired but the clock says 400 ms are still to go.
    now = 600n;
    jest.advanceTimersByTime(1000);
    expect(fired).toEqual([]);
    now = 1000n;
    jest.advanceTimersByTime(400);
    expect(fired).toEqual(['a']);
  });
});
