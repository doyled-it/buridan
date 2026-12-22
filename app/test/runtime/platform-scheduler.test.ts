import { appScheduler } from '../../src/runtime/platform/scheduler';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('appScheduler', () => {
  it('calls fn once after the delay, never inside after', () => {
    const fn = jest.fn();
    appScheduler().after(0, fn);
    expect(fn).not.toHaveBeenCalled();
    jest.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(10_000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('waits for the whole delay', () => {
    const fn = jest.fn();
    appScheduler().after(25_000, fn);
    jest.advanceTimersByTime(24_999);
    expect(fn).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('the returned function cancels it, also between chunks', () => {
    const fn = jest.fn();
    const cancel = appScheduler().after(1000, fn);
    cancel();
    jest.advanceTimersByTime(5000);
    expect(fn).not.toHaveBeenCalled();

    const MAX = 2 ** 31 - 1;
    const far = jest.fn();
    const cancelFar = appScheduler().after(MAX + 1000, far);
    jest.advanceTimersByTime(MAX);
    cancelFar();
    jest.advanceTimersByTime(5000);
    expect(far).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('serves a delay above 2^31-1 ms in chunks', () => {
    const MAX = 2 ** 31 - 1;
    const spy = jest.spyOn(globalThis, 'setTimeout');
    const fn = jest.fn();
    appScheduler().after(MAX + 1000, fn);
    jest.advanceTimersByTime(MAX);
    expect(fn).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(Math.max(...spy.mock.calls.map((c) => Number(c[1])))).toBeLessThanOrEqual(MAX);
    spy.mockRestore();
  });

  it('refuses a delay that is not a number', () => {
    expect(() => appScheduler().after(Number.NaN, () => undefined)).toThrow();
  });
});
